import test from "node:test";
import assert from "node:assert/strict";
import type { RequestContext } from "@school-erp/api";
import { ForbiddenError, ConflictError } from "@school-erp/errors";
import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";
import { PlanningExaminationRepository } from "../examinations.repository";
import type { ExaminationEventRecord } from "../examinations.model";
import type { ExaminationResultRecord } from "../examination-results.model";
import type { ExaminationSchemeRecord } from "../examination-schemes.model";
import {
  approveExaminationResults,
  applyExaminationCorrection,
  calculateExaminationResults,
  decideExaminationCorrection,
  getExaminationResultRunHistory,
  getExaminationResultsWorkspace,
  openExaminationCorrection,
  publishExaminationResults,
} from "../examination-results.service";

const tenantId = "tenant-result-test";
const campusId = "campus-result-test";
const eventId = "event-result-test";
const paperId = "paper-result-test";
const secondPaperId = "paper-result-test-second";
const candidateId = "candidate-result-test";
const offeringId = "offering-result-test";
let clock = new Date("2026-11-23T10:00:00.000Z");
const now = () => new Date(clock);
const advance = () => (clock = new Date(clock.getTime() + 1000));

function context(role: string, id: string, permissions: string[]): RequestContext {
  return {
    requestId: `result-${id}`,
    path: "graphql:examinationResults",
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
        id,
        role,
        source: "jwt-claims",
        permissions: permissions as never,
        scopes: [
          {
            assignmentId: `assignment-${id}`,
            roleId: `role-${role}`,
            roleCode: role,
            scope: { scopeType: "CAMPUS", campusIds: [campusId] },
          },
        ],
      },
    },
  } as RequestContext;
}

const event: ExaminationEventRecord = {
  id: eventId,
  tenantId,
  campusId,
  academicYearId: "year-result-test",
  programIds: ["program-result-test"],
  classIds: ["class-result-test"],
  name: "Semester assessment",
  nameKey: "semester assessment",
  eventType: "UNIVERSITY",
  mode: "ON_CAMPUS",
  examinationSchemeId: "scheme-result-test",
  startDate: "2026-11-20",
  endDate: "2026-11-20",
  papers: [
    {
      id: paperId,
      subjectOfferingId: offeringId,
      schemeComponentId: "final",
      examDate: "2026-11-20",
      startTime: "09:00",
      durationMinutes: 120,
      maximumMarks: 100,
      passingMarks: 40,
    },
  ],
  status: "EVALUATION_PENDING",
  version: 7,
  history: [],
  createdBy: "exam-admin",
  createdAt: now().toISOString(),
  updatedBy: "exam-admin",
  updatedAt: now().toISOString(),
};

async function fixture(
  absentTreatment: "ZERO" | "WITHHOLD" = "WITHHOLD",
  resultAggregation: "EQUAL_SUBJECT" | "TOTAL_MARKS" | "CREDIT_WEIGHTED" = "CREDIT_WEIGHTED",
  includeSecondSubject = false,
) {
  clock = new Date("2026-11-23T10:00:00.000Z");
  const store = new InMemoryPlanningStore();
  const repository = new PlanningExaminationRepository(store);
  const fixtureEvent = includeSecondSubject
    ? {
        ...event,
        papers: [
          ...event.papers,
          {
            id: secondPaperId,
            subjectOfferingId: "offering-result-test-second",
            schemeComponentId: "final",
            examDate: "2026-11-21",
            startTime: "09:00",
            durationMinutes: 120,
            maximumMarks: 200,
            passingMarks: 80,
          },
        ],
      }
    : event;
  await repository.save({ ...fixtureEvent, history: [] });
  await store.insert("subject_offerings", tenantId, {
    _id: offeringId,
    id: offeringId,
    tenantId,
    campusId,
    academicYearId: event.academicYearId,
    targetType: "SECTION",
    sectionId: "section-result-test",
    curriculumSubjectId: "curriculum-result-test",
    status: "ACTIVE",
  });
  await store.insert("curriculum_subjects", tenantId, {
    _id: "curriculum-result-test",
    id: "curriculum-result-test",
    tenantId,
    subjectCatalogueId: "subject-result-test",
    localSubjectCode: "MA101",
    credits: 4,
    status: "ACTIVE",
  });
  await store.insert("subject_catalogue", tenantId, {
    _id: "subject-result-test",
    id: "subject-result-test",
    tenantId,
    name: "Applied Mathematics",
  });
  await store.insert("examination_schemes", tenantId, {
    _id: "scheme-result-test",
    id: "scheme-result-test",
    tenantId,
    campusId,
    academicYearId: event.academicYearId,
    name: "Degree assessment scheme",
    nameKey: "degree assessment scheme",
    scoringModel: "CREDITS",
    resultAggregation,
    passRule: "EACH_COMPONENT",
    overallPassPercentage: 40,
    decimalPlaces: 2,
    roundingMode: "HALF_UP",
    components: [
      {
        id: "final",
        code: "FINAL",
        name: "Final examination",
        maximumMarks: 100,
        passingMarks: 40,
        weightagePercentage: 100,
        mandatory: true,
      },
    ],
    gradeBands: [
      {
        id: "f",
        code: "F",
        label: "Fail",
        minimumPercentage: 0,
        maximumPercentage: 40,
        gradePoint: 0,
      },
      {
        id: "c",
        code: "C",
        label: "Credit",
        minimumPercentage: 40,
        maximumPercentage: 80,
        gradePoint: 3,
      },
      {
        id: "a",
        code: "A",
        label: "Distinction",
        minimumPercentage: 80,
        maximumPercentage: 100,
        gradePoint: 4,
      },
    ],
    approvalRoles: ["PRINCIPAL", "TENANT_ADMIN"],
    moderationRequired: true,
    absentTreatment,
    exemptTreatment: "WITHHOLD",
    status: "ACTIVE",
    version: 3,
    history: [],
    createdBy: "admin",
    createdAt: now().toISOString(),
    updatedBy: "admin",
    updatedAt: now().toISOString(),
  });
  await store.insert("examination_rosters", tenantId, {
    _id: `exam_roster_${eventId}`,
    id: `exam_roster_${eventId}`,
    tenantId,
    eventId,
    campusId,
    academicYearId: event.academicYearId,
    status: "FROZEN",
    version: 1,
    candidateCount: 1,
    frozenBy: "admin",
    frozenAt: now().toISOString(),
    history: [],
    updatedAt: now().toISOString(),
  });
  await store.insert("examination_candidates", tenantId, {
    _id: candidateId,
    id: candidateId,
    tenantId,
    eventId,
    rosterId: `exam_roster_${eventId}`,
    enrollmentId: "enrollment-result-test",
    studentId: "student-result-test",
    campusId,
    academicYearId: event.academicYearId,
    programId: "program-result-test",
    classId: "class-result-test",
    sectionId: "section-result-test",
    studentName: "Aarav Rao",
    admissionNumber: "ADM/26-27/000101",
    registrationNumber: "REG/26-27/000101",
    rollNumber: "101",
    status: "ACTIVE",
    version: 1,
    history: [],
    createdAt: now().toISOString(),
    updatedAt: now().toISOString(),
  });
  await store.insert("examination_attendance", tenantId, {
    _id: `exam_attendance_${eventId}_${paperId}_${candidateId}`,
    id: `exam_attendance_${eventId}_${paperId}_${candidateId}`,
    tenantId,
    eventId,
    paperId,
    candidateId,
    studentId: "student-result-test",
    status: "PRESENT",
    version: 1,
    history: [],
    createdAt: now().toISOString(),
    updatedAt: now().toISOString(),
  });
  await store.insert("examination_marks", tenantId, {
    _id: `exam_mark_${eventId}_${paperId}_${candidateId}`,
    id: `exam_mark_${eventId}_${paperId}_${candidateId}`,
    tenantId,
    eventId,
    paperId,
    candidateId,
    studentId: "student-result-test",
    evaluatorEmployeeId: "evaluator-result-test",
    schemeComponentId: "final",
    status: "RECORDED",
    score: 85,
    version: 1,
    history: [],
    createdBy: "evaluator-result-test",
    createdAt: now().toISOString(),
    updatedBy: "evaluator-result-test",
    updatedAt: now().toISOString(),
  });
  await store.insert("examination_mark_sheets", tenantId, {
    _id: `exam_mark_sheet_${eventId}_${paperId}`,
    id: `exam_mark_sheet_${eventId}_${paperId}`,
    tenantId,
    campusId,
    eventId,
    paperId,
    evaluatorEmployeeIds: ["evaluator-result-test"],
    status: "APPROVED",
    version: 4,
    candidateCount: 1,
    recordedCount: 1,
    history: [],
    createdBy: "evaluator-result-test",
    createdAt: now().toISOString(),
    updatedBy: "principal-result-test",
    updatedAt: now().toISOString(),
  });
  if (includeSecondSubject) {
    const secondOfferingId = "offering-result-test-second";
    const secondCurriculumId = "curriculum-result-test-second";
    await store.insert("subject_offerings", tenantId, {
      _id: secondOfferingId,
      id: secondOfferingId,
      tenantId,
      campusId,
      academicYearId: event.academicYearId,
      targetType: "SECTION",
      sectionId: "section-result-test",
      curriculumSubjectId: secondCurriculumId,
      status: "ACTIVE",
    });
    await store.insert("curriculum_subjects", tenantId, {
      _id: secondCurriculumId,
      id: secondCurriculumId,
      tenantId,
      subjectCatalogueId: "subject-result-test-second",
      credits: 2,
      status: "ACTIVE",
    });
    await store.insert("subject_catalogue", tenantId, {
      _id: "subject-result-test-second",
      id: "subject-result-test-second",
      tenantId,
      name: "Applied Physics",
    });
    await store.insert("examination_attendance", tenantId, {
      _id: `exam_attendance_${eventId}_${secondPaperId}_${candidateId}`,
      id: `exam_attendance_${eventId}_${secondPaperId}_${candidateId}`,
      tenantId,
      eventId,
      paperId: secondPaperId,
      candidateId,
      studentId: "student-result-test",
      status: "PRESENT",
      version: 1,
      history: [],
      createdAt: now().toISOString(),
      updatedAt: now().toISOString(),
    });
    await store.insert("examination_marks", tenantId, {
      _id: `exam_mark_${eventId}_${secondPaperId}_${candidateId}`,
      id: `exam_mark_${eventId}_${secondPaperId}_${candidateId}`,
      tenantId,
      eventId,
      paperId: secondPaperId,
      candidateId,
      studentId: "student-result-test",
      evaluatorEmployeeId: "evaluator-result-test",
      schemeComponentId: "final",
      status: "RECORDED",
      score: 100,
      version: 1,
      history: [],
      createdBy: "evaluator-result-test",
      createdAt: now().toISOString(),
      updatedBy: "evaluator-result-test",
      updatedAt: now().toISOString(),
    });
    await store.insert("examination_mark_sheets", tenantId, {
      _id: `exam_mark_sheet_${eventId}_${secondPaperId}`,
      id: `exam_mark_sheet_${eventId}_${secondPaperId}`,
      tenantId,
      campusId,
      eventId,
      paperId: secondPaperId,
      evaluatorEmployeeIds: ["evaluator-result-test"],
      status: "APPROVED",
      version: 3,
      candidateCount: 1,
      recordedCount: 1,
      history: [],
      createdBy: "evaluator-result-test",
      createdAt: now().toISOString(),
      updatedBy: "principal-result-test",
      updatedAt: now().toISOString(),
    });
  }
  return { store };
}

test("result version history is scoped, paginated and sorted newest first", async () => {
  const { store } = await fixture();
  for (const resultVersion of [1, 2, 3]) {
    const id = `exam_result_run_${eventId}_${resultVersion}`;
    await store.insert("examination_result_runs", tenantId, {
      _id: id,
      id,
      tenantId,
      eventId,
      campusId,
      academicYearId: event.academicYearId,
      resultVersion,
      schemeId: "scheme-result-test",
      schemeVersion: 3,
      status: resultVersion === 3 ? "PUBLISHED" : "SUPERSEDED",
      candidateCount: 10,
      passedCount: 8,
      failedCount: 1,
      withheldCount: 1,
      resultHash: `hash-${resultVersion}`,
      sourceMarkVersions: [],
      approvalRoles: ["PRINCIPAL"],
      calculatedBy: "calculator",
      calculatedAt: now().toISOString(),
      ...(resultVersion === 3 ? { publishedAt: now().toISOString() } : {}),
      version: 1,
      createdAt: now().toISOString(),
      updatedAt: now().toISOString(),
    });
  }

  const resultPage = await getExaminationResultRunHistory(
    { eventId, page: 2, pageSize: 1 },
    context("PRINCIPAL", "result-reader", ["academics.marks.approve"]),
    { store },
  );
  assert.equal(resultPage.total, 3);
  assert.equal(resultPage.totalPages, 3);
  assert.equal(resultPage.items[0]?.resultVersion, 2);
  await assert.rejects(
    getExaminationResultRunHistory(
      { eventId, page: 1, pageSize: 10 },
      context("PRINCIPAL", "unprivileged-reader", []),
      { store },
    ),
    ForbiddenError,
  );
});

test("read-only examination access cannot see unpublished result rows or approval workflow", async () => {
  const dependencies = await fixture();
  await calculateExaminationResults(
    { eventId },
    context("ACADEMIC_COORDINATOR", "result-calculator", manage),
    { ...dependencies, now },
  );

  const workspace = await getExaminationResultsWorkspace(
    { eventId, page: 1, pageSize: 25 },
    context("TEACHER", "read-only-result-user", ["academics.examination.read"]),
    dependencies,
  );
  assert.equal(workspace.run, null);
  assert.equal(workspace.results.total, 0);
  assert.deepEqual(workspace.approvals, []);
  assert.deepEqual(workspace.corrections, []);
});

const manage = ["academics.examination.manage"];
const approve = ["academics.marks.approve"];

test("calculates credit results, enforces the approval chain, then publishes a version", async () => {
  const dependencies = await fixture();
  const run = await calculateExaminationResults(
    { eventId },
    context("ACADEMIC_COORDINATOR", "calculator", manage),
    { ...dependencies, now },
  );
  assert.equal(run.status, "APPROVAL_PENDING");
  assert.equal(run.resultVersion, 1);
  assert.equal(run.candidateCount, 1);

  const results = await getExaminationResultsWorkspace(
    { eventId, page: 1, pageSize: 25, search: "Aarav" },
    context("PRINCIPAL", "principal-reader", approve),
    dependencies,
  );
  assert.equal(results.results.total, 1);
  assert.equal(results.results.items[0]?.percentage, 85);
  assert.equal(results.results.items[0]?.gradePointAverage, 4);
  assert.equal(results.results.items[0]?.subjects[0]?.courseCode, "MA101");
  assert.equal(results.results.items[0]?.cumulativeGradePointAverage, undefined);
  assert.equal(results.results.items[0]?.status, "PASS");
  assert.equal(results.canApprove, true);

  await assert.rejects(
    approveExaminationResults(
      { eventId, resultVersion: 1, expectedVersion: run.version, decision: "APPROVE" },
      context("ACADEMIC_COORDINATOR", "calculator", [...manage, ...approve]),
      dependencies,
    ),
    ForbiddenError,
  );
  advance();
  const firstApproval = await approveExaminationResults(
    { eventId, resultVersion: 1, expectedVersion: run.version, decision: "APPROVE" },
    context("PRINCIPAL", "principal-approver", approve),
    { ...dependencies, now },
  );
  assert.equal(firstApproval.status, "APPROVAL_PENDING");
  advance();
  const finalApproval = await approveExaminationResults(
    { eventId, resultVersion: 1, expectedVersion: firstApproval.version, decision: "APPROVE" },
    context("TENANT_ADMIN", "tenant-admin-approver", approve),
    { ...dependencies, now },
  );
  assert.equal(finalApproval.status, "APPROVED");
  advance();
  const published = await publishExaminationResults(
    { eventId, resultVersion: 1, expectedVersion: finalApproval.version },
    context("TENANT_ADMIN", "different-publisher", approve),
    { ...dependencies, now },
  );
  const issued = await getExaminationResultsWorkspace(
    { eventId, page: 1, pageSize: 20 },
    context("PRINCIPAL", "principal-reader", approve),
    dependencies,
  );
  assert.equal(issued.results.items[0]?.cumulativeGradePointAverage, 4);
  assert.equal(published.status, "PUBLISHED");
  const eventDocument = await dependencies.store.get("examination_events", tenantId, eventId);
  assert.equal(eventDocument?.status, "RESULTS_PUBLISHED");
});

test("optional components may be omitted while required components produce actionable errors", async () => {
  const optionalDependencies = await fixture();
  const optionalScheme = (await optionalDependencies.store.get(
    "examination_schemes",
    tenantId,
    "scheme-result-test",
  )) as unknown as ExaminationSchemeRecord | null;
  if (!optionalScheme) throw new Error("expected an examination scheme fixture");
  const replacedOptionalScheme = await optionalDependencies.store.replace(
    "examination_schemes",
    tenantId,
    optionalScheme.id,
    optionalScheme.version,
    {
      ...optionalScheme,
      _id: optionalScheme.id,
      components: [
        ...optionalScheme.components,
        {
          id: "internal-assessment",
          code: "IA",
          name: "Internal assessment",
          maximumMarks: 20,
          passingMarks: 8,
          weightagePercentage: 20,
          mandatory: false,
        },
      ],
      version: optionalScheme.version + 1,
    },
  );
  assert.ok(replacedOptionalScheme);
  const optionalRun = await calculateExaminationResults(
    { eventId },
    context("ACADEMIC_COORDINATOR", "optional-component-calculator", manage),
    optionalDependencies,
  );
  const optionalResult = (
    await optionalDependencies.store.listPage(
      "examination_results",
      tenantId,
      { eventId, runId: optionalRun.id, candidateId },
      { skip: 0, limit: 1 },
    )
  ).items[0] as unknown as ExaminationResultRecord | undefined;
  assert.equal(optionalResult?.percentage, 85);
  assert.deepEqual(
    optionalResult?.subjects[0]?.components.map((component) => component.componentId),
    ["final"],
  );

  const requiredDependencies = await fixture();
  const requiredScheme = (await requiredDependencies.store.get(
    "examination_schemes",
    tenantId,
    "scheme-result-test",
  )) as unknown as ExaminationSchemeRecord | null;
  if (!requiredScheme) throw new Error("expected an examination scheme fixture");
  const replacedRequiredScheme = await requiredDependencies.store.replace(
    "examination_schemes",
    tenantId,
    requiredScheme.id,
    requiredScheme.version,
    {
      ...requiredScheme,
      _id: requiredScheme.id,
      components: [
        ...requiredScheme.components,
        {
          id: "practical",
          code: "PR",
          name: "Practical examination",
          maximumMarks: 50,
          passingMarks: 20,
          weightagePercentage: 0,
          mandatory: true,
        },
      ],
      version: requiredScheme.version + 1,
    },
  );
  assert.ok(replacedRequiredScheme);
  await assert.rejects(
    calculateExaminationResults(
      { eventId },
      context("ACADEMIC_COORDINATOR", "required-component-calculator", manage),
      requiredDependencies,
    ),
    (error: unknown) =>
      error instanceof ConflictError && /Practical examination/.test(error.message),
  );
});

test("applies absent policy explicitly instead of converting missing marks to zero", async () => {
  const dependencies = await fixture("WITHHOLD");
  const attendance = await dependencies.store.get(
    "examination_attendance",
    tenantId,
    `exam_attendance_${eventId}_${paperId}_${candidateId}`,
  );
  const mark = await dependencies.store.get(
    "examination_marks",
    tenantId,
    `exam_mark_${eventId}_${paperId}_${candidateId}`,
  );
  const scheme = await dependencies.store.get(
    "examination_schemes",
    tenantId,
    "scheme-result-test",
  );
  if (!attendance || !mark || !scheme)
    throw new Error("expected attendance, mark and scheme fixtures");
  await dependencies.store.replace("examination_attendance", tenantId, attendance.id, 1, {
    ...attendance,
    _id: attendance.id,
    status: "ABSENT",
  });
  await dependencies.store.replace("examination_marks", tenantId, mark.id, 1, {
    ...mark,
    _id: mark.id,
    status: "ABSENT",
    score: undefined,
  });
  const run = await calculateExaminationResults(
    { eventId },
    context("ADMIN", "calculator-absent", manage),
    { ...dependencies, now },
  );
  const result = (
    await dependencies.store.listPage(
      "examination_results",
      tenantId,
      { eventId, runId: run.id, candidateId },
      { skip: 0, limit: 1 },
    )
  ).items[0];
  assert.equal(result?.status, "WITHHELD");
  assert.equal(result?.percentage, undefined);
  await assert.rejects(
    calculateExaminationResults(
      { eventId },
      context("ADMIN", "another-calculator", manage),
      dependencies,
    ),
    ConflictError,
  );
});

test("uses the configured subject aggregation instead of a single hidden formula", async () => {
  const expected = new Map([
    ["EQUAL_SUBJECT", 67.5],
    ["TOTAL_MARKS", 61.67],
    ["CREDIT_WEIGHTED", 73.33],
  ] as const);
  for (const [aggregation, percentage] of expected) {
    const dependencies = await fixture("WITHHOLD", aggregation, true);
    const run = await calculateExaminationResults(
      { eventId },
      context("ACADEMIC_COORDINATOR", `calculator-${aggregation}`, manage),
      dependencies,
    );
    const result = (
      await dependencies.store.listPage(
        "examination_results",
        tenantId,
        { eventId, runId: run.id, candidateId },
        { skip: 0, limit: 1 },
      )
    ).items[0];
    assert.equal(result?.percentage, percentage, `${aggregation} aggregation`);
  }
});

test("keeps published result history and requires an approved correction case for a new version", async () => {
  const dependencies = await fixture();
  const calculator = context("ACADEMIC_COORDINATOR", "initial-calculator", manage);
  const initial = await calculateExaminationResults({ eventId }, calculator, {
    ...dependencies,
    now,
  });
  advance();
  const first = await approveExaminationResults(
    { eventId, resultVersion: 1, expectedVersion: initial.version, decision: "APPROVE" },
    context("PRINCIPAL", "initial-principal", approve),
    { ...dependencies, now },
  );
  advance();
  const second = await approveExaminationResults(
    { eventId, resultVersion: 1, expectedVersion: first.version, decision: "APPROVE" },
    context("TENANT_ADMIN", "initial-admin-approval", approve),
    { ...dependencies, now },
  );
  advance();
  await publishExaminationResults(
    { eventId, resultVersion: 1, expectedVersion: second.version },
    context("ADMIN", "initial-publisher", approve),
    { ...dependencies, now },
  );
  advance();

  const correction = await openExaminationCorrection(
    { eventId, candidateId, paperId, reason: "Verified marking transcription error" },
    context("ADMIN", "correction-requester", manage),
    { ...dependencies, now },
  );
  await assert.rejects(
    decideExaminationCorrection(
      { caseId: correction.id, expectedVersion: correction.version, decision: "APPROVE" },
      context("ADMIN", "correction-requester", approve),
      dependencies,
    ),
    ForbiddenError,
  );
  advance();
  const approvedCase = await decideExaminationCorrection(
    { caseId: correction.id, expectedVersion: correction.version, decision: "APPROVE" },
    context("PRINCIPAL", "correction-approver", approve),
    { ...dependencies, now },
  );
  advance();
  const applied = await applyExaminationCorrection(
    {
      caseId: correction.id,
      expectedVersion: approvedCase.version,
      markVersion: 1,
      status: "RECORDED",
      score: 95,
      reason: "Corrected from signed script",
    },
    context("ADMIN", "correction-applier", [...manage, "academics.examination.evaluate"]),
    { ...dependencies, now },
  );
  assert.equal(applied.status, "APPLIED");
  assert.equal(applied.markSheetVersionBefore, 4);
  assert.equal(applied.markSheetVersionAfter, 5);
  advance();
  const updated = await calculateExaminationResults(
    { eventId, correctionCaseId: correction.id },
    context("ACADEMIC_COORDINATOR", "correction-calculator", manage),
    { ...dependencies, now },
  );
  assert.equal(updated.resultVersion, 2);
  const oldResult = (
    await dependencies.store.listPage(
      "examination_results",
      tenantId,
      { eventId, runId: initial.id, candidateId },
      { skip: 0, limit: 1 },
    )
  ).items[0];
  const newResult = (
    await dependencies.store.listPage(
      "examination_results",
      tenantId,
      { eventId, runId: updated.id, candidateId },
      { skip: 0, limit: 1 },
    )
  ).items[0];
  assert.equal(oldResult?.percentage, 85);
  assert.equal(newResult?.percentage, 95);
});

test("resumes a correction after marks were saved but the correction audit update failed", async () => {
  const dependencies = await fixture();
  const initial = await calculateExaminationResults(
    { eventId },
    context("ACADEMIC_COORDINATOR", "recovery-calculator", manage),
    { ...dependencies, now },
  );
  advance();
  const first = await approveExaminationResults(
    { eventId, resultVersion: 1, expectedVersion: initial.version, decision: "APPROVE" },
    context("PRINCIPAL", "recovery-principal", approve),
    { ...dependencies, now },
  );
  advance();
  const second = await approveExaminationResults(
    { eventId, resultVersion: 1, expectedVersion: first.version, decision: "APPROVE" },
    context("TENANT_ADMIN", "recovery-admin-approval", approve),
    { ...dependencies, now },
  );
  advance();
  await publishExaminationResults(
    { eventId, resultVersion: 1, expectedVersion: second.version },
    context("ADMIN", "recovery-publisher", approve),
    { ...dependencies, now },
  );
  advance();
  const correction = await openExaminationCorrection(
    { eventId, candidateId, paperId, reason: "Verified arithmetic correction" },
    context("ADMIN", "recovery-requester", manage),
    { ...dependencies, now },
  );
  advance();
  const approved = await decideExaminationCorrection(
    { caseId: correction.id, expectedVersion: correction.version, decision: "APPROVE" },
    context("PRINCIPAL", "recovery-approver", approve),
    { ...dependencies, now },
  );

  const originalReplace = dependencies.store.replace.bind(dependencies.store);
  let rejectFinalization = true;
  dependencies.store.replace = async (collection, tenant, id, expectedVersion, document) => {
    if (
      collection === "examination_correction_cases" &&
      document.status === "APPLIED" &&
      rejectFinalization
    ) {
      rejectFinalization = false;
      return null;
    }
    return originalReplace(collection, tenant, id, expectedVersion, document);
  };
  await assert.rejects(
    applyExaminationCorrection(
      {
        caseId: correction.id,
        expectedVersion: approved.version,
        markVersion: 1,
        status: "RECORDED",
        score: 95,
        reason: "Verified arithmetic correction",
      },
      context("ADMIN", "recovery-applier", [...manage, "academics.examination.evaluate"]),
      { ...dependencies, now },
    ),
    ConflictError,
  );
  const applying = await dependencies.store.get(
    "examination_correction_cases",
    tenantId,
    correction.id,
  );
  assert.equal(applying?.status, "APPLYING");
  assert.equal(applying?.appliedScore, 95);

  const recovered = await applyExaminationCorrection(
    {
      caseId: correction.id,
      expectedVersion: Number(applying?.version),
      markVersion: 1,
      status: "RECORDED",
      score: 95,
      reason: "Verified arithmetic correction",
    },
    context("ADMIN", "recovery-applier", [...manage, "academics.examination.evaluate"]),
    { ...dependencies, now },
  );
  assert.equal(recovered.status, "APPLIED");
  const mark = await dependencies.store.get(
    "examination_marks",
    tenantId,
    `exam_mark_${eventId}_${paperId}_${candidateId}`,
  );
  const sheet = await dependencies.store.get(
    "examination_mark_sheets",
    tenantId,
    `exam_mark_sheet_${eventId}_${paperId}`,
  );
  assert.equal(mark?.version, 2);
  assert.equal(sheet?.version, 5);
  assert.equal(
    (mark?.history as Array<{ correctionCaseId?: string }>).filter(
      (entry) => entry.correctionCaseId === correction.id,
    ).length,
    1,
  );
  assert.equal(
    (sheet?.history as Array<{ correctionCaseId?: string }>).filter(
      (entry) => entry.correctionCaseId === correction.id,
    ).length,
    1,
  );
});

test("statement counts are frozen by offering, enrollment and reporting period", async () => {
  const deps = await fixture();
  const stored = await deps.store.get("examination_events", tenantId, eventId);
  if (!stored) throw new Error("Expected event");
  await deps.store.replace("examination_events", tenantId, eventId, 7, {
    ...stored,
    _id: eventId,
    version: 8,
    attendanceFrom: "2026-08-01",
    attendanceTo: "2026-11-15",
  });
  for (const [i, date] of [
    "2026-08-01",
    "2026-11-15",
    "2026-11-16",
    "2026-09-01",
    "2026-09-03",
    "2026-10-10",
  ].entries()) {
    const id = "session" + i;
    await deps.store.insert("attendance_sessions", tenantId, {
      id,
      _id: id,
      tenantId,
      campusId,
      academicYearId: event.academicYearId,
      subjectOfferingId: i === 4 ? "elsewhere" : offeringId,
      date,
      status: i === 3 ? "DRAFT" : "SUBMITTED",
      version: 1,
      students: [
        {
          studentId: "student-result-test",
          enrollmentId: i === 5 ? "other" : "enrollment-result-test",
          status: i === 1 ? "ABSENT" : "PRESENT",
        },
      ],
    });
  }
  await calculateExaminationResults(
    { eventId },
    context("ACADEMIC_COORDINATOR", "calculator", manage),
    { ...deps, now },
  );
  const result = (
    await getExaminationResultsWorkspace({ eventId }, context("PRINCIPAL", "review", approve), deps)
  ).results.items[0]!;
  assert.equal(result.subjects[0]!.classesHeld, 2);
  assert.equal(result.subjects[0]!.classesAttended, 1);
  assert.equal(result.percentage, 85);
});

test("combines two components of the same subject once and enforces the lab minimum", async () => {
  for (const [internal, written, status] of [
    [18, 68, "PASS"],
    [10, 60, "FAIL"],
    [19, undefined, "WITHHELD"],
  ] as const) {
    const deps = await fixture();
    const store = deps.store;
    const exam = await store.get("examination_events", tenantId, eventId);
    const scheme = await store.get("examination_schemes", tenantId, "scheme-result-test");
    if (!exam || !scheme) throw new Error("fixture");
    const second = internal === 10;
    const max = second ? 30 : 20;
    await store.replace("examination_events", tenantId, eventId, 7, {
      ...exam,
      _id: eventId,
      version: 8,
      papers: [
        { ...event.papers[0], maximumMarks: 100 - max },
        {
          ...event.papers[0],
          id: secondPaperId,
          schemeComponentId: "internal",
          startTime: "13:00",
          maximumMarks: max,
        },
      ],
    });
    await store.replace("examination_schemes", tenantId, scheme.id, Number(scheme.version), {
      ...scheme,
      _id: scheme.id,
      version: Number(scheme.version) + 1,
      components: [
        {
          id: "final",
          code: "FINAL",
          name: "Written",
          maximumMarks: 100 - max,
          passingMarks: 28,
          weightagePercentage: 100 - max,
          mandatory: true,
        },
        {
          id: "internal",
          code: "IA",
          name: "Internal",
          maximumMarks: max,
          passingMarks: second ? 12 : 8,
          weightagePercentage: max,
          mandatory: true,
        },
      ],
    });
    for (const collection of [
      "examination_marks",
      "examination_attendance",
      "examination_mark_sheets",
    ] as const) {
      const row = (await store.list(collection, tenantId, { eventId, paperId }))[0]!;
      const id = row.id.replace(paperId, secondPaperId);
      await store.insert(collection, tenantId, {
        ...row,
        id,
        _id: id,
        paperId: secondPaperId,
        ...(collection === "examination_marks"
          ? { score: internal, schemeComponentId: "internal" }
          : {}),
      });
      if (collection === "examination_marks")
        await store.replace(collection, tenantId, row.id, 1, {
          ...row,
          _id: row.id,
          version: 2,
          score: written,
          ...(written === undefined ? { status: "ABSENT" } : {}),
        });
      if (collection === "examination_attendance" && written === undefined)
        await store.replace(collection, tenantId, row.id, 1, {
          ...row,
          _id: row.id,
          version: 2,
          status: "ABSENT",
        });
    }
    await calculateExaminationResults(
      { eventId },
      context("ACADEMIC_COORDINATOR", "calculator", manage),
      { ...deps, now },
    );
    const result = (
      await getExaminationResultsWorkspace(
        { eventId },
        context("PRINCIPAL", "review", approve),
        deps,
      )
    ).results.items[0]!;
    assert.equal(result.subjects.length, 1);
    if (written === undefined) {
      const [raw] = await store.list("examination_results", tenantId, { eventId });
      const subject = (raw!.subjects as Array<Record<string, unknown>>)[0]!;
      assert.equal(subject.status, "WITHHELD");
      assert.equal(subject.percentage, undefined);
      assert.equal(subject.grade, undefined);
      assert.equal(subject.gradePoint, undefined);
      assert.equal(result.subjects[0]!.components[1]!.score, internal);
    } else {
      assert.equal(result.subjects[0]!.percentage, internal + written);
    }
    assert.equal(result.status, status);
  }
});

test("result blockers identify the subject and group without displaying internal paper keys", async () => {
  const { store } = await fixture();
  await store.insert("academics_classes", tenantId, {
    id: "grade-one",
    _id: "grade-one",
    tenantId,
    name: "Grade 1",
  });
  await store.insert("academics_sections", tenantId, {
    id: "section-result-test",
    _id: "section-result-test",
    tenantId,
    name: "B",
    classId: "grade-one",
  });
  const calculate = () =>
    calculateExaminationResults(
      { eventId },
      context("ACADEMIC_COORDINATOR", "calculator", manage),
      { store, now },
    );
  const hasDetails = (message: string) => (err: unknown) =>
    err instanceof Error &&
    err.message.includes("Applied Mathematics · Grade 1 · B · Final examination") &&
    err.message.includes(message) &&
    !err.message.includes(paperId);
  assert.equal(
    await store.delete(
      "examination_marks",
      tenantId,
      ["exam_mark", eventId, paperId, candidateId].join("_"),
      1,
    ),
    true,
  );
  await assert.rejects(
    calculate(),
    hasDetails(
      "Complete the marks register for 1 remaining candidate. Blank marks are never treated as zero.",
    ),
  );
  assert.equal(
    await store.delete(
      "examination_attendance",
      tenantId,
      ["exam_attendance", eventId, paperId, candidateId].join("_"),
      1,
    ),
    true,
  );
  await assert.rejects(calculate(), hasDetails("Record attendance for 1 remaining candidate."));
  assert.equal((await store.list("examination_result_runs", tenantId)).length, 0);
});
