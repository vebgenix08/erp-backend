import type { PaymentAllocationInput } from "../payments/payments.model";

export type RazorpayMode = "TEST" | "LIVE";
export type RazorpayOrderStatus = "CREATED" | "PAID" | "FAILED";

export interface RazorpayGatewayConfigRecord {
  tenantId: string;
  enabled: boolean;
  mode: RazorpayMode;
  keyIdLast4?: string;
  credentialsConfigured: boolean;
  webhookKey: string;
  updatedBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface RazorpayGatewayConfigView {
  enabled: boolean;
  mode: RazorpayMode;
  keyIdLast4?: string;
  credentialsConfigured: boolean;
  webhookPath: string;
  updatedBy?: string;
  updatedAt?: string;
}

export interface SaveRazorpayGatewayConfigInput {
  enabled: boolean;
  mode: RazorpayMode;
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
