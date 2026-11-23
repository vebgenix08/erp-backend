import test from "node:test";
import assert from "node:assert/strict";
import type { RequestContext } from "@school-erp/api";
import { ForbiddenError, NotFoundError } from "@school-erp/errors";
import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";
import { generateExaminationOperationsReport } from "../examination-reports.service";

const tenantId = "tenant-report-test";
const eventId = "event-report-test";
const paperId = "paper-report-test";
const candidateId = "candidate-report-test";
const campusId = "campus-report-test";
function context(
  permissions = ["academics.examination.read"],
  campusIds = [campusId],
): RequestContext {
  return {
    requestId: "report-test",
    path: "graphql:generateExaminationOperationsReport",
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
        id: "exam-admin",
        role: "EXAM_COORDINATOR",
        source: "jwt-claims",
        permissions,
        scopes: [
          {
            assignmentId: "report-scope",
            roleId: "exam-coordinator",
            roleCode: "EXAM_COORDINATOR",
            scope: { scopeType: "CAMPUS", campusIds },
          },
        ],
      },
    },
  } as RequestContext;
}

async function fixture() {
  const store = new InMemoryPlanningStore();
  const insert = (
    collection: Parameters<typeof store.insert>[0],
    id: string,
    fields: Record<string, unknown>,
  ) => store.insert(collection, tenantId, { _id: id, id, tenantId, ...fields });
  await insert("examination_events", eventId, {
    campusId,
    academicYearId: "year-report-test",
    programIds: ["program-report-test"],
    classIds: ["class-report-test"],
    name: "Term examination",
    eventType: "INSTITUTION",
    mode: "ON_CAMPUS",
    startDate: "2026-10-10",
    endDate: "2026-10-10",
    papers: [
      {
        id: paperId,
        subjectOfferingId: "offering-report-test",
        examDate: "2026-10-10",
        startTime: "09:00",
        maximumMarks: 100,
      },
    ],
    status: "EVALUATION_PENDING",
  });
  await insert("examination_candidates", candidateId, {
    eventId,
    status: "ACTIVE",
    sectionId: "section-report-test",
    classId: "class-report-test",
  });
  await insert("subject_offerings", "offering-report-test", {
    campusId,
    academicYearId: "year-report-test",
    curriculumSubjectId: "curriculum-subject-report-test",
    targetType: "SECTION",
    sectionId: "section-report-test",
    status: "ACTIVE",
  });
  await insert("curriculum_subjects", "curriculum-subject-report-test", {
    subjectCatalogueId: "catalogue-report-test",
  });
  await insert("subject_catalogue", "catalogue-report-test", { name: "Physics" });
  await insert("examination_rosters", `exam_roster_${eventId}`, {
    eventId,
    status: "FROZEN",
    version: 2,
    candidateCount: 1,
  });
  await insert("examination_attendance", "attendance-report-test", {
    eventId,
    paperId,
    candidateId,
    status: "PRESENT",
  });
  await insert("examination_marks", "mark-report-test", {
    eventId,
    paperId,
    candidateId,
    status: "RECORDED",
  });
  await insert("examination_mark_sheets", `exam_mark_sheet_${eventId}_${paperId}`, {
    eventId,
    paperId,
    status: "SUBMITTED",
  });
  await insert("rooms", "room-report-test", { campusId, status: "ACTIVE", capacity: 40 });
  await insert("examination_logistics", `exam_logistics_${eventId}_${paperId}`, {
    eventId,
    paperId,
    campusId,
    roomIds: ["room-report-test"],
    invigilatorEmployeeIds: ["invigilator-one"],
    evaluatorEmployeeIds: ["evaluator-one"],
    seatingGeneration: "generation-one",
    rosterVersion: 2,
  });
  await insert("examination_seats", "seat-report-test", {
    eventId,
    paperId,
    generation: "generation-one",
  });
  await insert("examination_result_runs", "run-report-test", {
    eventId,
    resultVersion: 1,
    status: "APPROVAL_PENDING",
  });
  await insert("examination_approvals", "approval-report-test", {
    eventId,
    resultVersion: 1,
    status: "PENDING",
  });
  await insert("examination_correction_cases", "correction-report-test", {
    eventId,
    status: "REQUESTED",
  });
  return store;
}

test("operations report reconciles event attendance, marks, logistics and approval statuses", async () => {
  const store = await fixture();
  const report = await generateExaminationOperationsReport({ eventId }, context(), {
    store,
    now: () => new Date("2026-11-23T10:00:00.000Z"),
  });
  assert.equal(report.event.name, "Term examination");
  assert.equal(report.papers[0]?.subjectName, "Physics");
  assert.equal(report.roster.candidateCount, 1);
  assert.equal(report.summary.attendanceExpected, 1);
  assert.equal(report.summary.attendanceRecorded, 1);
  assert.equal(report.summary.marksRecorded, 1);
  assert.equal(report.summary.currentSeatingPlans, 1);
  assert.equal(report.summary.pendingApprovals, 1);
  assert.deepEqual(report.summary.corrections, [{ status: "REQUESTED", count: 1 }]);
  assert.equal(report.papers[0]?.roomCapacity, 40);
  assert.equal(report.papers[0]?.invigilators, 1);
  assert.equal(report.papers[0]?.evaluators, 1);
});

test("operations report hides events outside campus scope and requires examination read permission", async () => {
  const store = await fixture();
  await assert.rejects(
    generateExaminationOperationsReport(
      { eventId },
      context(["academics.examination.read"], ["other-campus"]),
      { store },
    ),
    NotFoundError,
  );
  await assert.rejects(
    generateExaminationOperationsReport({ eventId }, context([]), { store }),
    ForbiddenError,
  );
});
