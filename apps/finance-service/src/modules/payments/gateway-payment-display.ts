import type { PaymentRecord } from "./payments.model";

type GatewayPayment = Pick<
  PaymentRecord,
  "method" | "gatewayTransactionId" | "gatewayMethod" | "gatewayBank" | "reference"
>;

const isRazorpayPaymentId = (value: string) => /^pay_[a-z\d_]+$/i.test(value.trim());

/** Keep provider IDs out of the method/bank and office-reference fields. */
export function gatewayTransactionId(payment: GatewayPayment) {
  if (payment.method !== "ONLINE") return undefined;
  const explicitId = payment.gatewayTransactionId?.trim();
  if (explicitId) return explicitId;

  // Older records stored Razorpay's payment ID in `reference` before the
  // gateway-specific field existed. Only migrate values that look like IDs.
  const legacyId = payment.reference?.trim();
  return legacyId && isRazorpayPaymentId(legacyId) ? legacyId : undefined;
}

export function officePaymentReference(payment: GatewayPayment) {
  if (payment.method === "ONLINE") return undefined;
  return payment.reference?.trim() || undefined;
}

export function paymentChannelLabel(payment: GatewayPayment) {
  if (payment.method !== "ONLINE") return payment.method.replaceAll("_", " ");

  const normalizedMethod = payment.gatewayMethod
    ?.trim()
    .toLowerCase()
    .replace(/[\s_-]/g, "");
  const methodLabels: Record<string, string> = {
    netbanking: "Net Banking",
    upi: "UPI",
    card: "Card",
    wallet: "Wallet",
    emi: "EMI",
    paylater: "Pay Later",
  };
  const label = (normalizedMethod && methodLabels[normalizedMethod]) || "Razorpay";
  const bank = payment.gatewayBank?.trim();
  const safeBank = bank && !isRazorpayPaymentId(bank) ? bank : undefined;
  return safeBank ? `${label} · ${safeBank}` : label;
}

/** Office method is already shown in the receipt's Mode field. */
export function paymentBankOrUpi(payment: GatewayPayment) {
  return payment.method === "ONLINE" ? paymentChannelLabel(payment) : "-";
}

export function paymentReceivedBy(payment: GatewayPayment, collectedByName?: string) {
  return payment.method === "ONLINE"
    ? "System – Razorpay"
    : collectedByName?.trim() || "Institution payment desk";
}
