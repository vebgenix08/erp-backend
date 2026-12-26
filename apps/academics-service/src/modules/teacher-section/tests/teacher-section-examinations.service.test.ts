import test from "node:test";
import assert from "node:assert/strict";
import type { RequestContext } from "@school-erp/api";
import { ForbiddenError, NotFoundError } from "@school-erp/errors";
import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";
import type { TeacherWorkloadWorkspace } from "../../teacher-workload/teacher-workload.model";
import { getTeacherSectionExaminationWorkspace } from "../teacher-section-examinations.service";

const tenantId = "tenant-class-exam";
const campusId = "campus-main";
const sectionId = "section-8a";
const academicYearId = "year-2026";
const eventId = "event-term-1";
const candidateId = "candidate-aarav";

const teacherWorkspace: TeacherWorkloadWorkspace = {
  teacher: {
    id: "teacher-class-8a",
    employeeCode: "EMP-08",
    fullName: "Ananya Rao",
    staffType: "TEACHER",
    primaryCampusId: campusId,
    campusIds: [campusId],
  },
  academicYear: { id: academicYearId, name: "2026-2027" },
  viewMode: "PUBLISHED",
  weekStartDate: "2026-06-01",
  selectedVersions: [],
  policy: {
    scopeType: "DEFAULT",
    inheritedFrom: "DEFAULT",
    isOverride: false,
    maximumWeeklyPeriods: 30,
    maximumDailyPeriods: 8,
    maximumConsecutivePeriods: 3,
  },
  summary: {
    requiredPeriods: 0,
    scheduledPeriods: 0,
    unscheduledPeriods: 0,
    permanentPeriods: 0,
    actualWeeklyPeriods: 0,
    teachingSessions: 0,
    substitutionPeriods: 0,
    cancelledPeriods: 0,
    maximumWeeklyPeriods: 30,
    remainingCapacity: 30,
    overloadPeriods: 0,
    maximumConsecutivePeriods: 0,
    weightedUnits: 0,
  },
  campusBreakdown: [],
  componentBreakdown: [],
  dailyBreakdown: [],
  assignments: [],
  timetableEntries: [],
  availabilityExceptions: [],
  issues: [],
  responsibilities: [
    {
      id: "responsibility-class-teacher",
      responsibilityType: "CLASS_TEACHER",
      campusId,
      campusName: "Greenfield Campus",
      classId: "class-8",
      className: "Class 8",
      sectionId,
      sectionName: "Section A",
      effectiveFrom: "2026-06-01",
    },
  ],
};

function context(permissions = ["academics.sections.read"]): RequestContext {
  return {
    requestId: "class-exam-overview",
    path: "graphql:teacherSectionExaminationWorkspace",
    method: "POST",
    headers: {},
    query: {},
    body: {},
    params: {},
    tenantContext: { tenantId, source: "jwt-claims", resolvedAt: new Date() },
    authContext: {
      source: "jwt-claims",
      authenticatedAt: new Date(),
      user: {
        id: "ananya-user",
        role: "CLASS_TEACHER",
        source: "jwt-claims",
        permissions,
      },
    },
  } as RequestContext;
}

async function fixture(sheetStatus = "DRAFT") {
  const planning = new InMemoryPlanningStore();
  const insert = (
    collection: Parameters<typeof planning.insert>[0],
    id: string,
    fields: Record<string, unknown>,
  ) => planning.insert(collection, tenantId, { _id: id, id, tenantId, ...fields });
  await insert("subject_offerings", "offering-math", { subjectName: "Mathematics" });
  await insert("examination_events", eventId, {
    campusId,
    academicYearId,
    classIds: ["class-8"],
    name: "Term 1 Examination",
    status: "EVALUATION_PENDING",
    startDate: "2026-10-10",
    endDate: "2026-10-20",
    papers: [
      {
        id: "paper-math",
        subjectOfferingId: "offering-math",

        examDate: "2026-10-10",
        maximumMarks: 100,
      },
    ],
  });
  await insert("examination_candidates", candidateId, {
    eventId,
    sectionId,
    classId: "class-8",
    status: "ACTIVE",
    studentId: "student-aarav",
    studentName: "Aarav Sharma",
    admissionNumber: "ADM/2026/0010",
    registrationNumber: "REG/2026/0010",
    rollNumber: "8A-01",
  });
  await insert("examination_mark_sheets", "sheet-paper-math", {
    eventId,
    paperId: "paper-math",
    status: sheetStatus,
    version: 2,
  });
  await insert("examination_marks", "mark-aarav-math", {
    eventId,
    paperId: "paper-math",
    candidateId,
    status: "RECORDED",
    score: 87,
  });
  await insert("examination_attendance", "attendance-aarav-math", {
    eventId,
    paperId: "paper-math",
    candidateId,
    status: "PRESENT",
  });
  return planning;
}

test("class teacher sees all section paper statuses but not draft scores", async () => {
  const planning = await fixture();
  const workspace = await getTeacherSectionExaminationWorkspace(
    { academicYearId, sectionId, eventId },
    context(),
    { planning, workspaceReader: async () => teacherWorkspace },
  );
  assert.equal(workspace.papers[0]?.subjectName, "Mathematics");
  assert.equal(workspace.candidates.total, 1);
  assert.equal(workspace.candidates.items[0]?.papers[0]?.attendanceStatus, "PRESENT");
  assert.equal(workspace.candidates.items[0]?.papers[0]?.evaluationStatus, "RECORDED");
  assert.equal(workspace.candidates.items[0]?.papers[0]?.score, undefined);
});

test("class teacher sees scores after the marks sheet is approved", async () => {
  const planning = await fixture("APPROVED");
  const workspace = await getTeacherSectionExaminationWorkspace(
    { academicYearId, sectionId, eventId },
    context(),
    { planning, workspaceReader: async () => teacherWorkspace },
  );
  assert.equal(workspace.candidates.items[0]?.papers[0]?.score, 87);
});

test("a correction newer than the published snapshot does not leak into the class view", async () => {
  const planning = await fixture("APPROVED");
  const sheet = await planning.get("examination_mark_sheets", tenantId, "sheet-paper-math");
  assert.ok(sheet);
  await planning.replace("examination_mark_sheets", tenantId, "sheet-paper-math", 2, {
    ...sheet,
    _id: "sheet-paper-math",
    id: "sheet-paper-math",
    tenantId,
    version: 3,
  });
  const insert = (
    collection: Parameters<typeof planning.insert>[0],
    id: string,
    fields: Record<string, unknown>,
  ) => planning.insert(collection, tenantId, { _id: id, id, tenantId, eventId, ...fields });
  await insert("examination_result_runs", "run-published-v1", {
    campusId,
    academicYearId,
    resultVersion: 1,
    status: "PUBLISHED",
    sourceMarkVersions: [{ paperId: "paper-math", sheetVersion: 2, markCount: 1 }],
  });
  await insert("examination_results", "result-aarav-v1", {
    runId: "run-published-v1",
    candidateId,
    studentId: "student-aarav",
    percentage: 87,
    grade: "A",
    status: "PASS",
  });
  const workspace = await getTeacherSectionExaminationWorkspace(
    { academicYearId, sectionId, eventId },
    context(),
    { planning, workspaceReader: async () => teacherWorkspace },
  );
  assert.equal(workspace.candidates.items[0]?.papers[0]?.score, undefined);
  assert.equal(workspace.candidates.items[0]?.publishedResult?.percentage, 87);
});

test("class teacher cannot query another section or use a missing read permission", async () => {
  const planning = await fixture();
  await assert.rejects(
    getTeacherSectionExaminationWorkspace(
      { academicYearId, sectionId: "section-8b", eventId },
      context(),
      { planning, workspaceReader: async () => teacherWorkspace },
    ),
    NotFoundError,
  );
  await assert.rejects(
    getTeacherSectionExaminationWorkspace({ academicYearId, sectionId, eventId }, context([]), {
      planning,
      workspaceReader: async () => teacherWorkspace,
    }),
    ForbiddenError,
  );
});
