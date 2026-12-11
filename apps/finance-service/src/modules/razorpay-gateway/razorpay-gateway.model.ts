import type { PaymentAllocationInput } from "../payments/payments.model";

export type RazorpayMode = "TEST" | "LIVE";
export type RazorpayOrderStatus = "CREATED" | "PAID" | "FAILED" | "REVIEW_REQUIRED";

export interface RazorpayGatewayConfigRecord {
  tenantId: string;
  enabled: boolean;
  mode: RazorpayMode;
  /** Zero keeps portal checkout at the full annual-fee balance. */
  minimumAnnualInstallmentMinor?: number;
  keyIdLast4?: string;
  credentialsConfigured: boolean;
  connectionVerifiedAt?: Date | null;
  webhookKey: string;
  updatedBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface RazorpayGatewayConfigView {
  enabled: boolean;
  mode: RazorpayMode;
  minimumAnnualInstallmentMinor: number;
  keyIdLast4?: string;
  credentialsConfigured: boolean;
  connectionVerified: boolean;
  webhookPath: string;
  updatedBy?: string;
  updatedAt?: string;
}

export interface SaveRazorpayGatewayConfigInput {
  enabled: boolean;
  mode: RazorpayMode;
  minimumAnnualInstallmentMinor?: number;
  keyId?: string;
  keySecret?: string;
  webhookSecret?: string;
}

export interface CreateRazorpayOrderInput {
  studentId: string;
  allocations: PaymentAllocationInput[];
  note?: string;
  idempotencyKey: string;
}

export interface RazorpayGatewayOrderRecord {
  id: string;
  tenantId: string;
  studentId: string;
  studentName: string;
  campusId: string;
  academicYearId: string;
  amountMinor: number;
  currency: "INR";
  allocations: PaymentAllocationInput[];
  note?: string;
  idempotencyKey: string;
  gatewayOrderId: string;
  gatewayPaymentId?: string;
  financePaymentId?: string;
  keyId: string;
  status: RazorpayOrderStatus;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface RazorpayCheckoutOrderView {
  id: string;
  gatewayOrderId: string;
  keyId: string;
  amountMinor: number;
  currency: "INR";
  studentName: string;
  description: string;
  status: RazorpayOrderStatus;
}

export interface VerifyRazorpayPaymentInput {
  gatewayOrderId: string;
  gatewayPaymentId: string;
  signature: string;
}

export type RazorpayPaymentAttemptStatus =
  | "ORDER_CREATED"
  | "FAILED"
  | "CANCELLED"
  | "CAPTURED"
  | "CAPTURED_REVIEW_REQUIRED";
export type RazorpayPaymentAttemptSource =
  | "ORDER"
  | "CHECKOUT"
  | "VERIFICATION"
  | "WEBHOOK"
  | "RECONCILIATION";

export interface RecordRazorpayCheckoutOutcomeInput {
  gatewayOrderId: string;
  clientAttemptId: string;
  status: "FAILED" | "CANCELLED";
  gatewayPaymentId?: string;
  paymentMethod?: string;
  errorCode?: string;
  errorDescription?: string;
  errorSource?: string;
  errorStep?: string;
  errorReason?: string;
}

export interface RazorpayPaymentAttemptRecord {
  id: string;
  tenantId: string;
  dedupeKey: string;
  internalOrderId: string;
  gatewayOrderId: string;
  gatewayPaymentId?: string;
  studentId: string;
  studentName: string;
  campusId: string;
  academicYearId: string;
  amountMinor: number;
  currency: "INR";
  status: RazorpayPaymentAttemptStatus;
  source: RazorpayPaymentAttemptSource;
  paymentMethod?: string;
  errorCode?: string;
  errorDescription?: string;
  errorSource?: string;
  errorStep?: string;
  errorReason?: string;
  actorId: string;
  occurredAt: Date;
}

export interface RazorpayPaymentAttemptView
  extends Omit<RazorpayPaymentAttemptRecord, "tenantId" | "dedupeKey" | "occurredAt"> {
  occurredAt: string;
}

export interface RazorpayPaymentAttemptPageView {
  items: RazorpayPaymentAttemptView[];
  total: number;
  limit: number;
  offset: number;
}

export interface RazorpayAuditRecord {
  id: string;
  tenantId: string;
  action: string;
  actorId: string;
  subjectId?: string;
  outcome: "SUCCESS" | "FAILURE";
  metadata: Record<string, string | number | boolean | undefined>;
  occurredAt: Date;
}

export interface RazorpayCredentials {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
}
