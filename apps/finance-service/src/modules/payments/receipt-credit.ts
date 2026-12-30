import type { FeeOrderRecord } from "../fee-orders/fee-orders.model";

export function receiptCredit(orders: FeeOrderRecord[], format: (minor: number) => string) {
  const credit = orders.reduce((sum, order) => sum + (order.transferCreditMinor ?? 0), 0);
  const closed = orders.reduce(
    (total, order) =>
      order.status === "CLOSED" && order.closureReason === "CAMPUS_TRANSFER"
        ? total + (order.closedBalanceMinor ?? 0)
        : total,
    0,
  );
  return {
    paidToDate: orders.reduce((sum, order) => sum + order.paidMinor, credit),
    note: [
      credit > 0 ? format(credit) + " paid at the previous campus and applied to this fee." : "",
      closed > 0 ? format(closed) + " of the original fee was closed on campus transfer." : "",
    ]
      .filter(Boolean)
      .join(" "),
  };
}
