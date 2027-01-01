import { BadRequestError } from "@school-erp/errors";
import {
  createTenantMongoCollection,
  getMongoConnection,
  type MongoEnvLike,
  type TenantMongoCollection,
} from "@school-erp/mongodb";
import type { Document as MongoDocument } from "mongodb";
import { indiaDayBounds } from "../../lib/india-date";
import type { FinanceScopeClause } from "../../finance-scope";

export interface FinanceDashboardScope {
  campusId: string;
  academicYearId: string;
  today: string;
  scopeClauses?: FinanceScopeClause[];
  feeOrderIds?: string[];
}

export interface FinanceDashboardSummary {
  totalAssignedMinor: number;
  closedBalanceMinor: number;
  transferCreditMinor: number;
  grossCollectedMinor: number;
  reversedMinor: number;
  collectedMinor: number;
  outstandingMinor: number;
  collectedTodayMinor: number;
  openOrders: number;
  paidOrders: number;
  paymentCount: number;
  adjustmentCount: number;
}

export interface FinanceDashboardRepository {
  summarize(tenantId: string, scope: FinanceDashboardScope): Promise<FinanceDashboardSummary>;
}

interface AggregateResult {
  totalMinor?: number;
  balanceMinor?: number;
  closedBalanceMinor?: number;
  transferCreditMinor?: number;
  amountMinor?: number;
  todayMinor?: number;
  openOrders?: number;
  paidOrders?: number;
  count?: number;
}

interface FinanceTenantDocument extends MongoDocument {
  tenantId: string;
}

function requiredTenant(value: string) {
  const tenantId = value.trim();
  if (!tenantId) throw new BadRequestError("tenantId is required");
  return tenantId;
}

async function firstAggregate(
  collection: TenantMongoCollection<FinanceTenantDocument>,
  pipeline: Record<string, unknown>[],
) {
  return (await collection.aggregate<AggregateResult>(pipeline).toArray())[0] ?? {};
}

export class MongoFinanceDashboardRepository implements FinanceDashboardRepository {
  constructor(
    private readonly orders: TenantMongoCollection<FinanceTenantDocument>,
    private readonly payments: TenantMongoCollection<FinanceTenantDocument>,
    private readonly adjustments: TenantMongoCollection<FinanceTenantDocument>,
  ) {}

  async summarize(tenantId: string, scope: FinanceDashboardScope) {
    const owner = requiredTenant(tenantId);
    const orderMatch = {
      tenantId: owner,
      "record.campusId": scope.campusId,
      "record.academicYearId": scope.academicYearId,
      "record.status": { $ne: "CANCELLED" },
      ...(scope.scopeClauses
        ? {
            $and: [
              {
                $or: scope.scopeClauses.map((clause) => ({
                  ...(clause.campusIds ? { "record.campusId": { $in: clause.campusIds } } : {}),
                  ...(clause.programIds ? { "record.programId": { $in: clause.programIds } } : {}),
                  ...(clause.classIds ? { "record.classId": { $in: clause.classIds } } : {}),
                  ...(clause.sectionIds ? { "record.sectionId": { $in: clause.sectionIds } } : {}),
                })),
              },
            ],
          }
        : {}),
    };
    const transactionMatch = {
      tenantId: owner,
      campusId: scope.campusId,
      academicYearId: scope.academicYearId,
      ...(scope.feeOrderIds
        ? {
            $nor: [{ allocations: { $elemMatch: { feeOrderId: { $nin: scope.feeOrderIds } } } }],
          }
        : {}),
    };
    const { start, end } = indiaDayBounds(scope.today);

    const [orders, payments, adjustments] = await Promise.all([
      firstAggregate(this.orders, [
        { $match: orderMatch },
        {
          $group: {
            _id: null,
            totalMinor: { $sum: "$record.totalMinor" },
            balanceMinor: { $sum: "$record.balanceMinor" },
            // A closed order may already have receipts and incoming credit. Only
            // its unpaid remainder was removed when the student transferred.
            closedBalanceMinor: {
              $sum: {
                $cond: [
                  { $eq: ["$record.status", "CLOSED"] },
                  { $ifNull: ["$record.closedBalanceMinor", 0] },
                  0,
                ],
              },
            },
            transferCreditMinor: { $sum: "$record.transferCreditMinor" },
            openOrders: {
              $sum: {
                $cond: [{ $in: ["$record.status", ["OPEN", "PARTIALLY_PAID"]] }, 1, 0],
              },
            },
            paidOrders: {
              $sum: {
                $cond: [{ $eq: ["$record.status", "PAID"] }, 1, 0],
              },
            },
          },
        },
      ]),
      firstAggregate(this.payments, [
        // Keep original receipts in gross totals. The adjustment ledger is
        // subtracted below; filtering reversed payments here would subtract
        // the same void/refund twice.
        { $match: transactionMatch },
        {
          $group: {
            _id: null,
            amountMinor: { $sum: "$amountMinor" },
            // Reversed receipts remain in gross amount totals so their
            // adjustment is subtracted exactly once below. They are not
            // active collections, so exclude them from the payment count.
            count: {
              $sum: {
                $cond: [{ $in: ["$status", ["SUCCESS", "PARTIALLY_REFUNDED"]] }, 1, 0],
              },
            },
            todayMinor: {
              $sum: {
                $cond: [
                  {
                    $and: [{ $gte: ["$paidAt", start] }, { $lt: ["$paidAt", end] }],
                  },
                  "$amountMinor",
                  0,
                ],
              },
            },
          },
        },
      ]),
      firstAggregate(this.adjustments, [
        {
          $match: {
            tenantId: owner,
            campusId: scope.campusId,
            academicYearId: scope.academicYearId,
            ...(scope.feeOrderIds
              ? {
                  $nor: [
                    {
                      allocations: {
                        $elemMatch: { feeOrderId: { $nin: scope.feeOrderIds } },
                      },
                    },
                  ],
                }
              : {}),
          },
        },
        {
          $group: {
            _id: null,
            amountMinor: { $sum: "$amountMinor" },
            count: { $sum: 1 },
            todayMinor: {
              $sum: {
                $cond: [
                  {
                    $and: [{ $gte: ["$createdAt", start] }, { $lt: ["$createdAt", end] }],
                  },
                  "$amountMinor",
                  0,
                ],
              },
            },
          },
        },
      ]),
    ]);
    const grossCollectedMinor = payments.amountMinor ?? 0;
    const reversedMinor = adjustments.amountMinor ?? 0;
    return {
      totalAssignedMinor: orders.totalMinor ?? 0,
      closedBalanceMinor: orders.closedBalanceMinor ?? 0,
      transferCreditMinor: orders.transferCreditMinor ?? 0,
      grossCollectedMinor,
      reversedMinor,
      collectedMinor: grossCollectedMinor - reversedMinor,
      outstandingMinor: orders.balanceMinor ?? 0,
      collectedTodayMinor: (payments.todayMinor ?? 0) - (adjustments.todayMinor ?? 0),
      openOrders: orders.openOrders ?? 0,
      paidOrders: orders.paidOrders ?? 0,
      paymentCount: payments.count ?? 0,
      adjustmentCount: adjustments.count ?? 0,
    };
  }
}

function runtimeEnv(): MongoEnvLike {
  return (globalThis as unknown as { process?: { env?: MongoEnvLike } }).process?.env ?? {};
}

export async function createFinanceDashboardRepository(
  env: MongoEnvLike = runtimeEnv(),
): Promise<FinanceDashboardRepository> {
  const connection = await getMongoConnection(env);
  const db = connection.client.db(connection.dbName);
  return new MongoFinanceDashboardRepository(
    createTenantMongoCollection(db.collection<FinanceTenantDocument>("finance_fee_orders")),
    createTenantMongoCollection(db.collection<FinanceTenantDocument>("finance_payments")),
    createTenantMongoCollection(
      db.collection<FinanceTenantDocument>("finance_payment_adjustments"),
    ),
  );
}

let singleton: Promise<FinanceDashboardRepository> | undefined;
export function financeDashboardRepository() {
  singleton ??= createFinanceDashboardRepository();
  return singleton;
}
