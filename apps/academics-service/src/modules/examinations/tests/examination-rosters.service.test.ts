import test from "node:test";
import assert from "node:assert/strict";
import type { RequestContext } from "@school-erp/api";
import { ConflictError, ValidationError } from "@school-erp/errors";
import type { PlanningReferenceReader } from "../../planning-store/planning-reference.repository";
import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";
import type { StudentRepository } from "../../students/students.repository";
import type { StudentWithEnrollment } from "../../students/students.model";
import { PlanningExaminationRepository } from "../examinations.repository";
import { saveExaminationEvent, transitionExaminationEvent } from "../examinations.service";
import {
  amendExaminationRoster,
  freezeExaminationRoster,
  getExaminationRosterWorkspace,
} from "../examination-rosters.service";

const tenantId = "tenant-exam-roster";
const campusId = "campus-exam-roster";
const yearId = "year-exam-roster";
const programId = "program-exam-roster";
const classId = "class-exam-roster";
const now = () => new Date("2026-11-23T10:00:00.000Z");

function context(role = "TENANT_ADMIN", permissions: string[] = []) {
  return {
    requestId: "roster-test",
    path: "graphql:examinationRosterWorkspace",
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
                  assignmentId: "a",
                  roleId: "r",
                  roleCode: role,
                  scope: { scopeType: "CAMPUS", campusIds: [campusId] },
                },
              ],
      },
    },
  } as RequestContext;
}

function student(id: string, classOverride = classId): StudentWithEnrollment {
  const date = now();
  return {
    student: {
      id,
      tenantId,
      admissionApplicationId: `application-${id}`,
      admissionNumber: `ADM/26-27/${id}`,
      registrationNumber: `REG/26-27/${id}`,
      name: `Candidate ${id}`,
      phone: "",
      guardian: {},
      status: "ACTIVE",
      createdBy: "admin",
      createdAt: date,
      updatedAt: date,
    },
    enrollment: {
      id: `enrollment-${id}`,
      tenantId,
      studentId: id,
      campusId,
      academicYearId: yearId,
      programId,
      classId: classOverride,
      sectionId: "section-a",
      rollNumber: id,
      status: "ACTIVE",
      enrolledAt: date,
      createdBy: "admin",
      createdAt: date,
      updatedAt: date,
    },
  };
}

async function fixture() {
  const store = new InMemoryPlanningStore();
  await store.insert("academics_programs", tenantId, {
    _id: programId,
    id: programId,
    tenantId,
    campusId,
    status: "ACTIVE",
  });
  await store.insert("academics_classes", tenantId, {
    _id: classId,
    id: classId,
    tenantId,
    campusId,
    academicYearId: yearId,
    programId,
    status: "ACTIVE",
    version: 1,
  });
  await store.insert("subject_offerings", tenantId, {
    _id: "offering-a",
    id: "offering-a",
    targetType: "SECTION",
    tenantId,
    campusId,
    academicYearId: yearId,
    programId,
    classId,
    sectionId: "section-a",
    status: "ACTIVE",
  });
  await store.insert("examination_schemes", tenantId, {
    _id: "scheme-a",
    id: "scheme-a",
    tenantId,
    campusId,
    academicYearId: yearId,
    programId,
    status: "ACTIVE",
    version: 1,
    components: [
      { id: "component-final", code: "FINAL", name: "Final examination", maximumMarks: 100 },
    ],
  });
  const references = {
    listCampuses: async () => [{ _id: campusId, id: campusId, tenantId, name: "Main Campus" }],
    listAcademicYears: async () => [{ _id: yearId, id: yearId, tenantId, name: "2026-27" }],
  } as unknown as PlanningReferenceReader;
  const rows = [student("student-a"), student("student-b"), student("student-c")];
  const students = {
    listPage: async (_tenant: string, filter: { page: number; pageSize: number }) => ({
      items: rows.slice((filter.page - 1) * filter.pageSize, filter.page * filter.pageSize),
      overall: { total: rows.length, active: rows.length, inactive: 0, missingSection: 0 },
      page: filter.page,
      pageSize: filter.pageSize,
      total: rows.length,
      totalPages: Math.ceil(rows.length / filter.pageSize),
      sortBy: "name" as const,
      sortDirection: "ASC" as const,
    }),
    getById: async (_tenant: string, id: string) =>
      rows.find((row) => row.student.id === id) ?? null,
  } as unknown as StudentRepository;
  const repository = new PlanningExaminationRepository(store);
  const dependencies = { store, references, repository, students, now };
  const event = await saveExaminationEvent(
    {
      campusId,
      academicYearId: yearId,
      examinationSchemeId: "scheme-a",
      programIds: [programId],
      classIds: [classId],
      name: "Semester One Examination",
      eventType: "INSTITUTION",
      mode: "ON_CAMPUS",
      startDate: "2026-12-01",
      endDate: "2026-12-01",
      papers: [
        {
          id: "paper-a",
          subjectOfferingId: "offering-a",
          examDate: "2026-12-01",
          startTime: "09:00",
          durationMinutes: 120,
          maximumMarks: 100,
          passingMarks: 35,
        },
      ],
    },
    context(),
    dependencies,
  );
  const planned = await transitionExaminationEvent(
    { id: event.id, action: "PLAN", expectedVersion: event.version },
    context(),
    dependencies,
  );
  const validated = await transitionExaminationEvent(
    { id: event.id, action: "VALIDATE", expectedVersion: planned.version },
    context(),
    dependencies,
  );
  return { ...dependencies, event: validated, rows };
}

test("freezes a stable active-enrolment snapshot, pages it and safely retries", async () => {
  const dependencies = await fixture();
  const roster = await freezeExaminationRoster(
    { eventId: dependencies.event.id, expectedEventVersion: dependencies.event.version },
    context(),
    dependencies,
  );
  assert.equal(roster.status, "FROZEN");
  assert.equal(roster.candidateCount, 3);
  assert.equal(roster.history.at(-1)?.action, "FROZEN");
  const repeated = await freezeExaminationRoster(
    { eventId: dependencies.event.id, expectedEventVersion: dependencies.event.version },
    context(),
    dependencies,
  );
  assert.equal(repeated.id, roster.id);
  const page = await getExaminationRosterWorkspace(
    { eventId: dependencies.event.id, page: 1, pageSize: 2, status: "ACTIVE" },
    context(),
    dependencies,
  );
  assert.equal(page.candidates.total, 3);
  assert.equal(page.candidates.items.length, 2);
  assert.equal(page.roster?.candidateCount, 3);
});

test("requires validation and at least one eligible active enrolment before freezing", async () => {
  const dependencies = await fixture();
  await assert.rejects(
    freezeExaminationRoster(
      { eventId: "missing", expectedEventVersion: 1 },
      context(),
      dependencies,
    ),
    /not found/,
  );
  const empty = await fixture();
  empty.rows.splice(0);
  const event = empty.event;
  await assert.rejects(
    freezeExaminationRoster(
      { eventId: event.id, expectedEventVersion: event.version },
      context(),
      empty,
    ),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) => field.message.includes("no active students")),
  );
});

test("candidate amendments require an audited reason and prevent duplicate roster entries", async () => {
  const dependencies = await fixture();
  const roster = await freezeExaminationRoster(
    { eventId: dependencies.event.id, expectedEventVersion: dependencies.event.version },
    context(),
    dependencies,
  );
  await assert.rejects(
    amendExaminationRoster(
      {
        eventId: dependencies.event.id,
        action: "ADD",
        studentId: "student-a",
        expectedVersion: roster.version,
        reason: "",
      },
      context(),
      dependencies,
    ),
    (error: unknown) => error instanceof ValidationError,
  );
  await assert.rejects(
    amendExaminationRoster(
      {
        eventId: dependencies.event.id,
        action: "ADD",
        studentId: "student-a",
        expectedVersion: roster.version,
        reason: "Duplicate check",
      },
      context(),
      dependencies,
    ),
    (error: unknown) => error instanceof ConflictError,
  );
  const withdrawn = await amendExaminationRoster(
    {
      eventId: dependencies.event.id,
      action: "WITHDRAW",
      candidateId: `exam_candidate_${dependencies.event.id}_enrollment-student-a`,
      expectedVersion: roster.version,
      reason: "Candidate transfer verified",
    },
    context(),
    dependencies,
  );
  assert.equal(withdrawn.status, "AMENDED");
  assert.equal(withdrawn.candidateCount, 2);
  assert.equal(withdrawn.history.at(-1)?.reason, "Candidate transfer verified");
});

test("event publication is blocked until the roster exists", async () => {
  const dependencies = await fixture();
  await assert.rejects(
    transitionExaminationEvent(
      { id: dependencies.event.id, action: "PUBLISH", expectedVersion: dependencies.event.version },
      context(),
      dependencies,
    ),
    /freeze a non-empty candidate roster/,
  );
});

test("hall tickets use active enrolments without requiring seats, and restrict photo access", async () => {
  const deps = await fixture();
  const eventId = deps.event.id;
  await freezeExaminationRoster(
    { eventId, expectedEventVersion: deps.event.version },
    context(),
    deps,
  );
  let requests = 0;
  const portraits = async (t: string, ids: string[]) => {
    requests++;
    assert.equal(t, tenantId);
    assert.equal(ids.length, 2);
    return [{ studentId: ids[0]!, url: "https://images.example.org/student.jpg" }];
  };
  const input = { eventId, page: 1, pageSize: 2, includeHallTickets: true };
  const result = await getExaminationRosterWorkspace(input, context(), { ...deps, portraits });
  const [first, second] = result.candidates.items as Array<{
    photoUrl?: string;
    paperIds?: string[];
  }>;
  assert.equal(first?.photoUrl, "https://images.example.org/student.jpg");
  assert.equal(second?.photoUrl, undefined);
  assert.deepEqual(first?.paperIds, [deps.event.papers[0]!.id]);
  await getExaminationRosterWorkspace(input, context("HOD", ["academics.examination.read"]), {
    ...deps,
    portraits,
  });
  await getExaminationRosterWorkspace({ eventId }, context(), { ...deps, portraits });
  assert.equal(requests, 1);
});
