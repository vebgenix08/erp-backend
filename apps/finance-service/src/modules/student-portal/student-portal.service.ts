import { BadRequestError } from "@school-erp/errors";
import { feeStructureLabel } from "../fee-orders/fee-orders.mapper";
import { feeOrderRepository, type FeeOrderRepository } from "../fee-orders/fee-orders.repository";
import { paymentRepository, type PaymentRepository } from "../payments/payments.repository";

export interface StudentPortalFeeLedgerDependencies {
  orders?: FeeOrderRepository;
  payments?: PaymentRepository;
}

export async function getStudentPortalFeeLedger(
  tenantIdValue: string,
  studentIdValue: string,
  academicYearIdValue: string | undefined,
  academicYearValue: string | undefined,
  dependencies: StudentPortalFeeLedgerDependencies = {},
) {
  const tenantId = tenantIdValue.trim();
  const studentId = studentIdValue.trim();
  if (!tenantId || !studentId) throw new BadRequestError("tenantId and studentId are required");
  const academicYearId = academicYearIdValue?.trim() || undefined;
  const academicYear = academicYearValue?.trim() || undefined;
  const [orders, payments] = await Promise.all([
    (dependencies.orders ?? (await feeOrderRepository())).listPage(tenantId, {
      studentId,
      ...(academicYearId ? { academicYearId } : {}),
      limit: 200,
      offset: 0,
    }),
    (dependencies.payments ?? (await paymentRepository())).listPage(tenantId, {
      studentId,
      ...(academicYearId ? { academicYearId } : {}),
      limit: 200,
      offset: 0,
    }),
  ]);
  const orderItems = orders.items.map((order) => ({
    feeOrderId: order.id,
    orderNumber: order.orderNumber,
    title: feeStructureLabel(order) || order.scheduleName || "Fee order",
    academicYear: academicYear ?? null,
    totalAmount: order.totalMinor / 100,
    paidAmount: order.paidMinor / 100,
    ...(order.transferCreditMinor ? { transferCreditMinor: order.transferCreditMinor } : {}),
    balance: order.balanceMinor / 100,
    status: order.status,
    sourceType: order.sourceType ?? "ANNUAL",
    collectionPolicy: order.collectionPolicy ?? "PARTIAL_ALLOWED",
  }));
  return {
    studentName: orders.items[0]?.studentName ?? payments.items[0]?.studentName ?? "Student",
    totalAmount: orders.items.reduce((sum, order) => sum + order.totalMinor, 0) / 100,
    paidAmount: orders.items.reduce((sum, order) => sum + order.paidMinor, 0) / 100,
    balance: orders.items.reduce((sum, order) => sum + order.balanceMinor, 0) / 100,
    orders: orderItems,
    payments: payments.items.map((payment) => ({
      paymentId: payment.id,
      receiptNumber: payment.receiptNumber,
      amount: payment.amountMinor / 100,
      method: payment.method,
      status: payment.status,
      paidAt: payment.paidAt.toISOString(),
      ...(payment.reference ? { reference: payment.reference } : {}),
    })),
  };
}
