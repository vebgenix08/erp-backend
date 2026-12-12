import test from "node:test";
import assert from "node:assert/strict";
import { createMockRequestContext } from "@school-erp/test-utils";
import {
  InMemoryAcademicYearRepository,
  MongoAcademicYearRepository,
} from "../academic-years.repository";
import {
  activateAcademicYear,
  closeAcademicYear,
  createAcademicYear,
  reopenAcademicYear,
} from "../academic-years.service";

function context() {
  return createMockRequestContext({
    tenantContext: { tenantId: "tenant-1" } as any,
    authContext: {
      user: {
        id: "user-1",
        permissions: [
          "settings.academicyears.create",
          "settings.academicyears.activate",
          "settings.academicyears.close",
          "settings.academicyears.reopen",
        ],
      },
      source: "request",
      authenticatedAt: new Date(),
    } as any,
  }) as any;
}
test("first year is active and later years start as drafts", async () => {
  const repository = new InMemoryAcademicYearRepository();
  const first = await createAcademicYear(
    context(),
    { name: "2026-27", startDate: "2026-06-01", endDate: "2027-05-31" },
    { repository },
  );
  const second = await createAcademicYear(
    context(),
    { name: "2027-28", startDate: "2027-06-01", endDate: "2028-05-31" },
    { repository },
  );
  assert.equal(first.status, "ACTIVE");
  assert.equal(second.status, "DRAFT");
});
test("activating a draft closes the previous current year", async () => {
  const repository = new InMemoryAcademicYearRepository();
  const first = await createAcademicYear(
    context(),
    { name: "2026-27", startDate: "2026-06-01", endDate: "2027-05-31" },
    { repository },
  );
  const second = await createAcademicYear(
    context(),
    { name: "2027-28", startDate: "2027-06-01", endDate: "2028-05-31" },
    { repository },
  );
  await activateAcademicYear(context(), second.id, { repository });
  assert.equal((await repository.getById("tenant-1", first.id))?.status, "CLOSED");
  assert.equal((await repository.getById("tenant-1", second.id))?.status, "ACTIVE");
});

test("Mongo activation closes the current year before activating an earlier year", async () => {
  const tenantId = "tenant-1";
  type TestDocument = {
    _id: string;
    normalizedCode: string;
    id: string;
    tenantId: string;
    code: string;
    name: string;
    startDate: string;
    endDate: string;
    status: string;
    createdAt: Date;
    updatedAt: Date;
    activatedAt?: Date;
    closedAt?: Date;
  };
  const records = new Map<string, TestDocument>([
    [
      "year-2026",
      {
        _id: "year-2026",
        normalizedCode: "2026-27",
        id: "year-2026",
        tenantId,
        code: "2026-27",
        name: "2026-27",
        startDate: "2026-06-01",
        endDate: "2027-05-31",
        status: "DRAFT",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ],
    [
      "year-2027",
      {
        _id: "year-2027",
        normalizedCode: "2027-28",
        id: "year-2027",
        tenantId,
        code: "2027-28",
        name: "2027-28",
        startDate: "2027-06-01",
        endDate: "2028-05-31",
        status: "ACTIVE",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ],
    [
      "year-2028",
      {
        _id: "year-2028",
        normalizedCode: "2028-29",
        id: "year-2028",
        tenantId,
        code: "2028-29",
        name: "2028-29",
        startDate: "2028-06-01",
        endDate: "2029-05-31",
        status: "DRAFT",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ],
  ]);
  let injectConcurrentActivation = false;
  const collection = {
    findMany: async (filter: Record<string, unknown>) =>
      [...records.values()].filter((record) =>
        Object.entries(filter).every(
          ([key, value]) => record[key as keyof typeof record] === value,
        ),
      ),
    findOne: async (filter: Record<string, unknown>) =>
      [...records.values()].find((record) =>
        Object.entries(filter).every(
          ([key, value]) => record[key as keyof typeof record] === value,
        ),
      ) ?? null,
    replaceOne: async (filter: Record<string, unknown>, replacement: TestDocument) => {
      if (
        injectConcurrentActivation &&
        replacement._id === "year-2026" &&
        replacement.status === "ACTIVE"
      ) {
        injectConcurrentActivation = false;
        const concurrentYear = records.get("year-2028")!;
        records.set("year-2028", { ...concurrentYear, status: "ACTIVE" });
      }
      const conflict = [...records.values()].some(
        (record) =>
          record.tenantId === filter.tenantId &&
          record._id !== replacement._id &&
          record.status === "ACTIVE" &&
          replacement.status === "ACTIVE",
      );
      if (conflict) throw new Error("duplicate key: one active year per tenant");
      records.set(replacement._id, replacement);
    },
  };
  const repository = new MongoAcademicYearRepository(collection as any);

  await repository.activate(tenantId, "year-2026");

  assert.equal(records.get("year-2026")?.status, "ACTIVE");
  assert.equal(records.get("year-2027")?.status, "CLOSED");

  // A different activation can win between closing the current year and
  // writing this target. The failed request must not restore a second ACTIVE.
  records.set("year-2026", { ...records.get("year-2026")!, status: "DRAFT" });
  records.set("year-2027", { ...records.get("year-2027")!, status: "ACTIVE" });
  injectConcurrentActivation = true;
  await assert.rejects(() => repository.activate(tenantId, "year-2026"), /duplicate key/);
  assert.equal(records.get("year-2026")?.status, "DRAFT");
  assert.equal(records.get("year-2027")?.status, "CLOSED");
  assert.equal(records.get("year-2028")?.status, "ACTIVE");
});
test("closing and reopening require a recorded reason", async () => {
  const repository = new InMemoryAcademicYearRepository();
  const year = await createAcademicYear(
    context(),
    { name: "2026-27", startDate: "2026-06-01", endDate: "2027-05-31" },
    { repository },
  );
  await assert.rejects(
    () => closeAcademicYear(context(), year.id, "no", { repository }),
    /at least 5/,
  );
  const closed = await closeAcademicYear(context(), year.id, "Year-end review complete", {
    repository,
  });
  assert.equal(closed?.status, "CLOSED");
  const reopened = await reopenAcademicYear(context(), year.id, "Correction required", {
    repository,
  });
  assert.equal(reopened?.status, "DRAFT");
});
