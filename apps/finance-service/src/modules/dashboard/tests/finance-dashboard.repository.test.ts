import assert from "node:assert/strict";
import test from "node:test";
import { MongoFinanceDashboardRepository } from "../finance-dashboard.repository";

test("finance dashboard includes voided receipts in gross so adjustments are subtracted once", async () => {
  const pipelines: Array<Array<Record<string, unknown>>> = [];
  const results = [
    {
      totalMinor: 3_600_000,
      balanceMinor: 1_800_000,
      openOrders: 1,
      paidOrders: 1,
    },
    { amountMinor: 3_600_000, count: 3, todayMinor: 0 },
    { amountMinor: 1_800_000, count: 1, todayMinor: 1_800_000 },
  ];
  const collection = (index: number) =>
    ({
      aggregate: (pipeline: Array<Record<string, unknown>>) => {
        pipelines[index] = pipeline;
        return { toArray: async () => [results[index]] };
      },
    }) as never;
  const repository = new MongoFinanceDashboardRepository(
    collection(0),
    collection(1),
    collection(2),
  );

  const summary = await repository.summarize("tenant_1", {
    campusId: "campus_1",
    academicYearId: "year_1",
    today: "2026-11-22",
  });

  assert.deepEqual(pipelines[1]?.[0], {
    $match: {
      tenantId: "tenant_1",
      campusId: "campus_1",
      academicYearId: "year_1",
    },
  });
  assert.equal(summary.grossCollectedMinor, 3_600_000);
  assert.equal(summary.reversedMinor, 1_800_000);
  assert.equal(summary.collectedMinor, 1_800_000);
  assert.equal(summary.paymentCount, 3);
  assert.equal(summary.adjustmentCount, 1);
});
