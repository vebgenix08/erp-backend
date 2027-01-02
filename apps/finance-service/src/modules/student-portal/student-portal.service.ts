import { BadRequestError } from "@school-erp/errors";
import { feeStructureLabel } from "../fee-orders/fee-orders.mapper";
import { feeOrderRepository, type FeeOrderRepository } from "../fee-orders/fee-orders.repository";
import { paymentRepository, type PaymentRepository } from "../payments/payments.repository";

export interface StudentPortalFeeLedgerDependencies {
  orders?: FeeOrderRepository;
  payments?: PaymentRepository;
}

/** Never calculate a family's balance from just the first repository page. */
async function readLedgerRows<T extends { id: string }>(
  page: (offset: number) => Promise<{ items: T[]; total: number }>,
) {
  const first = await page(0);
  if (first.total === undefined || first.total === first.items.length) return first.items;
  const items = [...first.items];
  const changed = () => new Error("The fee ledger changed. Refresh to see the latest balance.");
  if (!items.length) throw changed();
  while (items.length < first.total) {
    const next = await page(items.length);
    if (next.total !== first.total || !next.items.length) throw changed();
    items.push(...next.items);
  }
  if (items.length !== first.total || new Set(items.map((item) => item.id)).size !== items.length)
    throw changed();
  return items;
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
  const [ordersRepo, paymentsRepo] = await Promise.all([
    dependencies.orders ?? feeOrderRepository(),
    dependencies.payments ?? paymentRepository(),
  ]);
  const filter = { studentId, ...(academicYearId ? { academicYearId } : {}), limit: 200 };
  const [orders, payments] = await Promise.all([
    readLedgerRows((offset) => ordersRepo.listPage(tenantId, { ...filter, offset })),
    readLedgerRows((offset) => paymentsRepo.listPage(tenantId, { ...filter, offset })),
  ]);
  const orderItems = orders.map((order) => ({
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
    studentName: orders[0]?.studentName ?? payments[0]?.studentName ?? "Student",
    totalAmount: orders.reduce((sum, order) => sum + order.totalMinor, 0) / 100,
    paidAmount: orders.reduce((sum, order) => sum + order.paidMinor, 0) / 100,
    balance: orders.reduce((sum, order) => sum + order.balanceMinor, 0) / 100,
    orders: orderItems,
    payments: payments.map((payment) => ({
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
