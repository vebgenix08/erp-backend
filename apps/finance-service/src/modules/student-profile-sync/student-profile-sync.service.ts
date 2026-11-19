import { feeOrderRepository } from "../fee-orders/fee-orders.repository";
import { paymentRepository } from "../payments/payments.repository";
import { razorpayGatewayRepository } from "../razorpay-gateway/razorpay-gateway.repository";
import { feeOrderRecoveryRepository } from "../fee-order-recovery/fee-order-recovery.repository";
import type { FeeOrderRepository } from "../fee-orders/fee-orders.repository";
import type { PaymentRepository } from "../payments/payments.repository";
import type { RazorpayGatewayRepository } from "../razorpay-gateway/razorpay-gateway.repository";
import type { FeeOrderRecoveryRepository } from "../fee-order-recovery/fee-order-recovery.repository";

export interface StudentProfileSyncDependencies {
  feeOrders?: Promise<FeeOrderRepository> | FeeOrderRepository;
  payments?: Promise<PaymentRepository> | PaymentRepository;
  razorpay?: Promise<RazorpayGatewayRepository> | RazorpayGatewayRepository;
  recoveries?: Promise<FeeOrderRecoveryRepository> | FeeOrderRecoveryRepository;
}

/** Refresh copied student names in Finance without modifying payment or receipt facts. */
export async function synchronizeStudentName(
  tenantId: string,
  studentId: string,
  studentName: string,
  deps: StudentProfileSyncDependencies = {},
) {
  const [orders, payments, razorpay, recoveries] = await Promise.all([
    deps.feeOrders ?? feeOrderRepository(),
    deps.payments ?? paymentRepository(),
    deps.razorpay ?? razorpayGatewayRepository(),
    deps.recoveries ?? feeOrderRecoveryRepository(),
  ]);
  const [feeOrders, financePayments, gatewayRecords, recoveryRecords] = await Promise.all([
    orders.updateStudentName(tenantId, studentId, studentName),
    payments.updateStudentName(tenantId, studentId, studentName),
    razorpay.updateStudentName(tenantId, studentId, studentName),
    recoveries.updateStudentName(tenantId, studentId, studentName),
  ]);
  return { feeOrders, financePayments, gatewayRecords, recoveryRecords };
}
