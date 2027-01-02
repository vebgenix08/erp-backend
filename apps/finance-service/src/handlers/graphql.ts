import type { RequestContext } from "@school-erp/api";
import { normalizePermissions } from "@school-erp/auth";
import { ForbiddenError, NotFoundError, ValidationError, toGraphqlError } from "@school-erp/errors";
import { feeConfigurationPermissions } from "../modules/fee-configuration/fee-configuration.permissions";
import { paymentPermissions } from "../modules/payments/payments.permissions";
import { feeOrderPermissions } from "../modules/fee-orders/fee-orders.permissions";
import {
  getFeeOrder,
  listFeeOrderPage,
  listFeeOrders,
} from "../modules/fee-orders/fee-orders.service";
import {
  collectPayment,
  getReceipt,
  getReceiptDocument,
  listPaymentPage,
  listPayments,
} from "../modules/payments/payments.service";
import { indiaCalendarDate } from "../lib/india-date";
import { paymentRepository } from "../modules/payments/payments.repository";
import {
  createFeeHead,
  createFeeMapping,
  createFeeSchedule,
  createFeeStructure,
  listFeeConfiguration,
  setFeeConfigurationStatus,
  updateFeeHead,
} from "../modules/fee-configuration/fee-configuration.service";
import { hydrateFinanceRuntimeConfig } from "./runtime-config";
import { getStudentPortalFeeLedger } from "../modules/student-portal/student-portal.service";
import { financeDashboardPermissions } from "../modules/dashboard/finance-dashboard.permissions";
import { getFinanceDashboard } from "../modules/dashboard/finance-dashboard.service";
import { paymentAdjustmentPermissions } from "../modules/payment-adjustments/payment-adjustments.permissions";
import {
  createPaymentAdjustment,
  listPaymentAdjustments,
} from "../modules/payment-adjustments/payment-adjustments.service";
import { feeOrderRecoveryPermissions } from "../modules/fee-order-recovery/fee-order-recovery.permissions";
import {
  listFeeOrderRecoveries,
  retryFeeOrderRecovery,
} from "../modules/fee-order-recovery/fee-order-recovery.service";
import { receiptTemplatePermissions } from "../modules/receipt-template/receipt-template.permissions";
import {
  getReceiptTemplate,
  saveReceiptTemplate,
} from "../modules/receipt-template/receipt-template.service";
import { generalChargePermissions } from "../modules/general-charges/general-charges.permissions";
import {
  createGeneralCharge,
  listGeneralCharges,
  retryGeneralCharge,
} from "../modules/general-charges/general-charges.service";
import { readFinanceDashboardSlice } from "../modules/admin-dashboard/admin-dashboard-slice.repository";
import { hydrateConfiguredAuthorization } from "@school-erp/service-client";
import { razorpayGatewayPermissions } from "../modules/razorpay-gateway/razorpay-gateway.permissions";
import {
  createRazorpayOrder,
  getFeeOrderPaymentAvailability,
  getRazorpayGatewayConfig,
  saveRazorpayGatewayConfig,
  testRazorpayGatewayConnection,
  verifyRazorpayPayment,
  listRazorpayPaymentAttempts,
  listRazorpayPaymentAttemptPage,
  recordRazorpayCheckoutOutcome,
  getStudentPortalRazorpayAvailability,
} from "../modules/razorpay-gateway/razorpay-gateway.service";
import { razorpayGatewayRepository } from "../modules/razorpay-gateway/razorpay-gateway.repository";

interface Event {
  info: { fieldName: string };
  arguments?: Record<string, unknown>;
  identity?: { sub?: string; claims?: Record<string, unknown> } | null;
  request?: { headers?: Record<string, string> };
  source?: string;
  operation?: string;
  payload?: Record<string, unknown>;
}
const adminPermissions = [
  ...Object.values(financeDashboardPermissions),
  ...Object.values(feeConfigurationPermissions),
  ...Object.values(feeOrderPermissions),
  ...Object.values(generalChargePermissions),
  ...Object.values(paymentPermissions),
  ...Object.values(paymentAdjustmentPermissions),
  ...Object.values(feeOrderRecoveryPermissions),
  ...Object.values(receiptTemplatePermissions),
  ...Object.values(razorpayGatewayPermissions),
];
function claim(claims: Record<string, unknown>, ...names: string[]) {
  for (const name of names) {
    const value = claims[name];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}
function context(event: Event): RequestContext {
  const claims = event.identity?.claims ?? {};
  const groupsValue = claims["cognito:groups"];
  const groups = Array.isArray(groupsValue)
    ? groupsValue
    : typeof groupsValue === "string"
      ? groupsValue.split(",")
      : [];
  const role =
    claim(claims, "custom:role", "role") ??
    (groups.includes("TENANT_ADMIN") ? "TENANT_ADMIN" : undefined);
  const userId = event.identity?.sub ?? claim(claims, "sub");
  const tenantId = claim(claims, "custom:tenantId", "tenantId");
  if (!userId || !tenantId) throw new ForbiddenError("authenticated tenant identity is required");
  const permissions = normalizePermissions([
    ...(role === "TENANT_ADMIN" ? adminPermissions : []),
    ...normalizePermissions(claims["custom:permissions"] ?? claims.permissions),
  ]);
  return {
    requestId: event.request?.headers?.["x-amzn-trace-id"] ?? `gql_${crypto.randomUUID()}`,
    path: `graphql:${event.info.fieldName}`,
    method: "POST",
    headers: event.request?.headers ?? {},
    query: {},
    body: event.arguments ?? {},
    params: {},
    tenantContext: { tenantId, source: "jwt-claims", resolvedAt: new Date() },
    authContext: {
      source: "jwt-claims",
      authenticatedAt: new Date(),
      user: { id: userId, role, permissions, source: "jwt-claims" },
    },
  };
}
function requiredObject(args: Record<string, unknown>, name: string) {
  const value = args[name];
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ValidationError([{ field: name, message: `${name} is required` }]);
  return value;
}
function requiredText(args: Record<string, unknown>, name: string) {
  const value = args[name];
  if (typeof value !== "string" || !value.trim())
    throw new ValidationError([{ field: name, message: `${name} is required` }]);
  return value.trim();
}

function portalInternalContext(
  tenantId: string,
  userId: string,
  permission: string,
): RequestContext {
  const now = new Date();
  return {
    requestId: `portal_${crypto.randomUUID()}`,
    path: "internal:student-parent-portal",
    method: "POST",
    headers: {},
    query: {},
    body: undefined,
    params: {},
    tenantContext: { tenantId, source: "request", resolvedAt: now },
    authContext: {
      source: "request",
      authenticatedAt: now,
      user: {
        id: userId,
        role: "PORTAL_USER",
        permissions: normalizePermissions([permission]),
        source: "request",
      },
    },
  };
}

function internalText(payload: Record<string, unknown>, field: string) {
  const value = payload[field];
  if (typeof value !== "string" || !value.trim())
    throw new ValidationError([{ field: `payload.${field}`, message: `${field} is required` }]);
  return value.trim();
}

function internalStudentIds(payload: Record<string, unknown>) {
  const value = payload.allowedStudentIds;
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string" || !id.trim()))
    throw new ValidationError([
      { field: "payload.allowedStudentIds", message: "linked student access is required" },
    ]);
  return value.map((id) => String(id).trim());
}

function internalInput(payload: Record<string, unknown>) {
  const value = payload.input;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ValidationError([{ field: "payload.input", message: "input is required" }]);
  return value as Record<string, unknown>;
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

export async function handleFinanceGraphql(event: Event) {
  const ctx = context(event);
  await hydrateConfiguredAuthorization(ctx);
  const args = event.arguments ?? {};
  switch (event.info.fieldName) {
    case "feeConfiguration":
      return listFeeConfiguration(requiredObject(args, "scope"), ctx);
    case "financeDashboard":
      return getFinanceDashboard(requiredObject(args, "scope"), ctx);
    case "financeReceipt":
      return getReceipt(requiredText(args, "paymentId"), ctx);
    case "financeReceiptTemplate":
      return getReceiptTemplate(ctx);
    case "financePayments":
      return listPayments(args.filter, ctx);
    case "financePaymentPage":
      return listPaymentPage(args.filter, ctx);
    case "financePaymentAdjustments":
      return listPaymentAdjustments(args.filter, ctx);
    case "feeOrderRecoveries":
      return listFeeOrderRecoveries(args.filter, ctx);
    case "feeOrders":
      return listFeeOrders(args.filter, ctx);
    case "feeOrderPage":
      return listFeeOrderPage(args.filter, ctx);
    case "generalCharges":
      return listGeneralCharges(args.filter, ctx);
    case "razorpayGatewayConfig":
      return getRazorpayGatewayConfig(ctx);
    case "feeOrderPaymentAvailability":
      return getFeeOrderPaymentAvailability(requiredText(args, "feeOrderId"), ctx);
    case "razorpayPaymentAttempts":
      return listRazorpayPaymentAttempts(args.limit, ctx);
    case "razorpayPaymentAttemptPage":
      return listRazorpayPaymentAttemptPage(args.limit, args.offset, ctx);
    case "feeOrder":
      return getFeeOrder(requiredText(args, "id"), ctx);
    case "createFeeHead":
      return createFeeHead(requiredObject(args, "input"), ctx);
    case "updateFeeHead":
      return updateFeeHead(requiredText(args, "id"), requiredObject(args, "input"), ctx);
    case "createFeeSchedule":
      return createFeeSchedule(requiredObject(args, "input"), ctx);
    case "createFeeStructure":
      return createFeeStructure(requiredObject(args, "input"), ctx);
    case "createFeeMapping":
      return createFeeMapping(requiredObject(args, "input"), ctx);
    case "setFeeConfigurationStatus":
      return setFeeConfigurationStatus(
        requiredText(args, "entity") as "fee-head" | "schedule" | "structure" | "mapping",
        requiredText(args, "id"),
        requiredText(args, "status") as "ACTIVE" | "INACTIVE",
        ctx,
      );
    case "collectFinancePayment":
      return collectPayment(requiredObject(args, "input"), ctx);
    case "createGeneralCharge":
      return createGeneralCharge(requiredObject(args, "input"), ctx);
    case "retryGeneralCharge":
      return retryGeneralCharge(requiredText(args, "id"), ctx);
    case "saveFinanceReceiptTemplate":
      return saveReceiptTemplate(requiredObject(args, "input"), ctx);
    case "createFinancePaymentAdjustment":
      return createPaymentAdjustment(requiredObject(args, "input"), ctx);
    case "retryFeeOrderRecovery":
      return retryFeeOrderRecovery(requiredText(args, "id"), ctx);
    case "saveRazorpayGatewayConfig":
      return saveRazorpayGatewayConfig(requiredObject(args, "input"), ctx);
    case "testRazorpayGatewayConnection":
      return testRazorpayGatewayConnection(ctx);
    case "createRazorpayOrder":
      return createRazorpayOrder(requiredObject(args, "input"), ctx);
    case "verifyRazorpayPayment":
      return verifyRazorpayPayment(requiredObject(args, "input"), ctx);
    case "recordRazorpayCheckoutOutcome":
      return recordRazorpayCheckoutOutcome(requiredObject(args, "input"), ctx);
    default:
      throw new NotFoundError(`unsupported finance GraphQL field: ${event.info.fieldName}`);
  }
}
export async function handler(event: Event) {
  try {
    await hydrateFinanceRuntimeConfig();
    if (event.source === "erp.internal" && event.operation === "MESSAGE_RECEIPTS") {
      const p = event.payload ?? {},
        day = internalText(p, "day");
      const tenantId = internalText(p, "tenantId"),
        campusId = internalText(p, "campusId"),
        academicYearId = internalText(p, "academicYearId");
      const search = typeof p.search === "string" ? p.search.trim() : "";
      const repo = await paymentRepository();
      // Automatic receipts must not depend on the first page of a day's payments.
      const paymentId = typeof p.paymentId === "string" ? p.paymentId : undefined;
      const payment = paymentId ? await repo.getById(tenantId, paymentId) : null;
      const rows = paymentId
        ? payment && indiaCalendarDate(payment.paidAt) === day
          ? [payment]
          : []
        : await repo.list(tenantId, {
            campusId,
            academicYearId,
            status: "SUCCESS",
            paidFrom: day,
            paidTo: day,
            limit: 100,
            ...(search ? { search } : {}),
          });
      return {
        result: rows
          .filter(
            (r) =>
              r.status === "SUCCESS" &&
              !r.reversedMinor &&
              r.campusId === campusId &&
              r.academicYearId === academicYearId,
          )
          .map((r) => ({
            id: r.id,
            receipt: r.receiptNumber,
            amount: r.amountMinor,
            studentId: r.studentId,
          })),
      };
    }
    if (event.source === "erp.internal" && event.operation === "GET_STUDENT_PORTAL_FEE_LEDGER") {
      const tenantId = event.payload?.tenantId;
      const studentId = event.payload?.studentId;
      const academicYearId = event.payload?.academicYearId;
      const academicYear = event.payload?.academicYear;
      if (typeof tenantId !== "string" || typeof studentId !== "string") {
        throw new ValidationError([
          { field: "payload", message: "tenantId and studentId are required" },
        ]);
      }
      return {
        result: await getStudentPortalFeeLedger(
          tenantId.trim(),
          studentId.trim(),
          typeof academicYearId === "string" ? academicYearId : undefined,
          typeof academicYear === "string" ? academicYear : undefined,
        ),
      };
    }
    if (event.source === "erp.internal" && event.operation === "GET_PORTAL_RAZORPAY_AVAILABILITY") {
      const tenantId = internalText(event.payload ?? {}, "tenantId");
      return { result: await getStudentPortalRazorpayAvailability(tenantId) };
    }
    if (event.source === "erp.internal" && event.operation === "GET_PORTAL_RECEIPT_PDF") {
      const payload = event.payload ?? {};
      const tenantId = internalText(payload, "tenantId");
      const paymentId = internalText(payload, "paymentId");
      const actorId = internalText(payload, "actorId");
      const allowedStudentIds = internalStudentIds(payload);
      const payment = await (await paymentRepository()).getById(tenantId, paymentId);
      if (
        !payment ||
        !allowedStudentIds.includes(payment.studentId) ||
        (payload.requireSuccessful === true &&
          (payment.status !== "SUCCESS" || payment.reversedMinor))
      )
        throw new NotFoundError("receipt was not found for a linked student");
      const document = await getReceiptDocument(
        paymentId,
        portalInternalContext(tenantId, actorId, paymentPermissions.readReceipt),
        undefined,
        "STUDENT",
        "FULL_PAGE",
      );
      return {
        result: {
          fileName: document.fileName,
          contentType: document.contentType,
          base64: bytesToBase64(document.bytes),
        },
      };
    }
    if (event.source === "erp.internal" && event.operation === "CREATE_PORTAL_RAZORPAY_ORDER") {
      const payload = event.payload ?? {};
      const tenantId = internalText(payload, "tenantId");
      const actorId = internalText(payload, "actorId");
      const allowedStudentIds = internalStudentIds(payload);
      const input = internalInput(payload);
      const studentId = typeof input.studentId === "string" ? input.studentId.trim() : "";
      if (!studentId || !allowedStudentIds.includes(studentId))
        throw new ForbiddenError("this student is not linked to the signed-in portal account");
      return {
        result: await createRazorpayOrder(
          input,
          portalInternalContext(tenantId, actorId, razorpayGatewayPermissions.pay),
          undefined,
          {
            academicYearId: internalText(payload, "academicYearId"),
            campusId: internalText(payload, "campusId"),
          },
        ),
      };
    }
    if (event.source === "erp.internal" && event.operation === "VERIFY_PORTAL_RAZORPAY_PAYMENT") {
      const payload = event.payload ?? {};
      const tenantId = internalText(payload, "tenantId");
      const actorId = internalText(payload, "actorId");
      const allowedStudentIds = internalStudentIds(payload);
      const input = internalInput(payload);
      const gatewayOrderId =
        typeof input.gatewayOrderId === "string" ? input.gatewayOrderId.trim() : "";
      const order = gatewayOrderId
        ? await (await razorpayGatewayRepository()).getOrderByGatewayId(tenantId, gatewayOrderId)
        : null;
      if (!order || !allowedStudentIds.includes(order.studentId))
        throw new NotFoundError("payment order was not found for a linked student");
      return {
        result: await verifyRazorpayPayment(
          input,
          portalInternalContext(tenantId, actorId, razorpayGatewayPermissions.pay),
        ),
      };
    }
    if (
      event.source === "erp.internal" &&
      event.operation === "RECORD_PORTAL_RAZORPAY_CHECKOUT_OUTCOME"
    ) {
      const payload = event.payload ?? {};
      const tenantId = internalText(payload, "tenantId");
      const actorId = internalText(payload, "actorId");
      const allowedStudentIds = internalStudentIds(payload);
      const input = internalInput(payload);
      const gatewayOrderId =
        typeof input.gatewayOrderId === "string" ? input.gatewayOrderId.trim() : "";
      const order = gatewayOrderId
        ? await (await razorpayGatewayRepository()).getOrderByGatewayId(tenantId, gatewayOrderId)
        : null;
      if (!order || !allowedStudentIds.includes(order.studentId))
        throw new NotFoundError("payment order was not found for a linked student");
      return {
        result: await recordRazorpayCheckoutOutcome(
          input,
          portalInternalContext(tenantId, actorId, razorpayGatewayPermissions.pay),
        ),
      };
    }
    if (event.source === "erp.internal" && event.operation === "GET_ADMIN_DASHBOARD_SLICE") {
      const tenantId = event.payload?.tenantId;
      const scope = event.payload?.scope;
      if (
        typeof tenantId !== "string" ||
        !scope ||
        typeof scope !== "object" ||
        Array.isArray(scope)
      ) {
        throw new ValidationError([{ field: "payload", message: "dashboard scope is required" }]);
      }
      return {
        result: await readFinanceDashboardSlice(tenantId.trim(), scope as never),
      };
    }
    return await handleFinanceGraphql(event);
  } catch (error) {
    if (process.env.STAGE === "dev") {
      const name = error instanceof Error ? error.name : "UnknownError";
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        JSON.stringify({
          event: "finance_graphql_error",
          fieldName: event.info?.fieldName ?? "unknown",
          errorName: name,
          errorMessage: message.replace(
            /mongodb(?:\+srv)?:\/\/[^\s]+/gi,
            "[redacted database URI]",
          ),
        }),
      );
    }
    throw toGraphqlError(error, event.request?.headers?.["x-amzn-trace-id"]);
  }
}
