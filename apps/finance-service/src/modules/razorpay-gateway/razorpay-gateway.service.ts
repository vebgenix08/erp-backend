import type { RequestContext } from "@school-erp/api";
import type { Permission } from "@school-erp/auth";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "@school-erp/errors";
import { feeOrderRepository, type FeeOrderRepository } from "../fee-orders/fee-orders.repository";
import { paymentRepository, type PaymentRepository } from "../payments/payments.repository";
import { toPaymentView } from "../payments/payments.mapper";
import {
  RazorpayHttpClient,
  type RazorpayApi,
  verifyRazorpayCheckoutSignature,
  verifyRazorpayWebhookSignature,
} from "./razorpay-client";
import { razorpayCredentialStore, type RazorpayCredentialStore } from "./razorpay-credential-store";
import type {
  RazorpayAuditRecord,
  RazorpayCheckoutOrderView,
  RazorpayGatewayConfigRecord,
  RazorpayGatewayConfigView,
  RazorpayGatewayOrderRecord,
  RazorpayPaymentAttemptRecord,
  RazorpayPaymentAttemptPageView,
  RazorpayPaymentAttemptView,
} from "./razorpay-gateway.model";
import { razorpayGatewayPermissions } from "./razorpay-gateway.permissions";
import {
  razorpayGatewayRepository,
  type RazorpayGatewayRepository,
} from "./razorpay-gateway.repository";
import {
  validateCreateRazorpayOrder,
  validateRazorpayConfig,
  validateRazorpayVerification,
  validateRazorpayCheckoutOutcome,
} from "./razorpay-gateway.validator";
import {
  assertFinanceResourceAccess,
  assertFinanceTenantWide,
  resolveFinanceAccessScope,
} from "../../finance-scope";

export interface RazorpayGatewayDependencies {
  repository?: RazorpayGatewayRepository | Promise<RazorpayGatewayRepository>;
  credentials?: RazorpayCredentialStore;
  payments?: PaymentRepository | Promise<PaymentRepository>;
  feeOrders?: FeeOrderRepository | Promise<FeeOrderRepository>;
  client?: (credentials: {
    keyId: string;
    keySecret: string;
    webhookSecret: string;
  }) => RazorpayApi;
}

const tenantId = (context: RequestContext) => {
  const value = context.tenantContext?.tenantId?.trim();
  if (!value) throw new ForbiddenError("tenant context is required");
  return value;
};
const actorId = (context: RequestContext) => {
  const value = context.authContext?.user?.id?.trim();
  if (!value) throw new ForbiddenError("authentication is required");
  return value;
};
function requirePermission(context: RequestContext, permission: Permission) {
  if (!context.authContext?.user?.permissions.includes(permission))
    throw new ForbiddenError(`permission ${permission} is required`);
}
const repository = async (deps?: RazorpayGatewayDependencies) =>
  await (deps?.repository ?? razorpayGatewayRepository());
const credentialStore = (deps?: RazorpayGatewayDependencies) =>
  deps?.credentials ?? razorpayCredentialStore();
const payments = async (deps?: RazorpayGatewayDependencies) =>
  await (deps?.payments ?? paymentRepository());
const api = (
  credentials: { keyId: string; keySecret: string; webhookSecret: string },
  deps?: RazorpayGatewayDependencies,
) => (deps?.client ? deps.client(credentials) : new RazorpayHttpClient(credentials));

function isModeAllowed(mode: RazorpayGatewayConfigRecord["mode"]) {
  return mode !== "LIVE" || process.env.STAGE?.trim().toLowerCase() === "prod";
}

function credentialsMatchMode(mode: RazorpayGatewayConfigRecord["mode"], keyId: string) {
  return keyId.startsWith(mode === "TEST" ? "rzp_test_" : "rzp_live_");
}

function configView(record: RazorpayGatewayConfigRecord | null): RazorpayGatewayConfigView {
  if (!record)
    return {
      enabled: false,
      mode: "TEST",
      minimumAnnualInstallmentMinor: 0,
      credentialsConfigured: false,
      connectionVerified: false,
      webhookPath: "",
    };
  return {
    enabled: Boolean(record.enabled && record.connectionVerifiedAt),
    mode: record.mode,
    minimumAnnualInstallmentMinor: record.minimumAnnualInstallmentMinor ?? 0,
    credentialsConfigured: record.credentialsConfigured,
    connectionVerified: Boolean(record.connectionVerifiedAt),
    webhookPath: `/v1/payments/razorpay/webhook/${record.webhookKey}`,
    updatedBy: record.updatedBy,
    updatedAt: record.updatedAt.toISOString(),
    ...(record.keyIdLast4 ? { keyIdLast4: record.keyIdLast4 } : {}),
  };
}

/** Collectors may check an order without reading the institution's gateway configuration. */
export async function getFeeOrderPaymentAvailability(
  feeOrderId: string,
  context: RequestContext,
  deps?: RazorpayGatewayDependencies,
) {
  const permission = razorpayGatewayPermissions.pay as Permission;
  requirePermission(context, permission);
  const access = resolveFinanceAccessScope(context, permission);
  const tenant = tenantId(context);
  const orders = await (deps?.feeOrders ?? feeOrderRepository());
  const order = await orders.getById(tenant, feeOrderId);
  if (!order || !access.allows(order)) throw new NotFoundError("Fee order was not found");
  if (order.balanceMinor <= 0 || order.status === "CANCELLED" || order.status === "CLOSED")
    return { enabled: false, minimumAnnualInstallmentMinor: 0 };
  return getStudentPortalRazorpayAvailability(tenant, deps);
}

/** Shared secret-free response for authorized collections and linked family accounts. */
export async function getStudentPortalRazorpayAvailability(
  tenantValue: string,
  deps?: RazorpayGatewayDependencies,
) {
  const tenant = tenantValue.trim();
  if (!tenant) throw new BadRequestError("tenantId is required");
  const config = await (await repository(deps)).getConfig(tenant);
  if (!config?.enabled || !config.connectionVerifiedAt || !isModeAllowed(config.mode))
    return { enabled: false, minimumAnnualInstallmentMinor: 0 };
  const credentials = await credentialStore(deps).get(tenant);
  const enabled = Boolean(credentials && credentialsMatchMode(config.mode, credentials.keyId));
  return {
    enabled,
    minimumAnnualInstallmentMinor: enabled ? (config.minimumAnnualInstallmentMinor ?? 0) : 0,
  };
}

function orderView(record: RazorpayGatewayOrderRecord): RazorpayCheckoutOrderView {
  return {
    id: record.id,
    gatewayOrderId: record.gatewayOrderId,
    keyId: record.keyId,
    amountMinor: record.amountMinor,
    currency: record.currency,
    studentName: record.studentName,
    description: `Fee payment for ${record.studentName}`,
    status: record.status,
  };
}

function attemptView(record: RazorpayPaymentAttemptRecord): RazorpayPaymentAttemptView {
  const { tenantId: _tenantId, dedupeKey: _dedupeKey, occurredAt, ...view } = record;
  return { ...view, occurredAt: occurredAt.toISOString() };
}

function gatewayPaymentAttemptKey(gatewayPaymentId: string, status: "FAILED" | "CAPTURED") {
  return `payment:${gatewayPaymentId}:${status.toLowerCase()}`;
}

function isFeeOrderNotPayable(error: unknown): error is ConflictError {
  return error instanceof ConflictError && /fee order .+ is not payable/i.test(error.message);
}

async function assertGatewayOrderAccess(
  access: ReturnType<typeof resolveFinanceAccessScope>,
  order: RazorpayGatewayOrderRecord,
  deps?: RazorpayGatewayDependencies,
) {
  assertFinanceResourceAccess(access, { campusId: order.campusId });
  if (access.tenantWide) return;
  const store = await (deps?.feeOrders ?? feeOrderRepository());
  const allocations = await Promise.all(
    order.allocations.map((allocation) => store.getById(order.tenantId, allocation.feeOrderId)),
  );
  if (allocations.some((record) => !record))
    throw new NotFoundError("Razorpay order was not found");
  for (const record of allocations) assertFinanceResourceAccess(access, record!);
}

async function recordCapturedPaymentReview(
  repo: RazorpayGatewayRepository,
  order: RazorpayGatewayOrderRecord,
  payment: { id: string; method?: string },
  source: "VERIFICATION" | "WEBHOOK" | "RECONCILIATION",
) {
  const description =
    "Razorpay captured this payment, but the fee order is already closed. No additional ERP receipt was created; finance review is required.";
  await repo.markOrderReviewRequired(order.tenantId, order.gatewayOrderId, payment.id);
  await recordAttempt(repo, order, {
    dedupeKey: `payment:${payment.id}:captured_review_required`,
    status: "CAPTURED_REVIEW_REQUIRED",
    source,
    actorId: `razorpay-${source.toLowerCase()}`,
    gatewayPaymentId: payment.id,
    ...(payment.method ? { paymentMethod: payment.method } : {}),
    errorCode: "FEE_ORDER_NOT_PAYABLE",
    errorDescription: description,
    errorReason: "captured_fee_order_not_payable",
  });
  await audit(
    repo,
    order.tenantId,
    `razorpay-${source.toLowerCase()}`,
    "RAZORPAY_CAPTURED_PAYMENT_REQUIRES_REVIEW",
    "FAILURE",
    {
      gatewayOrderId: order.gatewayOrderId,
      gatewayPaymentId: payment.id,
      amountMinor: order.amountMinor,
      reason: "fee_order_not_payable",
    },
    order.id,
  );
  return description;
}

async function recordAttempt(
  repo: RazorpayGatewayRepository,
  order: RazorpayGatewayOrderRecord,
  values: Pick<RazorpayPaymentAttemptRecord, "dedupeKey" | "status" | "source" | "actorId"> &
    Partial<
      Pick<
        RazorpayPaymentAttemptRecord,
        | "gatewayPaymentId"
        | "paymentMethod"
        | "errorCode"
        | "errorDescription"
        | "errorSource"
        | "errorStep"
        | "errorReason"
      >
    >,
) {
  return repo.recordAttempt({
    id: `razorpay_attempt_${crypto.randomUUID()}`,
    tenantId: order.tenantId,
    internalOrderId: order.id,
    gatewayOrderId: order.gatewayOrderId,
    studentId: order.studentId,
    studentName: order.studentName,
    campusId: order.campusId,
    academicYearId: order.academicYearId,
    amountMinor: order.amountMinor,
    currency: order.currency,
    occurredAt: new Date(),
    ...values,
  });
}

async function audit(
  repo: RazorpayGatewayRepository,
  tenant: string,
  actor: string,
  action: string,
  outcome: "SUCCESS" | "FAILURE",
  metadata: RazorpayAuditRecord["metadata"],
  subjectId?: string,
) {
  await repo.appendAudit({
    id: `razorpay_audit_${crypto.randomUUID()}`,
    tenantId: tenant,
    actorId: actor,
    action,
    outcome,
    metadata,
    occurredAt: new Date(),
    ...(subjectId ? { subjectId } : {}),
  });
}

export async function getRazorpayGatewayConfig(
  context: RequestContext,
  deps?: RazorpayGatewayDependencies,
) {
  requirePermission(context, razorpayGatewayPermissions.manage as Permission);
  assertFinanceTenantWide(
    resolveFinanceAccessScope(context, razorpayGatewayPermissions.manage as Permission),
    "Razorpay configuration",
  );
  return configView(await (await repository(deps)).getConfig(tenantId(context)));
}

export async function listRazorpayPaymentAttempts(
  requestedLimit: unknown,
  context: RequestContext,
  deps?: RazorpayGatewayDependencies,
) {
  requirePermission(context, razorpayGatewayPermissions.manage as Permission);
  assertFinanceTenantWide(
    resolveFinanceAccessScope(context, razorpayGatewayPermissions.manage as Permission),
    "Razorpay payment attempts",
  );
  const tenant = tenantId(context);
  await reconcileRazorpayOrders({ tenantId: tenant, limit: 20 }, deps).catch(() => undefined);
  const limit =
    typeof requestedLimit === "number" && Number.isInteger(requestedLimit)
      ? Math.min(Math.max(requestedLimit, 1), 100)
      : 50;
  return (await (await repository(deps)).listAttemptPage(tenant, limit, 0)).items.map(attemptView);
}

export async function listRazorpayPaymentAttemptPage(
  requestedLimit: unknown,
  requestedOffset: unknown,
  context: RequestContext,
  deps?: RazorpayGatewayDependencies,
): Promise<RazorpayPaymentAttemptPageView> {
  requirePermission(context, razorpayGatewayPermissions.manage as Permission);
  assertFinanceTenantWide(
    resolveFinanceAccessScope(context, razorpayGatewayPermissions.manage as Permission),
    "Razorpay payment attempts",
  );
  const tenant = tenantId(context);
  await reconcileRazorpayOrders({ tenantId: tenant, limit: 20 }, deps).catch(() => undefined);
  const limit =
    typeof requestedLimit === "number" && Number.isInteger(requestedLimit)
      ? Math.min(Math.max(requestedLimit, 1), 100)
      : 25;
  const offset =
    typeof requestedOffset === "number" && Number.isInteger(requestedOffset)
      ? Math.max(requestedOffset, 0)
      : 0;
  const page = await (await repository(deps)).listAttemptPage(tenant, limit, offset);
  return {
    items: page.items.map(attemptView),
    total: page.total,
    limit,
    offset,
  };
}

export async function saveRazorpayGatewayConfig(
  input: unknown,
  context: RequestContext,
  deps?: RazorpayGatewayDependencies,
) {
  requirePermission(context, razorpayGatewayPermissions.manage as Permission);
  assertFinanceTenantWide(
    resolveFinanceAccessScope(context, razorpayGatewayPermissions.manage as Permission),
    "Razorpay configuration",
  );
  const tenant = tenantId(context);
  const actor = actorId(context);
  const validated = validateRazorpayConfig(input);
  const repo = await repository(deps);
  const current = await repo.getConfig(tenant);
  const credentialsChanged = Boolean(
    validated.keyId || validated.keySecret || validated.webhookSecret,
  );
  if (!isModeAllowed(validated.mode) && (validated.enabled || credentialsChanged))
    throw new ConflictError("Live Razorpay mode is available only in production");
  const modeChanged = current?.credentialsConfigured && current.mode !== validated.mode;
  if (modeChanged && !(validated.keyId && validated.keySecret && validated.webhookSecret))
    throw new ConflictError("save credentials for the selected Razorpay mode");
  let activeCredentials = credentialsChanged ? await credentialStore(deps).get(tenant) : null;
  if (credentialsChanged) {
    activeCredentials = {
      keyId: validated.keyId ?? activeCredentials?.keyId ?? "",
      keySecret: validated.keySecret ?? activeCredentials?.keySecret ?? "",
      webhookSecret: validated.webhookSecret ?? activeCredentials?.webhookSecret ?? "",
    };
    if (
      !activeCredentials.keyId ||
      !activeCredentials.keySecret ||
      !activeCredentials.webhookSecret
    )
      throw new ConflictError(
        "provide the key ID, key secret and webhook secret before enabling online payments",
      );
  }
  const configured = Boolean(activeCredentials) || current?.credentialsConfigured === true;
  if (validated.enabled && !configured)
    throw new ConflictError("save Razorpay credentials before enabling online payments");
  if (activeCredentials) await credentialStore(deps).save(tenant, activeCredentials);
  const now = new Date();
  const record: RazorpayGatewayConfigRecord = {
    tenantId: tenant,
    enabled: validated.enabled,
    mode: validated.mode,
    minimumAnnualInstallmentMinor:
      validated.minimumAnnualInstallmentMinor ?? current?.minimumAnnualInstallmentMinor ?? 0,
    credentialsConfigured: configured,
    connectionVerifiedAt: credentialsChanged ? null : (current?.connectionVerifiedAt ?? null),
    webhookKey: current?.webhookKey ?? crypto.randomUUID().replaceAll("-", ""),
    updatedBy: actor,
    createdAt: current?.createdAt ?? now,
    updatedAt: now,
    ...(activeCredentials
      ? { keyIdLast4: activeCredentials.keyId.slice(-4) }
      : current?.keyIdLast4
        ? { keyIdLast4: current.keyIdLast4 }
        : {}),
  };
  if (validated.enabled) {
    // Persist the disabled state first. If Razorpay credentials are stale or invalid,
    // portals must not continue advertising checkout as enabled.
    await repo.saveConfig({ ...record, enabled: false });
    try {
      const activeCredentials = await credentialStore(deps).get(tenant);
      if (!activeCredentials) throw new ConflictError("Razorpay credentials are not configured");
      if (!credentialsMatchMode(validated.mode, activeCredentials.keyId))
        throw new ConflictError("Razorpay key ID does not match the selected mode");
      await api(activeCredentials, deps).testConnection();
    } catch {
      await audit(repo, tenant, actor, "RAZORPAY_CONFIGURATION_UPDATED", "FAILURE", {
        enabled: false,
        mode: validated.mode,
        credentialsChanged,
      });
      throw new ConflictError(
        "Razorpay connection could not be verified; checkout remains disabled",
      );
    }
  }
  const saved = await repo.saveConfig({
    ...record,
    ...(validated.enabled ? { connectionVerifiedAt: now } : {}),
  });
  await audit(repo, tenant, actor, "RAZORPAY_CONFIGURATION_UPDATED", "SUCCESS", {
    enabled: saved.enabled,
    mode: saved.mode,
    credentialsChanged,
    minimumAnnualInstallmentMinor: saved.minimumAnnualInstallmentMinor ?? 0,
  });
  return configView(saved);
}

export async function testRazorpayGatewayConnection(
  context: RequestContext,
  deps?: RazorpayGatewayDependencies,
) {
  requirePermission(context, razorpayGatewayPermissions.manage as Permission);
  assertFinanceTenantWide(
    resolveFinanceAccessScope(context, razorpayGatewayPermissions.manage as Permission),
    "Razorpay configuration",
  );
  const tenant = tenantId(context);
  const actor = actorId(context);
  const repo = await repository(deps);
  const config = await repo.getConfig(tenant);
  if (config && !isModeAllowed(config.mode))
    throw new ConflictError("Live Razorpay mode is available only in production");
  const credentials = await credentialStore(deps).get(tenant);
  if (!credentials) throw new ConflictError("Razorpay credentials are not configured");
  if (config && !credentialsMatchMode(config.mode, credentials.keyId))
    throw new ConflictError("Razorpay key ID does not match the selected mode");
  try {
    await api(credentials, deps).testConnection();
    if (config) {
      const verifiedAt = new Date();
      await repo.saveConfig({
        ...config,
        ...(config.connectionVerifiedAt ? {} : { enabled: false }),
        connectionVerifiedAt: verifiedAt,
        updatedAt: verifiedAt,
      });
    }
    await audit(repo, tenant, actor, "RAZORPAY_CONNECTION_TESTED", "SUCCESS", {});
    return { ok: true, checkedAt: new Date().toISOString() };
  } catch (error) {
    await audit(repo, tenant, actor, "RAZORPAY_CONNECTION_TESTED", "FAILURE", {});
    throw error;
  }
}

export async function createRazorpayOrder(
  input: unknown,
  context: RequestContext,
  deps?: RazorpayGatewayDependencies,
  portalScope?: { academicYearId: string; campusId: string },
) {
  requirePermission(context, razorpayGatewayPermissions.pay as Permission);
  const access = resolveFinanceAccessScope(context, razorpayGatewayPermissions.pay as Permission);
  const tenant = tenantId(context);
  const actor = actorId(context);
  const validated = validateCreateRazorpayOrder(input);
  function checkScope(item: { campusId: string; academicYearId: string; studentId: string }) {
    if (
      portalScope &&
      (item.studentId !== validated.studentId ||
        item.academicYearId !== portalScope.academicYearId ||
        item.campusId !== portalScope.campusId)
    )
      throw new ConflictError(
        "Select a fee order for the current campus and active academic year.",
      );
  }
  const repo = await repository(deps);
  const config = await repo.getConfig(tenant);
  if (!config?.enabled)
    throw new ConflictError("online payments are disabled for this institution");
  if (!config.connectionVerifiedAt)
    throw new ConflictError("verify Razorpay connection before accepting online payments");
  if (!isModeAllowed(config.mode))
    throw new ConflictError("Live Razorpay mode is available only in production");
  const credentials = await credentialStore(deps).get(tenant);
  if (!credentials) throw new ConflictError("Razorpay credentials are not configured");
  if (!credentialsMatchMode(config.mode, credentials.keyId))
    throw new ConflictError("Razorpay key ID does not match the selected mode");
  const existing = await repo.getOrderByIdempotencyKey(tenant, validated.idempotencyKey);
  if (existing) {
    checkScope(existing);
    await assertGatewayOrderAccess(access, existing, deps);
    if (existing.keyId !== credentials.keyId)
      throw new ConflictError("Razorpay keys changed; start a new checkout attempt");
    await recordAttempt(repo, existing, {
      dedupeKey: `order:${existing.gatewayOrderId}`,
      status: "ORDER_CREATED",
      source: "ORDER",
      actorId: actor,
    });
    return orderView(existing);
  }
  const feeOrders = await (deps?.feeOrders ?? feeOrderRepository());
  for (const allocation of validated.allocations) {
    const feeOrder = await feeOrders.getById(tenant, allocation.feeOrderId);
    if (!feeOrder) continue; // The payment preview returns the canonical missing-order error.
    checkScope(feeOrder);
    assertFinanceResourceAccess(access, feeOrder);
    const balanceMinor = feeOrder.balanceMinor;
    const isFullBalance = allocation.amountMinor === balanceMinor;
    const annualPartialAllowed =
      feeOrder.sourceType === "ANNUAL" && feeOrder.collectionPolicy === "PARTIAL_ALLOWED";
    if (!isFullBalance && !annualPartialAllowed)
      throw new ConflictError(
        "only annual fee orders with a partial payment schedule allow partial online payments",
      );
    if (
      annualPartialAllowed &&
      !isFullBalance &&
      allocation.amountMinor < Math.max(100, config.minimumAnnualInstallmentMinor ?? 0)
    )
      throw new ConflictError(
        "annual fee installment is below the minimum amount set by the institution",
      );
  }
  const preview = await (await payments(deps)).preview(tenant, validated);
  const internalId = `razorpay_order_${crypto.randomUUID()}`;
  const gatewayOrder = await api(credentials, deps).createOrder({
    amount: preview.amountMinor,
    currency: "INR",
    receipt: internalId.slice(0, 40),
    notes: {
      tenantId: tenant.slice(0, 256),
      studentId: validated.studentId.slice(0, 256),
      internalOrderId: internalId,
    },
  });
  if (gatewayOrder.amount !== preview.amountMinor || gatewayOrder.currency !== "INR")
    throw new ConflictError("Razorpay returned an inconsistent order amount");
  const now = new Date();
  const record = await repo.createOrder({
    id: internalId,
    tenantId: tenant,
    studentId: validated.studentId,
    studentName: preview.studentName,
    campusId: preview.campusId,
    academicYearId: preview.academicYearId,
    amountMinor: preview.amountMinor,
    currency: "INR",
    allocations: validated.allocations,
    idempotencyKey: validated.idempotencyKey,
    gatewayOrderId: gatewayOrder.id,
    keyId: credentials.keyId,
    status: "CREATED",
    createdBy: actor,
    createdAt: now,
    updatedAt: now,
    ...(validated.note ? { note: validated.note } : {}),
  });
  await recordAttempt(repo, record, {
    dedupeKey: `order:${record.gatewayOrderId}`,
    status: "ORDER_CREATED",
    source: "ORDER",
    actorId: actor,
  });
  await audit(
    repo,
    tenant,
    actor,
    "RAZORPAY_ORDER_CREATED",
    "SUCCESS",
    {
      amountMinor: record.amountMinor,
      mode: config.mode,
    },
    record.id,
  );
  return orderView(record);
}

async function settleOrder(
  order: RazorpayGatewayOrderRecord,
  gatewayPaymentId: string,
  repo: RazorpayGatewayRepository,
  paymentRepo: PaymentRepository,
  paidAt?: Date,
  gatewayDetails?: { method?: string; bank?: string | null },
) {
  if (order.status === "PAID" && order.financePaymentId) {
    const current = await paymentRepo.getById(order.tenantId, order.financePaymentId);
    if (current) return current;
  }
  // Keep the human account that initiated the checkout as the receipt collector.
  // The webhook/reconciliation actor is recorded separately in gateway audit history.
  const payment = await paymentRepo.collect(order.tenantId, order.createdBy, {
    studentId: order.studentId,
    method: "ONLINE",
    gatewayTransactionId: gatewayPaymentId,
    ...(gatewayDetails?.method ? { gatewayMethod: gatewayDetails.method } : {}),
    ...(gatewayDetails?.bank ? { gatewayBank: gatewayDetails.bank } : {}),
    note: order.note ? `${order.note} · Razorpay` : "Razorpay online payment",
    allocations: order.allocations,
    idempotencyKey: `razorpay:${gatewayPaymentId}`,
    ...(paidAt && Number.isFinite(paidAt.getTime()) ? { paidAt: paidAt.toISOString() } : {}),
  });
  await repo.markOrderPaid(order.tenantId, order.gatewayOrderId, gatewayPaymentId, payment.id);
  return toPaymentView(payment);
}

export interface ReconcileRazorpayOrdersInput {
  tenantId?: string;
  staleAfterMinutes?: number;
  expireAfterHours?: number;
  limit?: number;
  now?: Date;
}

export async function reconcileRazorpayOrders(
  input: ReconcileRazorpayOrdersInput = {},
  deps?: RazorpayGatewayDependencies,
) {
  const repo = await repository(deps);
  const configs = input.tenantId
    ? [await repo.getConfig(input.tenantId)].filter((item): item is RazorpayGatewayConfigRecord =>
        Boolean(item?.enabled),
      )
    : await repo.listEnabledConfigs();
  const staleAfterMinutes = Math.max(2, input.staleAfterMinutes ?? 10);
  const expireAfterHours = Math.max(1, input.expireAfterHours ?? 24);
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const now = input.now ?? new Date();
  const staleBefore = new Date(now.getTime() - staleAfterMinutes * 60_000);
  const expireBefore = new Date(now.getTime() - expireAfterHours * 3_600_000);
  const summary = {
    checked: 0,
    captured: 0,
    reviewRequired: 0,
    failed: 0,
    expired: 0,
    unresolved: 0,
    errors: 0,
  };

  for (const config of configs) {
    const credentials = await credentialStore(deps).get(config.tenantId);
    if (!credentials) continue;
    const gateway = api(credentials, deps);
    const staleOrders = await repo.listStaleOrders(config.tenantId, staleBefore, limit);
    for (const order of staleOrders) {
      summary.checked += 1;
      try {
        const gatewayPayments = (await gateway.fetchOrderPayments(order.gatewayOrderId)).sort(
          (left, right) => right.created_at - left.created_at,
        );
        const captured = gatewayPayments.find(
          (payment) =>
            payment.order_id === order.gatewayOrderId &&
            payment.amount === order.amountMinor &&
            payment.currency === "INR" &&
            payment.status === "captured" &&
            payment.captured,
        );
        if (captured) {
          try {
            await settleOrder(
              order,
              captured.id,
              repo,
              await payments(deps),
              new Date(captured.created_at * 1000),
              captured,
            );
          } catch (error) {
            if (!isFeeOrderNotPayable(error)) throw error;
            await recordCapturedPaymentReview(
              repo,
              order,
              { id: captured.id, ...(captured.method ? { method: captured.method } : {}) },
              "RECONCILIATION",
            );
            summary.reviewRequired += 1;
            continue;
          }
          await recordAttempt(repo, order, {
            dedupeKey: gatewayPaymentAttemptKey(captured.id, "CAPTURED"),
            status: "CAPTURED",
            source: "RECONCILIATION",
            actorId: "razorpay-reconciliation",
            gatewayPaymentId: captured.id,
            ...(captured.method ? { paymentMethod: captured.method } : {}),
          });
          summary.captured += 1;
          continue;
        }
        const failed = gatewayPayments.find(
          (payment) =>
            payment.order_id === order.gatewayOrderId &&
            payment.amount === order.amountMinor &&
            payment.currency === "INR" &&
            payment.status === "failed",
        );
        if (failed) {
          await recordAttempt(repo, order, {
            dedupeKey: gatewayPaymentAttemptKey(failed.id, "FAILED"),
            status: "FAILED",
            source: "RECONCILIATION",
            actorId: "razorpay-reconciliation",
            gatewayPaymentId: failed.id,
            ...(failed.method ? { paymentMethod: failed.method } : {}),
            ...(failed.error_code ? { errorCode: failed.error_code } : {}),
            ...(failed.error_description ? { errorDescription: failed.error_description } : {}),
            ...(failed.error_source ? { errorSource: failed.error_source } : {}),
            ...(failed.error_step ? { errorStep: failed.error_step } : {}),
            ...(failed.error_reason ? { errorReason: failed.error_reason } : {}),
          });
          await repo.markOrderFailed(order.tenantId, order.gatewayOrderId);
          summary.failed += 1;
          continue;
        }
        if (order.createdAt <= expireBefore) {
          await recordAttempt(repo, order, {
            dedupeKey: `reconciliation:${order.gatewayOrderId}:expired`,
            status: "CANCELLED",
            source: "RECONCILIATION",
            actorId: "razorpay-reconciliation",
            errorCode: "ORDER_EXPIRED",
            errorDescription: "No gateway payment was created before the checkout window expired",
            errorReason: "stale_without_payment",
          });
          await repo.markOrderFailed(order.tenantId, order.gatewayOrderId);
          summary.expired += 1;
          continue;
        }
        summary.unresolved += 1;
      } catch (error) {
        summary.errors += 1;
        await audit(
          repo,
          order.tenantId,
          "razorpay-reconciliation",
          "RAZORPAY_RECONCILIATION_FAILED",
          "FAILURE",
          {
            gatewayOrderId: order.gatewayOrderId,
            reason: error instanceof Error ? error.message.slice(0, 250) : "unknown error",
          },
          order.id,
        ).catch(() => undefined);
      }
    }
  }
  return summary;
}

export async function verifyRazorpayPayment(
  input: unknown,
  context: RequestContext,
  deps?: RazorpayGatewayDependencies,
) {
  requirePermission(context, razorpayGatewayPermissions.pay as Permission);
  const tenant = tenantId(context);
  const actor = actorId(context);
  const validated = validateRazorpayVerification(input);
  const repo = await repository(deps);
  const order = await repo.getOrderByGatewayId(tenant, validated.gatewayOrderId);
  if (!order) throw new NotFoundError("Razorpay order was not found");
  await assertGatewayOrderAccess(
    resolveFinanceAccessScope(context, razorpayGatewayPermissions.pay as Permission),
    order,
    deps,
  );
  const credentials = await credentialStore(deps).get(tenant);
  if (!credentials) throw new ConflictError("Razorpay credentials are not configured");
  if (
    !verifyRazorpayCheckoutSignature(
      order.gatewayOrderId,
      validated.gatewayPaymentId,
      validated.signature,
      credentials.keySecret,
    )
  ) {
    await audit(repo, tenant, actor, "RAZORPAY_SIGNATURE_VERIFIED", "FAILURE", {}, order.id);
    throw new BadRequestError("Razorpay payment signature is invalid");
  }
  const gatewayPayment = await api(credentials, deps).fetchPayment(validated.gatewayPaymentId);
  if (
    gatewayPayment.order_id !== order.gatewayOrderId ||
    gatewayPayment.amount !== order.amountMinor ||
    gatewayPayment.currency !== "INR" ||
    !gatewayPayment.captured ||
    gatewayPayment.status !== "captured"
  )
    throw new ConflictError("Razorpay payment is not captured or does not match the order");
  let payment;
  try {
    payment = await settleOrder(
      order,
      validated.gatewayPaymentId,
      repo,
      await payments(deps),
      new Date(gatewayPayment.created_at * 1000),
      gatewayPayment,
    );
  } catch (error) {
    if (!isFeeOrderNotPayable(error)) throw error;
    const description = await recordCapturedPaymentReview(
      repo,
      order,
      {
        id: gatewayPayment.id,
        ...(gatewayPayment.method ? { method: gatewayPayment.method } : {}),
      },
      "VERIFICATION",
    );
    throw new ConflictError(description);
  }
  await recordAttempt(repo, order, {
    dedupeKey: gatewayPaymentAttemptKey(validated.gatewayPaymentId, "CAPTURED"),
    status: "CAPTURED",
    source: "VERIFICATION",
    actorId: actor,
    gatewayPaymentId: validated.gatewayPaymentId,
  });
  await audit(
    repo,
    tenant,
    actor,
    "RAZORPAY_PAYMENT_CAPTURED",
    "SUCCESS",
    {
      amountMinor: order.amountMinor,
    },
    order.id,
  );
  return payment;
}

export async function recordRazorpayCheckoutOutcome(
  input: unknown,
  context: RequestContext,
  deps?: RazorpayGatewayDependencies,
) {
  requirePermission(context, razorpayGatewayPermissions.pay as Permission);
  const tenant = tenantId(context);
  const actor = actorId(context);
  const validated = validateRazorpayCheckoutOutcome(input);
  const repo = await repository(deps);
  const order = await repo.getOrderByGatewayId(tenant, validated.gatewayOrderId);
  if (!order) throw new NotFoundError("Razorpay order was not found");
  await assertGatewayOrderAccess(
    resolveFinanceAccessScope(context, razorpayGatewayPermissions.pay as Permission),
    order,
    deps,
  );
  const result = await recordAttempt(repo, order, {
    dedupeKey:
      validated.gatewayPaymentId && validated.status === "FAILED"
        ? gatewayPaymentAttemptKey(validated.gatewayPaymentId, "FAILED")
        : `checkout:${validated.clientAttemptId}`,
    status: validated.status,
    source: "CHECKOUT",
    actorId: actor,
    ...(validated.gatewayPaymentId ? { gatewayPaymentId: validated.gatewayPaymentId } : {}),
    ...(validated.paymentMethod ? { paymentMethod: validated.paymentMethod } : {}),
    ...(validated.errorCode ? { errorCode: validated.errorCode } : {}),
    ...(validated.errorDescription ? { errorDescription: validated.errorDescription } : {}),
    ...(validated.errorSource ? { errorSource: validated.errorSource } : {}),
    ...(validated.errorStep ? { errorStep: validated.errorStep } : {}),
    ...(validated.errorReason ? { errorReason: validated.errorReason } : {}),
  });
  await audit(
    repo,
    tenant,
    actor,
    `RAZORPAY_CHECKOUT_${validated.status}`,
    "FAILURE",
    {
      gatewayOrderId: order.gatewayOrderId,
      ...(validated.errorCode ? { errorCode: validated.errorCode } : {}),
    },
    order.id,
  );
  return attemptView(result);
}

interface RazorpayWebhookPayload {
  event?: string;
  payload?: {
    payment?: {
      entity?: {
        id?: string;
        order_id?: string;
        amount?: number;
        currency?: string;
        status?: string;
        captured?: boolean;
        created_at?: number;
        method?: string;
        bank?: string | null;
        error_code?: string;
        error_description?: string;
        error_source?: string;
        error_step?: string;
        error_reason?: string;
      };
    };
  };
}

export async function processRazorpayWebhook(
  webhookKey: string,
  eventId: string,
  signature: string,
  rawBody: string,
  deps?: RazorpayGatewayDependencies,
) {
  const repo = await repository(deps);
  const config = await repo.getConfigByWebhookKey(webhookKey);
  if (!config) throw new NotFoundError("webhook endpoint was not found");
  const credentials = await credentialStore(deps).get(config.tenantId);
  if (!credentials) throw new ConflictError("Razorpay credentials are not configured");
  if (!verifyRazorpayWebhookSignature(rawBody, signature, credentials.webhookSecret))
    throw new BadRequestError("webhook signature is invalid");
  let payload: RazorpayWebhookPayload;
  try {
    payload = JSON.parse(rawBody) as RazorpayWebhookPayload;
  } catch {
    throw new BadRequestError("webhook body is not valid JSON");
  }
  const eventType = payload.event ?? "unknown";
  const entity = payload.payload?.payment?.entity;
  if (eventType === "payment.captured" && entity?.id && entity.order_id) {
    const order = await repo.getOrderByGatewayId(config.tenantId, entity.order_id);
    if (order) {
      if (
        entity.amount !== order.amountMinor ||
        entity.currency !== "INR" ||
        entity.status !== "captured" ||
        entity.captured !== true
      )
        throw new ConflictError("webhook payment does not match the stored order");
      if (order.status === "REVIEW_REQUIRED" && order.gatewayPaymentId === entity.id) {
        const duplicate = !(await repo.claimWebhookEvent(config.tenantId, eventId, eventType));
        return { accepted: true, duplicate, reviewRequired: true };
      }
      try {
        await settleOrder(
          order,
          entity.id,
          repo,
          await payments(deps),
          typeof entity.created_at === "number" ? new Date(entity.created_at * 1000) : undefined,
          entity,
        );
      } catch (error) {
        if (!isFeeOrderNotPayable(error)) throw error;
        await recordCapturedPaymentReview(
          repo,
          order,
          { id: entity.id, ...(entity.method ? { method: entity.method } : {}) },
          "WEBHOOK",
        );
        const duplicate = !(await repo.claimWebhookEvent(config.tenantId, eventId, eventType));
        return { accepted: true, duplicate, reviewRequired: true };
      }
      await recordAttempt(repo, order, {
        dedupeKey: gatewayPaymentAttemptKey(entity.id, "CAPTURED"),
        status: "CAPTURED",
        source: "WEBHOOK",
        actorId: "razorpay-webhook",
        gatewayPaymentId: entity.id,
        ...(entity.method ? { paymentMethod: entity.method } : {}),
      });
      if (!(await repo.claimWebhookEvent(config.tenantId, eventId, eventType)))
        return { accepted: true, duplicate: true };
      await audit(
        repo,
        config.tenantId,
        "razorpay-webhook",
        "RAZORPAY_WEBHOOK_CAPTURED",
        "SUCCESS",
        { eventId, amountMinor: order.amountMinor },
        order.id,
      );
      return { accepted: true, duplicate: false };
    }
  }
  if (eventType === "payment.failed" && entity?.id && entity.order_id) {
    const order = await repo.getOrderByGatewayId(config.tenantId, entity.order_id);
    if (order) {
      if (
        entity.amount !== order.amountMinor ||
        entity.currency !== "INR" ||
        entity.status !== "failed"
      )
        throw new ConflictError("webhook payment does not match the stored order");
      await recordAttempt(repo, order, {
        dedupeKey: gatewayPaymentAttemptKey(entity.id, "FAILED"),
        status: "FAILED",
        source: "WEBHOOK",
        actorId: "razorpay-webhook",
        gatewayPaymentId: entity.id,
        ...(entity.method ? { paymentMethod: entity.method } : {}),
        ...(entity.error_code ? { errorCode: entity.error_code } : {}),
        ...(entity.error_description ? { errorDescription: entity.error_description } : {}),
        ...(entity.error_source ? { errorSource: entity.error_source } : {}),
        ...(entity.error_step ? { errorStep: entity.error_step } : {}),
        ...(entity.error_reason ? { errorReason: entity.error_reason } : {}),
      });
      if (!(await repo.claimWebhookEvent(config.tenantId, eventId, eventType)))
        return { accepted: true, duplicate: true };
      await audit(
        repo,
        config.tenantId,
        "razorpay-webhook",
        "RAZORPAY_WEBHOOK_FAILED",
        "FAILURE",
        {
          eventId,
          amountMinor: order.amountMinor,
          ...(entity.error_code ? { errorCode: entity.error_code } : {}),
        },
        order.id,
      );
      return { accepted: true, duplicate: false };
    }
  }
  if (!(await repo.claimWebhookEvent(config.tenantId, eventId, eventType)))
    return { accepted: true, duplicate: true };
  return { accepted: true, duplicate: false };
}
