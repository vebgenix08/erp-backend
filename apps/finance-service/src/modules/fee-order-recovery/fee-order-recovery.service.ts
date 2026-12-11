import type { RequestContext } from "@school-erp/api";
import type { Permission } from "@school-erp/auth";
import { BadRequestError, ForbiddenError, NotFoundError } from "@school-erp/errors";
import type { StudentEnrolledEventData } from "@school-erp/events";
import type { FeeMappingRecord } from "../fee-configuration/fee-configuration.model";
import { generateFeeOrderFromEnrollment } from "../fee-orders/fee-orders.service";
import { toFeeOrderRecoveryView } from "./fee-order-recovery.mapper";
import { feeOrderRecoveryPermissions } from "./fee-order-recovery.permissions";
import {
  feeOrderRecoveryRepository,
  type FeeOrderRecoveryRepository,
} from "./fee-order-recovery.repository";
import { validateFeeOrderRecoveryFilter } from "./fee-order-recovery.validator";
import { assertFinanceResourceAccess, resolveFinanceAccessScope } from "../../finance-scope";
export interface FeeOrderRecoveryDependencies {
  repository?: FeeOrderRecoveryRepository | Promise<FeeOrderRecoveryRepository>;
  generate?: (payload: StudentEnrolledEventData, tenantId: string) => Promise<unknown>;
  now?: () => Date;
}
const repository = async (deps?: FeeOrderRecoveryDependencies) =>
  await (deps?.repository ?? feeOrderRecoveryRepository());
const tenantId = (context: RequestContext) => {
  const value = context.tenantContext?.tenantId?.trim();
  if (!value) throw new BadRequestError("tenantId is required");
  return value;
};
const actorId = (context: RequestContext) => {
  const value = context.authContext?.user?.id?.trim();
  if (!value) throw new ForbiddenError("authenticated user is required");
  return value;
};
const permission = (context: RequestContext, required: Permission) => {
  if (!(context.authContext?.user?.permissions ?? []).includes(required))
    throw new ForbiddenError(`permission ${required} is required`);
};
export async function recordFeeOrderFailure(
  tenantId: string,
  eventId: string,
  payload: StudentEnrolledEventData,
  error: unknown,
  deps: FeeOrderRecoveryDependencies = {},
) {
  const message = error instanceof Error ? error.message : "fee order generation failed";
  return (await repository(deps)).recordFailure(
    tenantId,
    eventId,
    payload,
    message,
    deps.now?.() ?? new Date(),
  );
}
export async function resolveFeeOrderRecoveryForEvent(
  tenantId: string,
  eventId: string,
  actorId: string,
  deps: FeeOrderRecoveryDependencies = {},
) {
  const store = await repository(deps),
    records = await store.list(tenantId, { status: "PENDING" });
  const record = records.find((item) => item.eventId === eventId);
  return record ? store.resolve(tenantId, record.id, actorId, deps.now?.() ?? new Date()) : null;
}

/** Retry enrollment events that arrived before their class fee mapping was configured. */
export async function retryFeeOrderRecoveriesForMapping(
  tenant: string,
  mapping: FeeMappingRecord,
  actor: string,
  deps: FeeOrderRecoveryDependencies = {},
) {
  const store = await repository(deps);
  const pending = await store.list(tenant, {
    campusId: mapping.campusId,
    academicYearId: mapping.academicYearId,
    status: "PENDING",
  });
  const matching = pending.filter(
    ({ payload }) =>
      payload.classId === mapping.target.classId &&
      (!mapping.target.programId || mapping.target.programId === payload.programId) &&
      (!mapping.target.sectionId || mapping.target.sectionId === payload.sectionId),
  );
  let resolved = 0;
  for (const record of matching) {
    try {
      await (deps.generate ?? generateFeeOrderFromEnrollment)(record.payload, tenant);
      if (await store.resolve(tenant, record.id, actor, deps.now?.() ?? new Date())) resolved += 1;
    } catch (error) {
      await store.recordFailure(
        tenant,
        record.eventId,
        record.payload,
        error instanceof Error ? error.message : "fee order retry failed",
        deps.now?.() ?? new Date(),
      );
    }
  }
  return { attempted: matching.length, resolved };
}

export async function listFeeOrderRecoveries(
  filter: unknown,
  context: RequestContext,
  deps: FeeOrderRecoveryDependencies = {},
) {
  permission(context, feeOrderRecoveryPermissions.read as Permission);
  const access = resolveFinanceAccessScope(context, feeOrderRecoveryPermissions.read as Permission);
  const validated = validateFeeOrderRecoveryFilter(filter);
  return (
    await (
      await repository(deps)
    ).list(
      tenantId(context),
      access.tenantWide ? validated : { ...validated, scopeClauses: access.clauses },
    )
  ).map(toFeeOrderRecoveryView);
}
export async function retryFeeOrderRecovery(
  id: string,
  context: RequestContext,
  deps: FeeOrderRecoveryDependencies = {},
) {
  permission(context, feeOrderRecoveryPermissions.retry as Permission);
  const tenant = tenantId(context),
    store = await repository(deps),
    record = await store.getById(tenant, id.trim());
  if (!record) throw new NotFoundError("fee order recovery was not found");
  const access = resolveFinanceAccessScope(
    context,
    feeOrderRecoveryPermissions.retry as Permission,
  );
  assertFinanceResourceAccess(access, {
    campusId: record.campusId,
    programId: record.payload.programId,
    classId: record.payload.classId,
    ...(record.payload.sectionId ? { sectionId: record.payload.sectionId } : {}),
  });
  if (record.status === "RESOLVED") return toFeeOrderRecoveryView(record);
  try {
    await (deps.generate ?? generateFeeOrderFromEnrollment)(record.payload, tenant);
    const resolved = await store.resolve(
      tenant,
      record.id,
      actorId(context),
      deps.now?.() ?? new Date(),
    );
    if (!resolved) throw new NotFoundError("fee order recovery was not found");
    return toFeeOrderRecoveryView(resolved);
  } catch (error) {
    await store.recordFailure(
      tenant,
      record.eventId,
      record.payload,
      error instanceof Error ? error.message : "fee order retry failed",
      deps.now?.() ?? new Date(),
    );
    throw error;
  }
}
