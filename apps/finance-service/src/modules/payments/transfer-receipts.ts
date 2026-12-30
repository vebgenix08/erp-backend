import type { FinanceAccessScope } from "../../finance-scope";
import type { FeeOrderRepository } from "../fee-orders/fee-orders.repository";
import type { PaymentFilter } from "./payments.model";

// Link receipts to credited annual orders only. Keep both the source and destination
// within the caller's assigned scope, including when a student transfers again.
export async function withTransferReceipts(
  tenant: string,
  filter: PaymentFilter,
  access: FinanceAccessScope,
  orders: FeeOrderRepository,
): Promise<PaymentFilter> {
  const { campusId, academicYearId, studentId } = filter;
  if (!campusId || !academicYearId || filter.includeReportDetails) return filter;
  const classIds = [...(filter.classIds ?? []), ...(filter.classId ? [filter.classId] : [])];
  const destinations = (
    await orders.list(tenant, {
      campusId,
      academicYearId,
      sourceType: "ANNUAL",
      creditedOnly: true,
      ...(studentId ? { studentId } : {}),
      ...(classIds.length ? { classIds } : {}),
      ...(filter.feeOrderStatuses?.length ? { statuses: filter.feeOrderStatuses } : {}),
    })
  ).filter(
    (order) => order.status !== "CANCELLED" && order.status !== "CLOSED" && access.allows(order),
  );
  if (!destinations.length) return filter;
  const previous = await orders.list(tenant, {
    academicYearId,
    status: "CLOSED",
    sourceType: "ANNUAL",
    studentIds: [...new Set(destinations.map((order) => order.studentId))],
  });
  const byId = new Map(previous.map((order) => [order.id, order]));
  const byTransfer = new Map(
    previous.filter((order) => order.transferId).map((order) => [order.transferId, order]),
  );
  const ids = new Set<string>();
  for (const destination of destinations) {
    let current = destination;
    const visited = new Set<string>();
    while ((current.transferCreditMinor ?? 0) > 0 && !visited.has(current.id)) {
      visited.add(current.id);
      // Older records only have the transfer ID; closing an order replaces that ID.
      const source = current.transferSourceOrderId
        ? byId.get(current.transferSourceOrderId)
        : current === destination && current.transferId
          ? byTransfer.get(current.transferId)
          : undefined;
      if (
        !source ||
        source.closureReason !== "CAMPUS_TRANSFER" ||
        source.studentId !== destination.studentId ||
        source.academicYearId !== academicYearId ||
        !access.allows(source)
      )
        break;
      if (source.paidMinor > 0 && source.campusId !== campusId) ids.add(source.id);
      current = source;
    }
  }
  return ids.size ? { ...filter, transferOrderIds: [...ids] } : filter;
}
