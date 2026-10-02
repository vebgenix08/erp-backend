import type { RequestContext } from "@school-erp/api";
import type { Permission } from "@school-erp/auth";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "@school-erp/errors";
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

export interface RazorpayGatewayDependencies {
  repository?: RazorpayGatewayRepository | Promise<RazorpayGatewayRepository>;
  credentials?: RazorpayCredentialStore;
  payments?: PaymentRepository | Promise<PaymentRepository>;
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

function configView(record: RazorpayGatewayConfigRecord | null): RazorpayGatewayConfigView {
  if (!record)
    return {
      enabled: false,
      mode: "TEST",
      credentialsConfigured: false,
      webhookPath: "",
    };
  return {
    enabled: record.enabled,
    mode: record.mode,
    credentialsConfigured: record.credentialsConfigured,
    webhookPath: `/v1/payments/razorpay/webhook/${record.webhookKey}`,
    updatedBy: record.updatedBy,
    updatedAt: record.updatedAt.toISOString(),
    ...(record.keyIdLast4 ? { keyIdLast4: record.keyIdLast4 } : {}),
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
  return configView(await (await repository(deps)).getConfig(tenantId(context)));
}

export async function listRazorpayPaymentAttempts(
  requestedLimit: unknown,
  context: RequestContext,
  deps?: RazorpayGatewayDependencies,
) {
  requirePermission(context, razorpayGatewayPermissions.manage as Permission);
  const limit =
    typeof requestedLimit === "number" && Number.isInteger(requestedLimit)
      ? Math.min(Math.max(requestedLimit, 1), 100)
      : 50;
  return (await (await repository(deps)).listAttempts(tenantId(context), limit)).map(attemptView);
}

export async function saveRazorpayGatewayConfig(
  input: unknown,
  context: RequestContext,
  deps?: RazorpayGatewayDependencies,
) {
  requirePermission(context, razorpayGatewayPermissions.manage as Permission);
  const tenant = tenantId(context);
  const actor = actorId(context);
  const validated = validateRazorpayConfig(input);
  const repo = await repository(deps);
  const current = await repo.getConfig(tenant);
  const supplied = Boolean(validated.keyId && validated.keySecret && validated.webhookSecret);
  const configured = supplied || current?.credentialsConfigured === true;
  if (current?.credentialsConfigured && current.mode !== validated.mode && !supplied)
    throw new ConflictError("save credentials for the selected Razorpay mode");
  if (validated.enabled && !configured)
    throw new ConflictError("save Razorpay credentials before enabling online payments");
  if (supplied) {
    await credentialStore(deps).save(tenant, {
      keyId: validated.keyId!,
      keySecret: validated.keySecret!,
      webhookSecret: validated.webhookSecret!,
    });
  }
  const now = new Date();
  const record: RazorpayGatewayConfigRecord = {
    tenantId: tenant,
    enabled: validated.enabled,
    mode: validated.mode,
    credentialsConfigured: configured,
    webhookKey: current?.webhookKey ?? crypto.randomUUID().replaceAll("-", ""),
    updatedBy: actor,
    createdAt: current?.createdAt ?? now,
    updatedAt: now,
    ...(supplied
      ? { keyIdLast4: validated.keyId!.slice(-4) }
      : current?.keyIdLast4
        ? { keyIdLast4: current.keyIdLast4 }
        : {}),
  };
  const saved = await repo.saveConfig(record);
  await audit(repo, tenant, actor, "RAZORPAY_CONFIGURATION_UPDATED", "SUCCESS", {
    enabled: saved.enabled,
    mode: saved.mode,
    credentialsChanged: supplied,
  });
  return configView(saved);
}

export async function testRazorpayGatewayConnection(
  context: RequestContext,
  deps?: RazorpayGatewayDependencies,
) {
  requirePermission(context, razorpayGatewayPermissions.manage as Permission);
  const tenant = tenantId(context);
  const actor = actorId(context);
  const repo = await repository(deps);
  const credentials = await credentialStore(deps).get(tenant);
  if (!credentials) throw new ConflictError("Razorpay credentials are not configured");
  try {
    await api(credentials, deps).testConnection();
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
) {
  requirePermission(context, razorpayGatewayPermissions.pay as Permission);
  const tenant = tenantId(context);
  const actor = actorId(context);
  const validated = validateCreateRazorpayOrder(input);
  const repo = await repository(deps);
  const existing = await repo.getOrderByIdempotencyKey(tenant, validated.idempotencyKey);
  if (existing) {
    await recordAttempt(repo, existing, {
      dedupeKey: `order:${existing.gatewayOrderId}`,
      status: "ORDER_CREATED",
      source: "ORDER",
      actorId: actor,
    });
    return orderView(existing);
  }
  const config = await repo.getConfig(tenant);
  if (!config?.enabled)
    throw new ConflictError("online payments are disabled for this institution");
  const credentials = await credentialStore(deps).get(tenant);
  if (!credentials) throw new ConflictError("Razorpay credentials are not configured");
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
  actor: string,
  repo: RazorpayGatewayRepository,
  paymentRepo: PaymentRepository,
) {
  if (order.status === "PAID" && order.financePaymentId) {
    const current = await paymentRepo.getById(order.tenantId, order.financePaymentId);
    if (current) return current;
  }
  const payment = await paymentRepo.collect(order.tenantId, actor, {
    studentId: order.studentId,
    method: "ONLINE",
    reference: gatewayPaymentId,
    note: order.note ? `${order.note} · Razorpay` : "Razorpay online payment",
    allocations: order.allocations,
    idempotencyKey: `razorpay:${gatewayPaymentId}`,
  });
  await repo.markOrderPaid(order.tenantId, order.gatewayOrderId, gatewayPaymentId, payment.id);
  return toPaymentView(payment);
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
  const payment = await settleOrder(
    order,
    validated.gatewayPaymentId,
    actor,
    repo,
    await payments(deps),
  );
  await recordAttempt(repo, order, {
    dedupeKey: `verification:${validated.gatewayPaymentId}`,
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
  const result = await recordAttempt(repo, order, {
    dedupeKey: `checkout:${validated.clientAttemptId}`,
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
        method?: string;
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
      await settleOrder(order, entity.id, "razorpay-webhook", repo, await payments(deps));
      await recordAttempt(repo, order, {
        dedupeKey: `webhook:${eventId}`,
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
        dedupeKey: `webhook:${eventId}`,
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
