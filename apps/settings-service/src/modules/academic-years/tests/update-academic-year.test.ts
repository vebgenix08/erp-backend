import test from "node:test";
import assert from "node:assert/strict";
import { createMockRequestContext } from "@school-erp/test-utils";
import { InMemoryAcademicYearRepository } from "../academic-years.repository";
import { createAcademicYearUseCase, updateAcademicYearUseCase } from "../use-cases";
import { createAcademicYearFixture } from "./fixtures";

test("update academic year changes fields", async () => {
  const repository = new InMemoryAcademicYearRepository();
  const context = createMockRequestContext({
    tenantContext: { tenantId: "tenant-1" } as any,
    authContext: {
      user: {
        id: "user-1",
        permissions: ["settings.academicyears.create", "settings.academicyears.update"],
      },
      source: "request",
      authenticatedAt: new Date(),
    } as any,
  });
  const created = await createAcademicYearUseCase(context as any, createAcademicYearFixture(), {
    repository,
  });
  const updated = await updateAcademicYearUseCase(
    context as any,
    created.id,
    { name: "Updated Year" },
    { repository },
  );
  assert.equal(updated?.name, "Updated Year");
});

test("updating a draft period regenerates its code from the date range", async () => {
  const repository = new InMemoryAcademicYearRepository();
  const context = createMockRequestContext({
    tenantContext: { tenantId: "tenant-1" } as any,
    authContext: {
      user: {
        id: "user-1",
        permissions: ["settings.academicyears.create", "settings.academicyears.update"],
      },
      source: "request",
      authenticatedAt: new Date(),
    } as any,
  });
  await createAcademicYearUseCase(
    context as any,
    {
      name: "Academic Year 2025-26",
      startDate: "2025-06-01",
      endDate: "2026-05-31",
    },
    { repository },
  );
  const draft = await createAcademicYearUseCase(
    context as any,
    {
      name: "Academic Year 2026-27",
      startDate: "2026-06-01",
      endDate: "2027-05-31",
    },
    { repository },
  );

  const updated = await updateAcademicYearUseCase(
    context as any,
    draft.id,
    {
      startDate: "2027-06-01",
      endDate: "2028-05-31",
    },
    { repository },
  );

  assert.equal(updated?.code, "2027-28");
  assert.equal(updated?.startDate, "2027-06-01");
  assert.equal(updated?.endDate, "2028-05-31");
});

test("partial date updates validate against the other stored boundary", async () => {
  const repository = new InMemoryAcademicYearRepository();
  const context = createMockRequestContext({
    tenantContext: { tenantId: "tenant-1" } as any,
    authContext: {
      user: {
        id: "user-1",
        permissions: ["settings.academicyears.create", "settings.academicyears.update"],
      },
      source: "request",
      authenticatedAt: new Date(),
    } as any,
  });
  const year = await createAcademicYearUseCase(context as any, createAcademicYearFixture(), {
    repository,
  });

  await assert.rejects(
    () =>
      updateAcademicYearUseCase(
        context as any,
        year.id,
        { startDate: "2026-06-01" },
        { repository },
      ),
    /end date must be after start date/,
  );
});

test("active academic year dates stay fixed and duplicate period codes are rejected", async () => {
  const repository = new InMemoryAcademicYearRepository();
  const context = createMockRequestContext({
    tenantContext: { tenantId: "tenant-1" } as any,
    authContext: {
      user: {
        id: "user-1",
        permissions: ["settings.academicyears.create", "settings.academicyears.update"],
      },
      source: "request",
      authenticatedAt: new Date(),
    } as any,
  });
  const active = await createAcademicYearUseCase(context as any, createAcademicYearFixture(), {
    repository,
  });
  const draft = await createAcademicYearUseCase(
    context as any,
    {
      name: "Academic Year 2026-27",
      startDate: "2026-06-01",
      endDate: "2027-05-31",
    },
    { repository },
  );

  await assert.rejects(
    () =>
      updateAcademicYearUseCase(
        context as any,
        active.id,
        { startDate: "2025-07-01" },
        { repository },
      ),
    /active academic year dates cannot be changed/,
  );
  await assert.rejects(
    () =>
      updateAcademicYearUseCase(
        context as any,
        draft.id,
        {
          startDate: "2025-06-01",
          endDate: "2026-05-31",
        },
        { repository },
      ),
    /academic year code must be unique/,
  );
});
