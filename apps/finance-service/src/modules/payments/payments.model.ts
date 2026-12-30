import type { FeeOrderStatus } from "../fee-orders/fee-orders.model";

export type PaymentMethod = "CASH" | "CARD" | "UPI" | "BANK_TRANSFER" | "CHEQUE" | "ONLINE";
export type PaymentStatus = "SUCCESS" | "PARTIALLY_REFUNDED" | "VOIDED" | "REFUNDED";
export interface PaymentChargeAllocation {
  chargeId: string;
  feeHeadId: string;
  label: string;
  amountMinor: number;
}
export interface PaymentAllocation {
  feeOrderId: string;
  label: string;
  amountMinor: number;
  chargeAllocations: PaymentChargeAllocation[];
}
export interface PaymentRecord {
  id: string;
  tenantId: string;
  campusId: string;
  academicYearId: string;
  studentId: string;
  studentName: string;
  receiptNumber: string;
  amountMinor: number;
  reversedMinor: number;
  currency: "INR";
  method: PaymentMethod;
  /** Payment-provider transaction ID; separate from office-entered reference/UTR. */
  gatewayTransactionId?: string;
  /** Normalized payment channel returned by the gateway (for example, upi or netbanking). */
  gatewayMethod?: string;
  gatewayBank?: string;
  reference?: string;
  note?: string;
  allocations: PaymentAllocation[];
  status: PaymentStatus;
  idempotencyKey: string;
  collectedBy: string;
  paidAt: Date;
  createdAt: Date;
  updatedAt: Date;
}
export interface PaymentAllocationInput {
  feeOrderId: string;
  amountMinor: number;
  chargeAllocations?: PaymentChargeAllocationInput[];
}
export interface PaymentChargeAllocationInput {
  chargeId: string;
  amountMinor: number;
}
export interface CollectPaymentInput {
  studentId: string;
  method: PaymentMethod;
  /** Trusted internal metadata supplied only after Razorpay payment verification. */
  gatewayTransactionId?: string;
  gatewayMethod?: string;
  gatewayBank?: string;
  reference?: string;
  note?: string;
  allocations: PaymentAllocationInput[];
  idempotencyKey: string;
  paidAt?: string;
}
export interface PaymentPreview {
  studentId: string;
  studentName: string;
  campusId: string;
  academicYearId: string;
  amountMinor: number;
}
export interface PaymentFilter {
  campusId?: string;
  academicYearId?: string;
  studentId?: string;
  classId?: string;
  classIds?: string[];
  feeOrderStatuses?: FeeOrderStatus[];
  status?: PaymentStatus;
  statuses?: PaymentStatus[];
  method?: PaymentMethod;
  methods?: PaymentMethod[];
  paidFrom?: string;
  paidTo?: string;
  search?: string;
  hasReference?: boolean;
  includeReportDetails?: boolean;
  includeTransferReceipts?: boolean;
  /** Internal visibility constraints; public input validation never accepts these fields. */
  campusIds?: string[];
  feeOrderIds?: string[];
  transferOrderIds?: string[];
  limit?: number;
  offset?: number;
}
export interface PaymentPage {
  items: PaymentRecord[];
  total: number;
  limit: number;
  offset: number;
}
export interface ReceiptView {
  receiptNumber: string;
  paymentId: string;
  status: PaymentStatus;
  student: { id: string; name: string; admissionNumber?: string };
  campusId: string;
  academicYearId: string;
  currency: "INR";
  amountMinor: number;
  method: PaymentMethod;
  gatewayTransactionId?: string;
  reference?: string;
  note?: string;
  allocations: PaymentAllocation[];
  paidAt: string;
  issuedAt: string;
  collectedBy: string;
  fileName: string;
  documentHtml: string;
  templateData: Record<string, unknown>;
  paperSize: "A4" | "A5" | "THERMAL_80MM";
}
export interface ReceiptDocument {
  bytes: Uint8Array;
  contentType: "application/pdf";
  fileName: string;
}
