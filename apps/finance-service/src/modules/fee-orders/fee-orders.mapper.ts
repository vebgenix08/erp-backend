import type { FeeOrderRecord } from "./fee-orders.model";

/** Keep the original pricing on file without presenting it as the student's current class. */
export function feeStructureLabel(order: FeeOrderRecord) {
  return order.placementReviewRequired ? "Annual fee (under review)" : order.structureName;
}

export function toFeeOrderView(record: FeeOrderRecord) {
  return {
    ...record,
    structureName: feeStructureLabel(record),
    collectionPolicy: record.collectionPolicy ?? "PARTIAL_ALLOWED",
    charges: record.charges.map((charge) => ({
      ...charge,
      refundable: charge.refundable ?? false,
    })),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    closedAt: record.closedAt?.toISOString(),
  };
}
