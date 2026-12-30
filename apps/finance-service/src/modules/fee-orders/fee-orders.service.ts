import type { RequestContext } from "@school-erp/api";
import type { Permission } from "@school-erp/auth";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "@school-erp/errors";
import type { StudentEnrolledEventData } from "@school-erp/events";
import {
  feeConfigurationRepository,
  type FeeConfigurationRepository,
} from "../fee-configuration/fee-configuration.repository";
import type {
  FeeMappingRecord,
  FeeStructureRecord,
} from "../fee-configuration/fee-configuration.model";
import { toFeeOrderView } from "./fee-orders.mapper";
import type { FeeOrderCharge, FeeOrderRecord, GenerateFeeOrderInput } from "./fee-orders.model";
import { feeOrderPermissions } from "./fee-orders.permissions";
import {
  feeOrderRepository,
  type FeeOrderRepository,
  type PlacementMapping,
} from "./fee-orders.repository";
import { validateFeeOrderFilter } from "./fee-orders.validator";
import { assertFinanceResourceAccess, resolveFinanceAccessScope } from "../../finance-scope";

export interface FeeOrderDependencies {
  orders?: FeeOrderRepository | Promise<FeeOrderRepository>;
  configuration?: FeeConfigurationRepository | Promise<FeeConfigurationRepository>;
  now?: () => Date;
}

const orders = async (deps?: FeeOrderDependencies) => await (deps?.orders ?? feeOrderRepository());
const configuration = async (deps?: FeeOrderDependencies) =>
  await (deps?.configuration ?? feeConfigurationRepository());
function tenantFromContext(context: RequestContext) {
  const value = context.tenantContext?.tenantId?.trim();
  if (!value) throw new BadRequestError("tenantId is required");
  return value;
}
function requirePermission(context: RequestContext, required: Permission) {
  if (!(context.authContext?.user?.permissions ?? []).includes(required))
    throw new ForbiddenError(`permission ${required} is required`);
}

function selectMapping(
  mappings: FeeMappingRecord[],
  input: GenerateFeeOrderInput,
): FeeMappingRecord {
  const candidates = mappings.filter(
    (mapping) =>
      mapping.status === "ACTIVE" &&
      mapping.campusId === input.campusId &&
      mapping.academicYearId === input.academicYearId &&
      mapping.target.classId === input.classId &&
      (!mapping.target.programId || mapping.target.programId === input.programId) &&
      (!mapping.target.sectionId || mapping.target.sectionId === input.sectionId),
  );
  const ranked = candidates.sort(
    (a, b) =>
      Number(Boolean(b.target.sectionId)) - Number(Boolean(a.target.sectionId)) ||
      Number(Boolean(b.target.programId)) - Number(Boolean(a.target.programId)),
  );
  if (!ranked[0]) throw new NotFoundError("no active fee mapping exists for the enrolled class");
  const topRank = `${Boolean(ranked[0].target.sectionId)}:${Boolean(ranked[0].target.programId)}`;
  if (
    ranked[1] &&
    `${Boolean(ranked[1].target.sectionId)}:${Boolean(ranked[1].target.programId)}` === topRank
  )
    throw new ConflictError("multiple active fee mappings match this enrollment");
  return ranked[0];
}

function buildCharges(
  structure: FeeStructureRecord,
  heads: Map<string, { code: string; name: string; refundable: boolean }>,
): FeeOrderCharge[] {
  return structure.components.map((component, index) => {
    const head = heads.get(component.feeHeadId);
    if (!head) throw new ConflictError("fee structure references a missing fee head");
    return {
      id: `charge_${crypto.randomUUID()}`,
      feeHeadId: component.feeHeadId,
      feeHeadCode: head.code,
      label: head.name,
      refundable: head.refundable,
      sequence: component.allocationPriority ?? index + 1,
      amountMinor: component.amountMinor,
      paidMinor: 0,
      balanceMinor: component.amountMinor,
    };
  });
}

function applyTransferCredit(charges: FeeOrderCharge[], creditMinor: number): FeeOrderCharge[] {
  let remaining = creditMinor;
  return [...charges]
    .sort((left, right) => left.sequence - right.sequence)
    .map((charge) => {
      const applied = Math.min(remaining, charge.amountMinor);
      remaining -= applied;
      return { ...charge, creditMinor: applied, balanceMinor: charge.amountMinor - applied };
    });
}

/** A placement change is never permission to reprice an issued order. */
async function equivalentMapping(
  order: FeeOrderRecord,
  input: StudentEnrolledEventData,
  deps?: FeeOrderDependencies,
): Promise<PlacementMapping> {
  const snapshot = await (
    await configuration(deps)
  ).snapshot(order.tenantId, {
    campusId: input.campusId,
    academicYearId: input.academicYearId,
  });
  let mapping: FeeMappingRecord;
  try {
    mapping = selectMapping(snapshot.mappings, input);
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ConflictError) return "REVIEW";
    throw error;
  }
  const structure = snapshot.structures.find(
    (s) => s.id === mapping.structureId && s.status === "ACTIVE",
  );
  const schedule = snapshot.schedules.find(
    (s) => s.id === mapping.scheduleId && s.status === "ACTIVE",
  );
  if (
    !structure ||
    !schedule ||
    schedule.id !== order.scheduleId ||
    (schedule.collectionPolicy ?? "PARTIAL_ALLOWED") !==
      (order.collectionPolicy ?? "PARTIAL_ALLOWED") ||
    structure.currency !== order.currency ||
    structure.totalAmountMinor !== order.totalMinor ||
    structure.components.length !== order.charges.length ||
    !structure.components.every((component, index) => {
      const charge = order.charges[index];
      return (
        charge?.feeHeadId === component.feeHeadId &&
        charge.amountMinor === component.amountMinor &&
        charge.sequence === (component.allocationPriority ?? index + 1)
      );
    })
  )
    return "REVIEW";
  return {
    mappingId: mapping.id,
    structureId: structure.id,
    structureCode: structure.code,
    structureName: structure.name,
  };
}

async function updatePlacement(
  repository: FeeOrderRepository,
  tenantId: string,
  input: StudentEnrolledEventData & { previousEnrollmentId: string },
  deps?: FeeOrderDependencies,
) {
  const rows = await repository.list(tenantId, {
    studentId: input.studentId,
    academicYearId: input.academicYearId,
    campusId: input.campusId,
  });
  const active = rows.filter((row) => row.status !== "CLOSED" && row.status !== "CANCELLED");
  const annual = active.filter((row) => (row.sourceType ?? "ANNUAL") === "ANNUAL");
  if (annual.length > 1)
    throw new ConflictError(
      "Review the multiple annual orders for this student before changing the fee mapping.",
    );
  const order = annual[0];
  const time = Date.parse(input.enrolledAt);
  if (!Number.isFinite(time)) throw new BadRequestError("invalid enrollment date");
  if (order) {
    const same = order.enrollmentId === input.enrollmentId;
    if (same && !order.placementReviewRequired) return order;
    if (!same) {
      const follows = input.previousEnrollmentId === order.enrollmentId;
      const prior = order.enrolledAt ? Date.parse(order.enrolledAt) : order.createdAt.getTime();
      if (!follows && time <= prior) return order;
      if (order.enrolledAt && time < prior) return order;
    }
  }
  // Update additional charges first so a failed write can be retried before the
  // annual order records this event as applied. Keep their own order keys intact.
  for (const row of active) {
    if (row.sourceType !== "GENERAL" || (row.enrolledAt && Date.parse(row.enrolledAt) >= time))
      continue;
    if (!(await repository.assignPlacement(tenantId, row, input)))
      throw new ConflictError("additional fee order changed during class assignment");
  }
  if (!order) return rows.find((row) => (row.sourceType ?? "ANNUAL") === "ANNUAL");
  const needsMapping =
    order.classId !== input.classId ||
    order.programId !== input.programId ||
    order.placementReviewRequired;
  const mapping = needsMapping ? await equivalentMapping(order, input, deps) : undefined;
  const placed =
    order.enrollmentId === input.enrollmentId && mapping === "REVIEW"
      ? order
      : await repository.assignPlacement(tenantId, order, input, mapping);
  if (!placed) throw new ConflictError("fee order changed during class assignment");
  // The existing recovery queue records this for finance staff and lets them retry.
  if (placed.placementReviewRequired)
    throw new ConflictError(
      "Class updated. Review the annual fee mapping for the new class. The existing charges and payments were preserved.",
    );
  return placed;
}

export function unresolvedTransferCharges(orders: FeeOrderRecord[], campusId: string) {
  const additional = orders.filter(
    (order) =>
      order.campusId === campusId &&
      (order.sourceType ?? "ANNUAL") !== "ANNUAL" &&
      !["CANCELLED", "CLOSED", "PAID"].includes(order.status) &&
      order.balanceMinor > 0,
  );
  if (!additional.length) return undefined;
  const amount = additional.reduce((total, order) => total + order.balanceMinor, 0);
  const formatted = (amount / 100).toLocaleString("en-IN", { style: "currency", currency: "INR" });
  return {
    requiresReview: true,
    warning:
      "Resolve " +
      formatted +
      " in additional charges at the current campus before rechecking this transfer.",
    assessment: {
      additionalOrderIds: additional.map((order) => order.id),
      additionalOutstandingMinor: amount,
    },
  };
}

export async function annualFeeSetup(
  tenantId: string,
  payload: GenerateFeeOrderInput,
  deps?: FeeOrderDependencies,
) {
  const configRepository = await configuration(deps);
  const snapshot = await configRepository.snapshot(tenantId, {
    campusId: payload.campusId,
    academicYearId: payload.academicYearId,
  });
  const mapping = selectMapping(snapshot.mappings, payload);
  const structure = snapshot.structures.find(
    (item) => item.id === mapping.structureId && item.status === "ACTIVE",
  );
  const schedule = snapshot.schedules.find(
    (item) => item.id === mapping.scheduleId && item.status === "ACTIVE",
  );
  if (!structure || !schedule)
    throw new ConflictError("fee mapping references inactive configuration");
  return { snapshot, mapping, structure, schedule };
}

export async function generateFeeOrderFromEnrollment(
  input: StudentEnrolledEventData & { transferId?: string; previousEnrollmentId?: string },
  tenantId: string,
  deps?: FeeOrderDependencies,
) {
  const payload: GenerateFeeOrderInput = { ...input };
  const orderRepository = await orders(deps);
  if (input.previousEnrollmentId && !input.transferId) {
    const placed = await updatePlacement(
      orderRepository,
      tenantId,
      { ...input, previousEnrollmentId: input.previousEnrollmentId },
      deps,
    );
    if (placed) return toFeeOrderView(placed);
  }
  const existing = await orderRepository.getByEnrollmentId(tenantId, payload.enrollmentId);
  if (existing?.status === "CANCELLED" && payload.transferId)
    throw new ConflictError("The previous transfer was rolled back. Retry from Campus transfers.");
  if (existing) return toFeeOrderView(existing);
  let annualOrder = await orderRepository.getByStudentAcademicYear(
    tenantId,
    payload.studentId,
    payload.academicYearId,
  );
  if (!annualOrder && payload.transferId) {
    // Only resume a closure made by this transfer, never an older campus move.
    const history = await orderRepository.list(tenantId, {
      studentId: payload.studentId,
      academicYearId: payload.academicYearId,
    });
    annualOrder =
      history.find(
        (row) =>
          row.transferId === payload.transferId &&
          row.status === "CLOSED" &&
          row.closureReason === "CAMPUS_TRANSFER",
      ) ?? null;
  }
  if (
    annualOrder &&
    (annualOrder.campusId === payload.campusId || (input.previousEnrollmentId && !input.transferId))
  )
    return toFeeOrderView(annualOrder);
  if (annualOrder && annualOrder.campusId !== payload.campusId) {
    const previousCampusOrders = await orderRepository.list(tenantId, {
      studentId: payload.studentId,
      academicYearId: payload.academicYearId,
    });
    if (unresolvedTransferCharges(previousCampusOrders, annualOrder.campusId)) {
      throw new ConflictError(
        "campus transfer requires finance review because additional fee liabilities exist in the previous campus",
      );
    }
  }
  const { snapshot, mapping, structure, schedule } = await annualFeeSetup(tenantId, payload, deps);
  let transferCreditMinor = 0;
  if (annualOrder) {
    const isRetryOfSameTransfer =
      annualOrder.status === "CLOSED" &&
      annualOrder.closureReason === "CAMPUS_TRANSFER" &&
      Boolean(payload.transferId) &&
      annualOrder.transferId === payload.transferId;

    if (isRetryOfSameTransfer) {
      // A prior attempt can close the source before the destination write fails.
      // Reuse its paid amount so retrying the same transfer preserves the credit.
      transferCreditMinor = annualOrder.paidMinor + (annualOrder.transferCreditMinor ?? 0);
    } else if (annualOrder.status !== "CANCELLED" && annualOrder.status !== "CLOSED") {
      transferCreditMinor = annualOrder.paidMinor + (annualOrder.transferCreditMinor ?? 0);
      const closedAt = deps?.now?.() ?? new Date();
      const closed = await orderRepository.replace(
        tenantId,
        {
          ...annualOrder,
          status: "CLOSED",
          ...(payload.transferId ? { transferId: payload.transferId } : {}),
          closureReason: "CAMPUS_TRANSFER",
          closedBalanceMinor: annualOrder.balanceMinor,
          balanceMinor: 0,
          closedAt,
          updatedAt: closedAt,
        },
        annualOrder,
      );
      if (!closed)
        throw new ConflictError(
          "existing annual fee order could not be closed for campus transfer",
        );
    }
  }
  const heads = new Map(
    snapshot.feeHeads
      .filter((item) => item.status === "ACTIVE")
      .map((item) => [item.id, { code: item.code, name: item.name, refundable: item.refundable }]),
  );
  const baseCharges = buildCharges(structure, heads);
  const appliedTransferCreditMinor = Math.min(transferCreditMinor, structure.totalAmountMinor);
  const residualTransferCreditMinor = Math.max(0, transferCreditMinor - structure.totalAmountMinor);
  const charges = applyTransferCredit(baseCharges, appliedTransferCreditMinor);
  const at = deps?.now?.() ?? new Date();
  const record = await orderRepository.create(tenantId, {
    ...payload,
    sourceType: "ANNUAL",
    sourceId: payload.enrollmentId,
    mappingId: mapping.id,
    structureId: structure.id,
    structureCode: structure.code,
    structureName: structure.name,
    scheduleId: schedule.id,
    scheduleCode: schedule.code,
    scheduleName: schedule.name,
    collectionPolicy: schedule.collectionPolicy ?? "PARTIAL_ALLOWED",
    currency: "INR",
    charges,
    totalMinor: structure.totalAmountMinor,
    paidMinor: 0,
    balanceMinor: structure.totalAmountMinor - appliedTransferCreditMinor,
    transferCreditMinor: appliedTransferCreditMinor,
    ...(annualOrder && appliedTransferCreditMinor > 0
      ? { transferSourceOrderId: annualOrder.id }
      : {}),
    residualTransferCreditMinor,
    ...(payload.transferId ? { transferId: payload.transferId } : {}),
    status: structure.totalAmountMinor === appliedTransferCreditMinor ? "PAID" : "OPEN",
    createdAt: at,
    updatedAt: at,
  });
  return toFeeOrderView(record);
}

export async function listFeeOrders(
  filter: unknown,
  context: RequestContext,
  deps?: FeeOrderDependencies,
) {
  requirePermission(context, feeOrderPermissions.read as Permission);
  const access = resolveFinanceAccessScope(context, feeOrderPermissions.read as Permission);
  const validated = validateFeeOrderFilter(filter);
  return (
    await (
      await orders(deps)
    ).list(
      tenantFromContext(context),
      access.tenantWide ? validated : { ...validated, scopeClauses: access.clauses },
    )
  ).map(toFeeOrderView);
}

export async function listFeeOrderPage(
  filter: unknown,
  context: RequestContext,
  deps?: FeeOrderDependencies,
) {
  requirePermission(context, feeOrderPermissions.read as Permission);
  const access = resolveFinanceAccessScope(context, feeOrderPermissions.read as Permission);
  const validated = validateFeeOrderFilter(filter);
  const page = await (
    await orders(deps)
  ).listPage(
    tenantFromContext(context),
    access.tenantWide ? validated : { ...validated, scopeClauses: access.clauses },
  );
  return { ...page, items: page.items.map(toFeeOrderView) };
}

export async function getFeeOrder(
  id: string,
  context: RequestContext,
  deps?: FeeOrderDependencies,
) {
  requirePermission(context, feeOrderPermissions.read as Permission);
  const access = resolveFinanceAccessScope(context, feeOrderPermissions.read as Permission);
  const record = await (await orders(deps)).getById(tenantFromContext(context), id.trim());
  if (!record) throw new NotFoundError("fee order was not found");
  assertFinanceResourceAccess(access, record);
  return toFeeOrderView(record);
}
