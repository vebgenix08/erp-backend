import test from "node:test";
import assert from "node:assert/strict";
import type { RequestContext } from "@school-erp/api";
import { ConflictError, ForbiddenError, ValidationError } from "@school-erp/errors";
import type { PlanningReferenceReader } from "../../planning-store/planning-reference.repository";
import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";
import { PlanningExaminationRepository } from "../examinations.repository";
import type { ExaminationEventRecord } from "../examinations.model";
import {
  getExaminationAttendanceWorkspace,
  saveExaminationAttendance,
} from "../examination-attendance.service";
import { transitionExaminationEvent } from "../examinations.service";

const tenantId = "tenant-conduct";
const campusId = "campus-conduct";
const eventId = "event-conduct";
const paperId = "paper-conduct";
const fixedNow = () => new Date("2026-11-24T09:00:00.000Z");

function context(role = "TENANT_ADMIN", permissions: string[] = []): RequestContext {
  return {
    requestId: `request-${role}`,
    path: "graphql:examinationAttendanceWorkspace",
    method: "POST",
    headers: {},
    query: {},
    body: {},
    params: {},
    tenantContext: { tenantId, source: "jwt-claims", resolvedAt: fixedNow() },
    authContext: {
      source: "jwt-claims",
      authenticatedAt: fixedNow(),
      user: {
        id: role === "TEACHER" ? "principal-invigilator" : `principal-${role}`,
        role,
        source: "jwt-claims",
        permissions: permissions as never,
        scopes:
          role === "TENANT_ADMIN"
            ? []
            : [
                {
                  assignmentId: "campus-assignment",
                  roleId: `role-${role}`,
                  roleCode: role,
                  scope: { scopeType: "CAMPUS", campusIds: [campusId] },
                },
              ],
      },
    },
  } as RequestContext;
}

function event(overrides: Partial<ExaminationEventRecord> = {}): ExaminationEventRecord {
  return {
    id: eventId,
    tenantId,
    campusId,
    academicYearId: "year-2026",
    programIds: ["program-1"],
    classIds: ["class-1"],
    name: "Term 1 Final Examination",
    nameKey: "term 1 final examination",
    eventType: "INSTITUTION",
    mode: "ON_CAMPUS",
    startDate: "2026-11-24",
    endDate: "2026-11-24",
    papers: [
      {
        id: paperId,
        subjectOfferingId: "offering-math",
        subjectName: "Applied Mathematics",
        examDate: "2026-11-24",
        startTime: "09:00",
        durationMinutes: 120,
        maximumMarks: 100,
        passingMarks: 35,
      },
    ],
    status: "IN_PROGRESS",
    version: 1,
    history: [],
    createdBy: "principal-admin",
    createdAt: fixedNow().toISOString(),
    updatedBy: "principal-admin",
    updatedAt: fixedNow().toISOString(),
    ...overrides,
  };
}

function candidate(studentId: string, overrides: Record<string, unknown> = {}) {
  const id = `candidate-${studentId}`;
  return {
    _id: id,
    id,
    tenantId,
    eventId,
    rosterId: `exam_roster_${eventId}`,
    enrollmentId: `enrollment-${studentId}`,
    studentId,
    campusId,
    academicYearId: "year-2026",
    programId: "program-1",
    classId: "class-1",
    sectionId: "section-a",
    studentName: `Student ${studentId}`,
    admissionNumber: `ADM/26-27/${studentId}`,
    registrationNumber: `REG/26-27/${studentId}`,
    rollNumber: studentId,
    status: "ACTIVE",
    version: 1,
    history: [],
    createdAt: fixedNow().toISOString(),
    updatedAt: fixedNow().toISOString(),
    ...overrides,
  };
}

async function fixture(eventOverrides: Partial<ExaminationEventRecord> = {}) {
  const store = new InMemoryPlanningStore();
  const events = new PlanningExaminationRepository(store);
  await events.save(event(eventOverrides));
  await store.insert("subject_offerings", tenantId, {
    _id: "offering-math",
    id: "offering-math",
    tenantId,
    campusId,
    academicYearId: "year-2026",
    targetType: "SECTION",
    sectionId: "section-a",
    status: "ACTIVE",
  });
  await store.insert("examination_rosters", tenantId, {
    _id: `exam_roster_${eventId}`,
    id: `exam_roster_${eventId}`,
    tenantId,
    eventId,
    campusId,
    academicYearId: "year-2026",
    status: "FROZEN",
    version: 1,
    candidateCount: 2,
    frozenBy: "principal-admin",
    frozenAt: fixedNow().toISOString(),
    history: [],
    updatedAt: fixedNow().toISOString(),
  });
  await store.insertMany("examination_candidates", tenantId, [
    candidate("student-1"),
    candidate("student-2"),
  ]);
  await store.insert("examination_logistics", tenantId, {
    _id: `exam_logistics_${eventId}_${paperId}`,
    id: `exam_logistics_${eventId}_${paperId}`,
    tenantId,
    eventId,
    paperId,
    campusId,
    roomIds: ["room-1"],
    invigilatorEmployeeIds: ["employee-invigilator"],
    evaluatorEmployeeIds: [],
    version: 1,
    candidateCount: 2,
    history: [],
    createdBy: "principal-admin",
    createdAt: fixedNow().toISOString(),
    updatedBy: "principal-admin",
    updatedAt: fixedNow().toISOString(),
  });
  const references = {
    getEmployeeByPrincipal: async (_tenantId: string, principalId: string) =>
      principalId === "principal-invigilator" ? ({ id: "employee-invigilator" } as never) : null,
  } as PlanningReferenceReader;
  return { store, events, references, dependencies: { store, events, references, now: fixedNow } };
}

test("attendance workspace pages the frozen candidates and summarizes unmarked rows", async () => {
  const { store, dependencies } = await fixture();
  await store.insert("examination_attendance", tenantId, {
    _id: `exam_attendance_${eventId}_${paperId}_candidate-student-1`,
    id: `exam_attendance_${eventId}_${paperId}_candidate-student-1`,
    tenantId,
    eventId,
    paperId,
    candidateId: "candidate-student-1",
    studentId: "student-1",
    status: "PRESENT",
    version: 1,
    history: [],
    createdBy: "principal-admin",
    createdAt: fixedNow().toISOString(),
    updatedBy: "principal-admin",
    updatedAt: fixedNow().toISOString(),
  });
  const workspace = await getExaminationAttendanceWorkspace(
    { eventId, paperId, page: 1, pageSize: 1 },
    context(),
    dependencies,
  );
  assert.equal(workspace.candidates.items.length, 1);
  assert.equal(workspace.candidates.total, 2);
  assert.equal(workspace.summary.recordedCount, 1);
  assert.equal(workspace.summary.pendingCount, 1);
  assert.equal(workspace.summary.counts.find((item) => item.status === "PRESENT")?.count, 1);
  assert.equal(workspace.canMark, true);
});

test("only an assigned invigilator can mark attendance, and corrections require a reason", async () => {
  const { dependencies } = await fixture();
  const teacher = context("TEACHER", [
    "academics.examination.read",
    "academics.examination.conduct",
  ]);
  const first = await saveExaminationAttendance(
    {
      eventId,
      paperId,
      entries: [
        { candidateId: "candidate-student-1", status: "LATE", lateMinutes: 8, expectedVersion: 0 },
        { candidateId: "candidate-student-2", status: "ABSENT", expectedVersion: 0 },
      ],
    },
    teacher,
    dependencies,
  );
  assert.equal(first.savedCount, 2);
  assert.equal(first.rejectedCount, 0);

  const correctionWithoutReason = await saveExaminationAttendance(
    {
      eventId,
      paperId,
      entries: [{ candidateId: "candidate-student-1", status: "PRESENT", expectedVersion: 1 }],
    },
    teacher,
    dependencies,
  );
  assert.equal(correctionWithoutReason.savedCount, 0);
  assert.match(correctionWithoutReason.results[0]?.message ?? "", /reason/);
  const corrected = await saveExaminationAttendance(
    {
      eventId,
      paperId,
      entries: [
        {
          candidateId: "candidate-student-1",
          status: "PRESENT",
          expectedVersion: 1,
          correctionReason: "The late entry was recorded against the wrong student.",
        },
      ],
    },
    teacher,
    dependencies,
  );
  assert.equal(corrected.results[0]?.attendance?.version, 2);
  assert.equal(corrected.results[0]?.attendance?.history.at(-1)?.action, "CORRECTED");
  assert.equal(
    corrected.results[0]?.attendance?.history.at(-1)?.reason,
    "The late entry was recorded against the wrong student.",
  );
});

test("attendance rejects an unassigned staff member and status-specific missing details", async () => {
  const { dependencies } = await fixture();
  const unassigned = context("TEACHER", [
    "academics.examination.read",
    "academics.examination.conduct",
  ]);
  unassigned.authContext!.user!.id = "principal-not-assigned";
  await assert.rejects(
    saveExaminationAttendance(
      {
        eventId,
        paperId,
        entries: [{ candidateId: "candidate-student-1", status: "PRESENT", expectedVersion: 0 }],
      },
      unassigned,
      dependencies,
    ),
    ForbiddenError,
  );
  await assert.rejects(
    saveExaminationAttendance(
      {
        eventId,
        paperId,
        entries: [
          { candidateId: "candidate-student-1", status: "MALPRACTICE", expectedVersion: 0 },
        ],
      },
      context(),
      dependencies,
    ),
    ValidationError,
  );
});

test("stale attendance versions are reported per row without overwriting newer data", async () => {
  const { store, dependencies } = await fixture();
  const initial = await saveExaminationAttendance(
    {
      eventId,
      paperId,
      entries: [{ candidateId: "candidate-student-1", status: "PRESENT", expectedVersion: 0 }],
    },
    context(),
    dependencies,
  );
  assert.equal(initial.savedCount, 1);
  const stale = await saveExaminationAttendance(
    {
      eventId,
      paperId,
      entries: [{ candidateId: "candidate-student-1", status: "ABSENT", expectedVersion: 0 }],
    },
    context(),
    dependencies,
  );
  assert.equal(stale.savedCount, 0);
  assert.match(stale.results[0]?.message ?? "", /attendance changed/);
  const record = await store.get(
    "examination_attendance",
    tenantId,
    `exam_attendance_${eventId}_${paperId}_candidate-student-1`,
  );
  assert.equal(record?.status, "PRESENT");
});

test("exam conduct cannot complete until every active candidate has paper attendance", async () => {
  const { store, events, dependencies } = await fixture();
  await assert.rejects(
    transitionExaminationEvent(
      { id: eventId, action: "COMPLETE_CONDUCT", expectedVersion: 1 },
      context(),
      { ...dependencies, repository: events },
    ),
    ConflictError,
  );
  await saveExaminationAttendance(
    {
      eventId,
      paperId,
      entries: [
        { candidateId: "candidate-student-1", status: "PRESENT", expectedVersion: 0 },
        {
          candidateId: "candidate-student-2",
          status: "EXEMPT",
          note: "Approved accommodation",
          expectedVersion: 0,
        },
      ],
    },
    context(),
    dependencies,
  );
  const updated = await transitionExaminationEvent(
    { id: eventId, action: "COMPLETE_CONDUCT", expectedVersion: 1 },
    context(),
    { ...dependencies, store, repository: events },
  );
  assert.equal(updated.status, "EVALUATION_PENDING");
  assert.equal(updated.version, 2);
});
