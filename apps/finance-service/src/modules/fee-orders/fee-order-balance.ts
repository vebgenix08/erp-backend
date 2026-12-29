import { ConflictError } from "@school-erp/errors";
import type { FeeOrderCharge, FeeOrderRecord } from "./fee-orders.model";

// Only the applied portion of a transfer settles charges. Excess credit stays under review.
export function remainingFeeBalance(
  order: FeeOrderRecord,
  paidMinor: number,
  charges: FeeOrderCharge[],
) {
  const balance = order.totalMinor - paidMinor - (order.transferCreditMinor ?? 0);
  if (
    balance < 0 ||
    (order.transferCreditMinor &&
      balance !== charges.reduce((sum, charge) => sum + charge.balanceMinor, 0))
  ) {
    throw new ConflictError(
      "The fee balance does not match its charges. Ask Finance to review this order.",
    );
  }
  return balance;
}
