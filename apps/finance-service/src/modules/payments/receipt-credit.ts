import type { FeeOrderRecord } from "../fee-orders/fee-orders.model";

export function receiptCredit(orders: FeeOrderRecord[], format: (minor: number) => string) {
  const credit = orders.reduce((sum, order) => sum + (order.transferCreditMinor ?? 0), 0);
  return {
    paidToDate: orders.reduce((sum, order) => sum + order.paidMinor, credit),
    note:
      credit > 0 ? format(credit) + " paid at the previous campus and applied to this fee." : "",
  };
}
