import assert from "node:assert/strict";
import test from "node:test";
import type { FeeOrderRepository } from "../../fee-orders/fee-orders.repository";
import type { PaymentRepository } from "../../payments/payments.repository";
import { getStudentPortalFeeLedger } from "../student-portal.service";

test("the portal separates the applied transfer credit from campus collections", async () => {
  const result = await getStudentPortalFeeLedger("tenant-1", "student-1", "year-1", "2026-27", {
    orders: {
      listPage: async () => ({
        items: [
          {
            id: "old",
            status: "CLOSED",
            totalMinor: 2_250_000,
            paidMinor: 10_000,
            balanceMinor: 0,
          },
          {
            id: "new",
            status: "PAID",
            totalMinor: 3_100_000,
            paidMinor: 3_090_000,
            transferCreditMinor: 10_000,
            balanceMinor: 0,
          },
        ],
      }),
    } as unknown as FeeOrderRepository,
    payments: { listPage: async () => ({ items: [] }) } as unknown as PaymentRepository,
  });
  assert.equal(result.paidAmount, 31_000);
  assert.equal(result.balance, 0);
  assert.equal(result.orders[1]?.paidAmount, 30_900);
  assert.equal(result.orders[1]?.transferCreditMinor, 10_000);
});

test("student fee ledger returns only the requested student's fee totals and payment history", async () => {
  const result = await getStudentPortalFeeLedger("tenant-1", "student-1", "year-1", "2026–27", {
    orders: {
      listPage: async (
        tenantId: string,
        filter: { studentId?: string; academicYearId?: string },
      ) => {
        assert.equal(tenantId, "tenant-1");
        assert.equal(filter.studentId, "student-1");
        assert.equal(filter.academicYearId, "year-1");
        return {
          items: [
            {
              id: "fee-order-1",
              orderNumber: "FEE/26-27/000001",
              structureName: "Grade 4 Annual Fee",
              scheduleName: "Annual Fee Schedule 2026–27",
              studentName: "Aarav Rao",
              totalMinor: 125_000,
              paidMinor: 50_000,
              balanceMinor: 75_000,
              status: "PARTIALLY_PAID",
            },
          ],
          total: 1,
          limit: 200,
          offset: 0,
        };
      },
    } as unknown as FeeOrderRepository,
    payments: {
      listPage: async (
        tenantId: string,
        filter: { studentId?: string; academicYearId?: string },
      ) => {
        assert.equal(tenantId, "tenant-1");
        assert.equal(filter.studentId, "student-1");
        assert.equal(filter.academicYearId, "year-1");
        return {
          items: [
            {
              id: "payment-1",
              receiptNumber: "RCP/26-27/000001",
              amountMinor: 50_000,
              method: "CASH",
              status: "SUCCESS",
              paidAt: new Date("2026-10-01T10:30:00.000Z"),
              reference: "Office counter",
              studentName: "Aarav Rao",
            },
          ],
          total: 1,
          limit: 200,
          offset: 0,
        };
      },
    } as unknown as PaymentRepository,
  });

  assert.deepEqual(result, {
    studentName: "Aarav Rao",
    totalAmount: 1250,
    paidAmount: 500,
    balance: 750,
    orders: [
      {
        feeOrderId: "fee-order-1",
        orderNumber: "FEE/26-27/000001",
        title: "Grade 4 Annual Fee",
        academicYear: "2026–27",
        totalAmount: 1250,
        paidAmount: 500,
        balance: 750,
        status: "PARTIALLY_PAID",
        sourceType: "ANNUAL",
        collectionPolicy: "PARTIAL_ALLOWED",
      },
    ],
    payments: [
      {
        paymentId: "payment-1",
        receiptNumber: "RCP/26-27/000001",
        amount: 500,
        method: "CASH",
        status: "SUCCESS",
        paidAt: "2026-10-01T10:30:00.000Z",
        reference: "Office counter",
      },
    ],
  });
});

test("loads more than 200 payments and orders without losing paise or the requested scope", async () => {
  const calls: number[] = [];
  const listPage = async (
    tenant: string,
    {
      offset,
      studentId,
      academicYearId,
      limit,
    }: { offset: number; studentId: string; academicYearId: string; limit: number },
  ) => {
    assert.equal(tenant, "tenant");
    assert.equal(studentId, "learner");
    assert.equal(academicYearId, "year");
    calls.push(offset);
    return {
      total: 201,
      items: Array.from({ length: Math.min(201 - offset, limit) }, (_, i) => ({
        id: String(i + offset),
        totalMinor: 10001,
        balanceMinor: 5001,
        paidMinor: 5000,
        paidAt: new Date(),
        amountMinor: 5000,
      })),
    };
  };
  const result = await getStudentPortalFeeLedger("tenant", "learner", "year", "2026-27", {
    orders: { listPage } as unknown as FeeOrderRepository,
    payments: { listPage } as unknown as PaymentRepository,
  });
  assert.deepEqual(calls, [0, 0, 200, 200]);
  assert.equal(result.orders.length, 201);
  assert.equal(result.payments.length, 201);
  assert.equal(result.balance, 10052.01);
  assert.equal(result.totalAmount, 20102.01);
});

test("fails closed if an order moves between ledger pages", async () => {
  await assert.rejects(
    getStudentPortalFeeLedger("tenant", "learner", "year", "2026-27", {
      orders: {
        listPage: async () => ({ total: 2, items: [{ id: "same" }] }),
      } as unknown as FeeOrderRepository,
      payments: { listPage: async () => ({ total: 0, items: [] }) } as unknown as PaymentRepository,
    }),
    /ledger changed/,
  );
});
