import test from "node:test";
import assert from "node:assert/strict";
import type { RequestContext } from "@school-erp/api";
import { ConflictError, ForbiddenError, ValidationError } from "@school-erp/errors";
import type { PlanningReferenceReader } from "../../planning-store/planning-reference.repository";
import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";
import {
  listExaminationSchemePage,
  saveExaminationScheme,
  transitionExaminationScheme,
} from "../examination-schemes.service";

const tenantId = "tenant-scheme";
const campusId = "campus-one";
const yearId = "year-one";
const programId = "program-degree";
const now = () => new Date("2026-11-23T10:00:00.000Z");

function context(role = "TENANT_ADMIN", permissions: string[] = [], campusIds = [campusId]) {
  return {
    requestId: `scheme-${role}`,
    path: "graphql:examinationSchemes",
    method: "POST",
    headers: {},
    query: {},
    body: {},
    params: {},
    tenantContext: { tenantId, source: "jwt-claims", resolvedAt: now() },
    authContext: {
      source: "jwt-claims",
      authenticatedAt: now(),
      user: {
        id: `user-${role}`,
        role,
        source: "jwt-claims",
        permissions: permissions as never,
        scopes:
          role === "TENANT_ADMIN"
            ? []
            : [
                {
                  assignmentId: "assignment",
                  roleId: "role",
                  roleCode: role,
                  scope: { scopeType: "CAMPUS", campusIds },
                },
              ],
      },
    },
  } as RequestContext;
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    campusId,
    academicYearId: yearId,
    programId,
    name: "Degree Semester Scheme",
    scoringModel: "MARKS",
    passRule: "EACH_COMPONENT",
    overallPassPercentage: 40,
    decimalPlaces: 2,
    roundingMode: "HALF_UP",
    components: [
      {
        id: "theory",
        code: "TH",
        name: "Theory",
        maximumMarks: 80,
        passingMarks: 32,
        weightagePercentage: 80,
        mandatory: true,
      },
      {
        id: "practical",
        code: "PR",
        name: "Practical",
        maximumMarks: 20,
        passingMarks: 8,
        weightagePercentage: 20,
        mandatory: true,
      },
    ],
    gradeBands: [
      {
        id: "pass",
        code: "P",
        label: "Pass",
        minimumPercentage: 40,
        maximumPercentage: 100,
        gradePoint: 5,
      },
      {
        id: "fail",
        code: "F",
        label: "Fail",
        minimumPercentage: 0,
        maximumPercentage: 39.99,
        gradePoint: 0,
      },
    ],
    approvalRoles: ["PRINCIPAL", "TENANT_ADMIN"],
    moderationRequired: true,
    ...overrides,
  };
}

async function fixture() {
  const store = new InMemoryPlanningStore();
  await store.insert("academics_programs", tenantId, {
    _id: programId,
    id: programId,
    tenantId,
    campusId,
    academicUnitId: "unit-degree",
    status: "ACTIVE",
  });
  const references = {
    listCampuses: async () => [{ _id: campusId, id: campusId, tenantId, name: "Main Campus" }],
    listAcademicYears: async () => [{ _id: yearId, id: yearId, tenantId, name: "2026-27" }],
  } as unknown as PlanningReferenceReader;
  return { store, references, now };
}

test("creates, activates and pages a configurable programme exam scheme", async () => {
  const dependencies = await fixture();
  const saved = await saveExaminationScheme(input(), context(), dependencies);
  assert.equal(saved.status, "DRAFT");
  assert.equal(
    saved.components.reduce((sum, row) => sum + row.weightagePercentage, 0),
    100,
  );
  assert.equal(saved.history[0]?.action, "CREATED");

  const active = await transitionExaminationScheme(
    { id: saved.id, action: "ACTIVATE", expectedVersion: saved.version },
    context(),
    dependencies,
  );
  assert.equal(active.status, "ACTIVE");
  const page = await listExaminationSchemePage(
    { campusId, academicYearId: yearId, programId, status: "ACTIVE", page: 1, pageSize: 10 },
    context(),
    dependencies,
  );
  assert.equal(page.total, 1);
  assert.equal(page.items[0]?.id, saved.id);
});

test("rejects weightage errors, overlapping grade bands and mismatched programmes", async () => {
  const dependencies = await fixture();
  await assert.rejects(
    saveExaminationScheme(
      input({
        components: [
          { code: "A", name: "A", maximumMarks: 100, passingMarks: 35, weightagePercentage: 80 },
        ],
      }),
      context(),
      dependencies,
    ),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) => field.message.includes("total exactly 100%")),
  );
  await assert.rejects(
    saveExaminationScheme(
      input({
        gradeBands: [
          { code: "A", label: "A", minimumPercentage: 0, maximumPercentage: 60 },
          { code: "B", label: "B", minimumPercentage: 50, maximumPercentage: 100 },
        ],
      }),
      context(),
      dependencies,
    ),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) => field.message.includes("cannot overlap")),
  );
  await assert.rejects(
    saveExaminationScheme(input({ academicUnitId: "unit-other" }), context(), dependencies),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) => field.message.includes("does not match")),
  );
});

test("keeps active schemes immutable and requires reasons for deactivation", async () => {
  const dependencies = await fixture();
  const saved = await saveExaminationScheme(input(), context(), dependencies);
  const active = await transitionExaminationScheme(
    { id: saved.id, action: "ACTIVATE", expectedVersion: saved.version },
    context(),
    dependencies,
  );
  await assert.rejects(
    saveExaminationScheme(
      input({ id: active.id, expectedVersion: active.version }),
      context(),
      dependencies,
    ),
    (error: unknown) => error instanceof ConflictError,
  );
  await assert.rejects(
    transitionExaminationScheme(
      { id: active.id, action: "DEACTIVATE", expectedVersion: active.version },
      context(),
      dependencies,
    ),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) => field.field === "reason"),
  );
  const inactive = await transitionExaminationScheme(
    {
      id: active.id,
      action: "DEACTIVATE",
      expectedVersion: active.version,
      reason: "Scheme retired for the next year",
    },
    context(),
    dependencies,
  );
  assert.equal(inactive.status, "INACTIVE");
  assert.equal(inactive.history.at(-1)?.reason, "Scheme retired for the next year");
});

test("scheme operations require examination permission and campus scope", async () => {
  const dependencies = await fixture();
  await assert.rejects(
    listExaminationSchemePage({ campusId }, context("TEACHER", []), dependencies),
    (error: unknown) => error instanceof ForbiddenError,
  );
  await assert.rejects(
    saveExaminationScheme(
      input(),
      context("EXAM_COORDINATOR", ["academics.examination.manage"], ["campus-other"]),
      dependencies,
    ),
    (error: unknown) => error instanceof ForbiddenError,
  );
});
