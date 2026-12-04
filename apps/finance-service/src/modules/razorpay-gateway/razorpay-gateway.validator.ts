import { BadRequestError } from "@school-erp/errors";
import { validateCollectPayment } from "../payments/payments.validator";
import type {
  CreateRazorpayOrderInput,
  SaveRazorpayGatewayConfigInput,
  VerifyRazorpayPaymentInput,
  RecordRazorpayCheckoutOutcomeInput,
} from "./razorpay-gateway.model";

function object(input: unknown, message: string) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new BadRequestError(message);
  return input as Record<string, unknown>;
}

function optionalText(value: unknown, field: string) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new BadRequestError(`${field} must be text`);
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, 500);
}

function text(value: unknown, field: string) {
  if (typeof value !== "string" || !value.trim()) throw new BadRequestError(`${field} is required`);
  return value.trim();
}

export function validateRazorpayConfig(input: unknown): SaveRazorpayGatewayConfigInput {
  const value = object(input, "Razorpay configuration is required");
  if (typeof value.enabled !== "boolean") throw new BadRequestError("enabled must be a boolean");
  const mode = text(value.mode, "mode").toUpperCase();
  if (mode !== "TEST" && mode !== "LIVE") throw new BadRequestError("mode must be TEST or LIVE");
  const credentialFields = ["keyId", "keySecret", "webhookSecret"] as const;
  const provided = credentialFields.filter(
    (field) => typeof value[field] === "string" && Boolean((value[field] as string).trim()),
  );
  if (provided.length > 0 && provided.length !== credentialFields.length)
    throw new BadRequestError("key ID, key secret and webhook secret must be saved together");
  const result: SaveRazorpayGatewayConfigInput = { enabled: value.enabled, mode };
  if (value.minimumAnnualInstallmentMinor !== undefined) {
    const minimum = value.minimumAnnualInstallmentMinor;
    if (
      typeof minimum !== "number" ||
      !Number.isSafeInteger(minimum) ||
      minimum < 0 ||
      minimum > 2_147_483_647
    )
      throw new BadRequestError(
        "minimumAnnualInstallmentMinor must be a non-negative amount in paise",
      );
    result.minimumAnnualInstallmentMinor = minimum;
  }
  if (provided.length === credentialFields.length) {
    result.keyId = text(value.keyId, "keyId");
    result.keySecret = text(value.keySecret, "keySecret");
    result.webhookSecret = text(value.webhookSecret, "webhookSecret");
    if (!result.keyId.startsWith(mode === "TEST" ? "rzp_test_" : "rzp_live_"))
      throw new BadRequestError(`key ID does not match ${mode.toLowerCase()} mode`);
    if (result.keySecret.length < 8 || result.webhookSecret.length < 8)
      throw new BadRequestError("gateway secrets are too short");
  }
  return result;
}

export function validateCreateRazorpayOrder(input: unknown): CreateRazorpayOrderInput {
  const value = object(input, "online payment input is required");
  const validated = validateCollectPayment({
    ...value,
    method: "ONLINE",
    reference: "razorpay-pending",
  });
  return {
    studentId: validated.studentId,
    allocations: validated.allocations,
    idempotencyKey: validated.idempotencyKey,
    ...(validated.note ? { note: validated.note } : {}),
  };
}

export function validateRazorpayVerification(input: unknown): VerifyRazorpayPaymentInput {
  const value = object(input, "payment verification input is required");
  return {
    gatewayOrderId: text(value.gatewayOrderId, "gatewayOrderId"),
    gatewayPaymentId: text(value.gatewayPaymentId, "gatewayPaymentId"),
    signature: text(value.signature, "signature"),
  };
}

export function validateRazorpayCheckoutOutcome(
  input: unknown,
): RecordRazorpayCheckoutOutcomeInput {
  const value = object(input, "checkout outcome is required");
  const status = text(value.status, "status").toUpperCase();
  if (status !== "FAILED" && status !== "CANCELLED")
    throw new BadRequestError("status must be FAILED or CANCELLED");
  const result: RecordRazorpayCheckoutOutcomeInput = {
    gatewayOrderId: text(value.gatewayOrderId, "gatewayOrderId"),
    clientAttemptId: text(value.clientAttemptId, "clientAttemptId"),
    status,
  };
  for (const field of [
    "gatewayPaymentId",
    "paymentMethod",
    "errorCode",
    "errorDescription",
    "errorSource",
    "errorStep",
    "errorReason",
  ] as const) {
    const parsed = optionalText(value[field], field);
    if (parsed) result[field] = parsed;
  }
  return result;
}
