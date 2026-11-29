import test from "node:test";
import assert from "node:assert/strict";
import type { RequestContext } from "@school-erp/api";
import { ForbiddenError, ValidationError } from "@school-erp/errors";
import type { PlanningReferenceReader } from "../../planning-store/planning-reference.repository";
import {
  InMemoryPlanningStore,
  type PlanningStore,
} from "../../planning-store/planning-store.repository";
import { PlanningExaminationRepository } from "../examinations.repository";
import type { ExaminationEventRecord } from "../examinations.model";
import {
  getExaminationEvaluatorQueue,
  getExaminationMarkReviewQueue,
  getExaminationMarksWorkspace,
  reviewExaminationMarkSheet,
  saveExaminationMarks,
  submitExaminationMarkSheet,
} from "../examination-marks.service";

const tenantId = "tenant-marks";
const campusId = "campus-marks";
const eventId = "event-marks";
const paperId = "paper-marks";
const now = () => new Date("2026-12-02T09:00:00.000Z");

function context(role: string, principalId: string, permissions: string[]): RequestContext {
  return {
    requestId: `request-${principalId}`,
    path: "graphql:examinationMarksWorkspace",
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
        id: principalId,
        role,
        source: "jwt-claims",
        permissions: permissions as never,
        scopes: [
          {
            assignmentId: `assignment-${role}`,
            roleId: `role-${role}`,
            roleCode: role,
            scope: { scopeType: "CAMPUS", campusIds: [campusId] },
          },
        ],
      },
    },
  } as RequestContext;
}

function event(): ExaminationEventRecord {
  return {
    id: eventId,
    tenantId,
    campusId,
    academicYearId: "year-marks",
    programIds: ["program-marks"],
    classIds: ["class-marks"],
    name: "Semester Examination",
    nameKey: "semester examination",
    eventType: "UNIVERSITY",
    mode: "ON_CAMPUS",
    examinationSchemeId: "scheme-marks",
    startDate: "2026-12-01",
    endDate: "2026-12-01",
    papers: [
      {
        id: paperId,
        subjectOfferingId: "offering-marks",
        schemeComponentId: "component-final",
        subjectName: "Applied Mathematics",
        examDate: "2026-12-01",
        startTime: "09:00",
        durationMinutes: 120,
        maximumMarks: 100,
        passingMarks: 35,
      },
    ],
    status: "EVALUATION_PENDING",
    version: 4,
    history: [],
    createdBy: "admin-user",
    createdAt: now().toISOString(),
    updatedBy: "admin-user",
    updatedAt: now().toISOString(),
  };
}

async function fixture() {
  const store = new InMemoryPlanningStore();
  const events = new PlanningExaminationRepository(store);
  await events.save(event());
  await store.insert("academics_classes", tenantId, {
    _id: "class-marks",
    id: "class-marks",
    tenantId,
    campusId,
    name: "Grade 2",
    status: "ACTIVE",
  });
  await store.insert("academics_sections", tenantId, {
    _id: "section-marks",
    id: "section-marks",
    tenantId,
    campusId,
    classId: "class-marks",
    name: "A",
    status: "ACTIVE",
  });
  await store.insert("subject_offerings", tenantId, {
    _id: "offering-marks",
    id: "offering-marks",
    tenantId,
    campusId,
    academicYearId: "year-marks",
    targetType: "SECTION",
    curriculumSubjectId: "curriculum-mathematics",
    sectionId: "section-marks",
    status: "ACTIVE",
  });
  await store.insert("curriculum_subjects", tenantId, {
    _id: "curriculum-mathematics",
    id: "curriculum-mathematics",
    tenantId,
    subjectCatalogueId: "subject-mathematics",
  });
  await store.insert("subject_catalogue", tenantId, {
    _id: "subject-mathematics",
    id: "subject-mathematics",
    tenantId,
    name: "Applied Mathematics",
  });
  await store.insert("examination_schemes", tenantId, {
    _id: "scheme-marks",
    id: "scheme-marks",
    tenantId,
    campusId,
    academicYearId: "year-marks",
    status: "ACTIVE",
    decimalPlaces: 1,
    moderationRequired: true,
    components: [{ id: "component-final", maximumMarks: 100 }],
  });
  await store.insert("examination_rosters", tenantId, {
    _id: `exam_roster_${eventId}`,
    id: `exam_roster_${eventId}`,
    tenantId,
    eventId,
    campusId,
    academicYearId: "year-marks",
    status: "FROZEN",
    version: 1,
    candidateCount: 2,
    frozenBy: "admin-user",
    frozenAt: now().toISOString(),
    history: [],
    updatedAt: now().toISOString(),
  });
  const candidates = [
    { id: "candidate-1", studentId: "student-1", studentName: "Anika Rao", status: "ACTIVE" },
    { id: "candidate-2", studentId: "student-2", studentName: "Kiran Das", status: "ACTIVE" },
  ];
  await store.insertMany(
    "examination_candidates",
    tenantId,
    candidates.map((row, index) => ({
      _id: row.id,
      ...row,
      tenantId,
      eventId,
      enrollmentId: `enrollment-${index + 1}`,
      rosterId: `exam_roster_${eventId}`,
      campusId,
      academicYearId: "year-marks",
      programId: "program-marks",
      classId: "class-marks",
      sectionId: "section-marks",
      admissionNumber: `ADM/26-27/00000${index + 1}`,
      registrationNumber: `REG/26-27/00000${index + 1}`,
      rollNumber: `0${index + 1}`,
      version: 1,
      history: [],
      createdAt: now().toISOString(),
      updatedAt: now().toISOString(),
    })),
  );
  await store.insert("examination_logistics", tenantId, {
    _id: `exam_logistics_${eventId}_${paperId}`,
    id: `exam_logistics_${eventId}_${paperId}`,
    tenantId,
    eventId,
    paperId,
    campusId,
    roomIds: ["room-a"],
    invigilatorEmployeeIds: ["employee-invigilator"],
    evaluatorEmployeeIds: ["employee-evaluator-1", "employee-evaluator-2"],
    version: 1,
    candidateCount: 2,
    history: [],
    createdBy: "admin-user",
    createdAt: now().toISOString(),
    updatedBy: "admin-user",
    updatedAt: now().toISOString(),
  });
  for (const [id, status] of [
    ["candidate-1", "PRESENT"],
    ["candidate-2", "ABSENT"],
  ] as const) {
    await store.insert("examination_attendance", tenantId, {
      _id: `attendance-${id}`,
      id: `attendance-${id}`,
      tenantId,
      eventId,
      paperId,
      candidateId: id,
      studentId: id.replace("candidate", "student"),
      status,
      version: 1,
      history: [],
      createdBy: "invigilator-user",
      createdAt: now().toISOString(),
      updatedBy: "invigilator-user",
      updatedAt: now().toISOString(),
    });
  }
  const references = {
    getEmployeeByPrincipal: async (_tenantId: string, principalId: string) => {
      if (principalId === "evaluator-user-1") return { id: "employee-evaluator-1" } as never;
      if (principalId === "evaluator-user-2") return { id: "employee-evaluator-2" } as never;
      return null;
    },
  } as PlanningReferenceReader;
  return {
    store,
    events,
    dependencies: { store, events, references, now },
  };
}

const evaluator = (number = 1) =>
  context("TEACHER", `evaluator-user-${number}`, ["academics.examination.evaluate"]);

test("pages marks with attendance context and saves zero distinctly from absent", async () => {
  const { dependencies } = await fixture();
  const initial = await getExaminationMarksWorkspace(
    { eventId, paperId, page: 1, pageSize: 1 },
    evaluator(),
    dependencies,
  );
  assert.equal(initial.canEdit, true);
  assert.equal(initial.candidates.items[0]?.attendanceStatus, "PRESENT");
  assert.equal(initial.summary.missingCount, 2);

  const saved = await saveExaminationMarks(
    {
      eventId,
      paperId,
      entries: [
        { candidateId: "candidate-1", status: "RECORDED", score: 0, expectedVersion: 0 },
        { candidateId: "candidate-2", status: "ABSENT", expectedVersion: 0 },
      ],
    },
    evaluator(),
    dependencies,
  );
  assert.equal(saved.savedCount, 2);
  assert.equal(saved.results[0]?.mark?.score, 0);
  assert.equal(saved.results[1]?.mark?.score, undefined);
  assert.equal(saved.sheet?.status, "DRAFT");
  const complete = await getExaminationMarksWorkspace(
    { eventId, paperId },
    evaluator(),
    dependencies,
  );
  assert.equal(complete.canSubmit, true);
  assert.equal(complete.summary.missingCount, 0);
});

test("enforces attendance status, marks range, precision and row ownership", async () => {
  const { dependencies } = await fixture();
  const attendanceMismatch = await saveExaminationMarks(
    {
      eventId,
      paperId,
      entries: [{ candidateId: "candidate-2", status: "RECORDED", score: 95, expectedVersion: 0 }],
    },
    evaluator(),
    dependencies,
  );
  assert.equal(attendanceMismatch.savedCount, 0);
  assert.match(attendanceMismatch.results[0]?.message ?? "", /conflicts with exam attendance/);
  await assert.rejects(
    saveExaminationMarks(
      {
        eventId,
        paperId,
        entries: [
          { candidateId: "candidate-1", status: "RECORDED", score: 95.55, expectedVersion: 0 },
        ],
      },
      evaluator(),
      dependencies,
    ),
    ValidationError,
  );
  await saveExaminationMarks(
    {
      eventId,
      paperId,
      entries: [{ candidateId: "candidate-1", status: "RECORDED", score: 95, expectedVersion: 0 }],
    },
    evaluator(),
    dependencies,
  );
  const otherEvaluator = await saveExaminationMarks(
    {
      eventId,
      paperId,
      entries: [{ candidateId: "candidate-1", status: "RECORDED", score: 96, expectedVersion: 1 }],
    },
    evaluator(2),
    dependencies,
  );
  assert.equal(otherEvaluator.savedCount, 0);
  assert.match(otherEvaluator.results[0]?.message ?? "", /owned by another assigned evaluator/);
});

test("submission needs every candidate; reviewer return reopens only assigned evaluator edits", async () => {
  const { dependencies } = await fixture();
  await saveExaminationMarks(
    {
      eventId,
      paperId,
      entries: [
        { candidateId: "candidate-1", status: "RECORDED", score: 67.5, expectedVersion: 0 },
      ],
    },
    evaluator(),
    dependencies,
  );
  const sheetId = "exam_mark_sheet_event-marks_paper-marks";
  const partialSheet = await dependencies.store.get("examination_mark_sheets", tenantId, sheetId);
  if (!partialSheet) throw new Error("expected the draft marks sheet to exist");
  await assert.rejects(
    submitExaminationMarkSheet(
      { eventId, paperId, expectedVersion: Number(partialSheet.version) },
      evaluator(),
      dependencies,
    ),
    /1 candidates still need a marks status/,
  );

  await saveExaminationMarks(
    {
      eventId,
      paperId,
      entries: [{ candidateId: "candidate-2", status: "ABSENT", expectedVersion: 0 }],
    },
    evaluator(),
    dependencies,
  );
  const sheetBeforeSubmit = await dependencies.store.get(
    "examination_mark_sheets",
    tenantId,
    sheetId,
  );
  if (!sheetBeforeSubmit) throw new Error("expected the draft marks sheet to exist");
  const submitted = await submitExaminationMarkSheet(
    { eventId, paperId, expectedVersion: Number(sheetBeforeSubmit.version) },
    evaluator(),
    dependencies,
  );
  assert.equal(submitted.status, "SUBMITTED");
  await assert.rejects(
    reviewExaminationMarkSheet(
      { eventId, paperId, action: "APPROVE", expectedVersion: submitted.version },
      evaluator(),
      dependencies,
    ),
    ForbiddenError,
  );
  const returned = await reviewExaminationMarkSheet(
    {
      eventId,
      paperId,
      action: "RETURN",
      expectedVersion: submitted.version,
      reason: "Please verify the score entry.",
    },
    context("HOD", "reviewer-user", ["academics.marks.approve"]),
    dependencies,
  );
  assert.equal(returned.status, "RETURNED");
  const workspace = await getExaminationMarksWorkspace(
    { eventId, paperId },
    evaluator(),
    dependencies,
  );
  assert.equal(workspace.canEdit, true);
});

test("review is a separate permission and a submitted evaluator cannot approve their own sheet", async () => {
  const { dependencies } = await fixture();
  await saveExaminationMarks(
    {
      eventId,
      paperId,
      entries: [
        { candidateId: "candidate-1", status: "RECORDED", score: 50, expectedVersion: 0 },
        { candidateId: "candidate-2", status: "ABSENT", expectedVersion: 0 },
      ],
    },
    evaluator(),
    dependencies,
  );
  const before = await dependencies.store.get(
    "examination_mark_sheets",
    tenantId,
    "exam_mark_sheet_event-marks_paper-marks",
  );
  if (!before) throw new Error("expected the draft marks sheet to exist");
  const submitted = await submitExaminationMarkSheet(
    { eventId, paperId, expectedVersion: Number(before.version) },
    evaluator(),
    dependencies,
  );
  const selfReview = context("HOD", "evaluator-user-1", ["academics.marks.approve"]);
  await assert.rejects(
    reviewExaminationMarkSheet(
      { eventId, paperId, action: "APPROVE", expectedVersion: submitted.version },
      selfReview,
      dependencies,
    ),
    ForbiddenError,
  );
  const approved = await reviewExaminationMarkSheet(
    { eventId, paperId, action: "APPROVE", expectedVersion: submitted.version },
    context("HOD", "reviewer-user", ["academics.marks.approve"]),
    dependencies,
  );
  assert.equal(approved.status, "APPROVED");
});

test("administrators and principals cannot write examiner marks even with broad read access", async () => {
  const { dependencies } = await fixture();
  const admin = context("ADMIN", "admin-user", ["academics.examination.evaluate"]);
  await assert.rejects(
    saveExaminationMarks(
      {
        eventId,
        paperId,
        entries: [
          { candidateId: "candidate-1", status: "RECORDED", score: 80, expectedVersion: 0 },
        ],
      },
      admin,
      dependencies,
    ),
    ForbiddenError,
  );
});

test("evaluator queue lists only papers assigned to the authenticated employee", async () => {
  const { dependencies } = await fixture();
  const queue = await getExaminationEvaluatorQueue(
    { page: 1, pageSize: 25 },
    evaluator(),
    dependencies,
  );
  assert.equal(queue.total, 1);
  assert.equal(queue.items[0]?.eventId, eventId);
  assert.equal(queue.items[0]?.paperId, paperId);
  assert.equal(queue.items[0]?.subjectName, "Applied Mathematics");
  assert.equal(queue.items[0]?.className, "Grade 2");
  assert.equal(queue.items[0]?.sectionName, "A");
  assert.equal(queue.items[0]?.missingCount, 2);
  await assert.rejects(
    getExaminationEvaluatorQueue(
      { page: 1, pageSize: 25 },
      context("PRINCIPAL", "principal-user", ["academics.examination.evaluate"]),
      dependencies,
    ),
    ForbiddenError,
  );
});

test("evaluator labels resolve by document id when batch filters omit legacy records", async () => {
  const { store, dependencies } = await fixture();
  const labelCollections = new Set([
    "subject_offerings",
    "curriculum_subjects",
    "subject_catalogue",
    "academics_sections",
    "academics_classes",
  ]);
  const resilientStore = new Proxy(store, {
    get(target, property) {
      if (property === "list")
        return async (collection: string, tenant: string, filter?: Record<string, unknown>) =>
          labelCollections.has(collection) ? [] : target.list(collection as never, tenant, filter);
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as PlanningStore;
  const queue = await getExaminationEvaluatorQueue({ page: 1, pageSize: 25 }, evaluator(), {
    ...dependencies,
    store: resilientStore,
  });

  assert.equal(queue.items[0]?.subjectName, "Applied Mathematics");
  assert.equal(queue.items[0]?.className, "Grade 2");
  assert.equal(queue.items[0]?.sectionName, "A");
});

test("a paper queue and marks roster stay limited to its assigned section", async () => {
  const { store, dependencies } = await fixture();
  await store.insert("academics_sections", tenantId, {
    _id: "section-marks-b",
    id: "section-marks-b",
    tenantId,
    campusId,
    classId: "class-marks",
    name: "B",
    status: "ACTIVE",
  });
  const sectionBCandidate = await store.get("examination_candidates", tenantId, "candidate-1");
  if (!sectionBCandidate) throw new Error("expected a source candidate to exist");
  await store.insert("examination_candidates", tenantId, {
    ...sectionBCandidate,
    _id: "candidate-section-b",
    id: "candidate-section-b",
    studentId: "student-section-b",
    studentName: "Riya Section B",
    sectionId: "section-marks-b",
    rollNumber: "01",
    admissionNumber: "ADM/26-27/000003",
    registrationNumber: "REG/26-27/000003",
  });

  const queue = await getExaminationEvaluatorQueue(
    { page: 1, pageSize: 25 },
    evaluator(),
    dependencies,
  );
  assert.equal(queue.items[0]?.className, "Grade 2");
  assert.equal(queue.items[0]?.sectionName, "A");
  assert.equal(queue.items[0]?.candidateCount, 2);

  const marks = await getExaminationMarksWorkspace(
    { eventId, paperId, page: 1, pageSize: 50 },
    evaluator(),
    dependencies,
  );
  assert.equal(marks.candidates.total, 2);
  assert.deepEqual(
    marks.candidates.items.map((candidate) => candidate.studentName),
    ["Anika Rao", "Kiran Das"],
  );
  assert.ok(
    !marks.candidates.items.some((candidate) => candidate.studentName === "Riya Section B"),
  );
});

test("different subject teachers receive only their subject-section exam papers", async () => {
  const { store, events, dependencies } = await fixture();
  const sectionBId = "section-marks-b";
  await store.insert("academics_sections", tenantId, {
    _id: sectionBId,
    id: sectionBId,
    tenantId,
    campusId,
    classId: "class-marks",
    name: "B",
    status: "ACTIVE",
  });
  await store.insert("curriculum_subjects", tenantId, {
    _id: "curriculum-science",
    id: "curriculum-science",
    tenantId,
    subjectCatalogueId: "subject-science",
  });
  await store.insert("subject_catalogue", tenantId, {
    _id: "subject-science",
    id: "subject-science",
    tenantId,
    name: "Science",
  });

  const addedPapers = [
    {
      id: "paper-math-b",
      offeringId: "offering-math-b",
      sectionId: sectionBId,
      subjectId: "curriculum-mathematics",
      evaluatorEmployeeId: "employee-evaluator-2",
    },
    {
      id: "paper-science-a",
      offeringId: "offering-science-a",
      sectionId: "section-marks",
      subjectId: "curriculum-science",
      evaluatorEmployeeId: "employee-evaluator-1",
    },
    {
      id: "paper-science-b",
      offeringId: "offering-science-b",
      sectionId: sectionBId,
      subjectId: "curriculum-science",
      evaluatorEmployeeId: "employee-evaluator-2",
    },
  ];
  const currentEvent = await events.get(tenantId, eventId);
  if (!currentEvent) throw new Error("expected the examination event to exist");
  await events.save(
    {
      ...currentEvent,
      papers: [
        ...currentEvent.papers,
        ...addedPapers.map(({ id, offeringId }) => ({
          id,
          subjectOfferingId: offeringId,
          schemeComponentId: "component-final",
          examDate: "2026-12-01",
          startTime: "09:00",
          durationMinutes: 120,
          maximumMarks: 100,
          passingMarks: 35,
        })),
      ],
      version: currentEvent.version + 1,
    },
    currentEvent.version,
  );

  for (const { offeringId, sectionId, subjectId } of addedPapers)
    await store.insert("subject_offerings", tenantId, {
      _id: offeringId,
      id: offeringId,
      tenantId,
      campusId,
      academicYearId: "year-marks",
      programId: "program-marks",
      classId: "class-marks",
      sectionId,
      targetType: "SECTION",
      curriculumSubjectId: subjectId,
      status: "ACTIVE",
    });

  const primaryPlan = await store.get(
    "examination_logistics",
    tenantId,
    `exam_logistics_${eventId}_${paperId}`,
  );
  if (!primaryPlan) throw new Error("expected the original paper assignment to exist");
  await store.replace("examination_logistics", tenantId, primaryPlan.id, 1, {
    ...primaryPlan,
    evaluatorEmployeeIds: ["employee-evaluator-1"],
    version: 2,
  });
  for (const { id, evaluatorEmployeeId } of addedPapers)
    await store.insert("examination_logistics", tenantId, {
      _id: `exam_logistics_${eventId}_${id}`,
      id: `exam_logistics_${eventId}_${id}`,
      tenantId,
      eventId,
      paperId: id,
      campusId,
      roomIds: [],
      invigilatorEmployeeIds: [],
      evaluatorEmployeeIds: [evaluatorEmployeeId],
      version: 1,
      candidateCount: 2,
      history: [],
      createdBy: "admin-user",
      createdAt: now().toISOString(),
      updatedBy: "admin-user",
      updatedAt: now().toISOString(),
    });

  const sourceCandidate = await store.get("examination_candidates", tenantId, "candidate-1");
  if (!sourceCandidate) throw new Error("expected a roster candidate to exist");
  await store.insertMany(
    "examination_candidates",
    tenantId,
    [1, 2].map((number) => ({
      ...sourceCandidate,
      _id: `candidate-b-${number}`,
      id: `candidate-b-${number}`,
      studentId: `student-b-${number}`,
      studentName: `Grade 2B Student ${number}`,
      enrollmentId: `enrollment-b-${number}`,
      sectionId: sectionBId,
      rollNumber: `0${number}`,
      admissionNumber: `ADM/26-27/00000${number + 2}`,
      registrationNumber: `REG/26-27/00000${number + 2}`,
    })),
  );

  const sectionATeacherQueue = await getExaminationEvaluatorQueue(
    { page: 1, pageSize: 25 },
    evaluator(1),
    dependencies,
  );
  const sectionBTeacherQueue = await getExaminationEvaluatorQueue(
    { page: 1, pageSize: 25 },
    evaluator(2),
    dependencies,
  );
  const queueLabels = (items: typeof sectionATeacherQueue.items) =>
    new Set(
      items.map(
        (item) =>
          `${item.subjectName} · ${item.className} · ${item.sectionName} · ${item.candidateCount}`,
      ),
    );
  assert.deepEqual(
    queueLabels(sectionATeacherQueue.items),
    new Set(["Applied Mathematics · Grade 2 · A · 2", "Science · Grade 2 · A · 2"]),
  );
  assert.deepEqual(
    queueLabels(sectionBTeacherQueue.items),
    new Set(["Applied Mathematics · Grade 2 · B · 2", "Science · Grade 2 · B · 2"]),
  );
});

test("review queue is role/campus scoped and contains submitted sheets only", async () => {
  const { store, dependencies } = await fixture();
  await saveExaminationMarks(
    {
      eventId,
      paperId,
      entries: [
        { candidateId: "candidate-1", status: "RECORDED", score: 50, expectedVersion: 0 },
        { candidateId: "candidate-2", status: "ABSENT", expectedVersion: 0 },
      ],
    },
    evaluator(),
    dependencies,
  );
  const sheet = await store.get(
    "examination_mark_sheets",
    tenantId,
    "exam_mark_sheet_event-marks_paper-marks",
  );
  if (!sheet) throw new Error("expected marks sheet to exist");
  await submitExaminationMarkSheet(
    { eventId, paperId, expectedVersion: Number(sheet.version) },
    evaluator(),
    dependencies,
  );
  const reviewer = context("HOD", "reviewer-user", ["academics.marks.approve"]);
  const queue = await getExaminationMarkReviewQueue(
    { page: 1, pageSize: 25 },
    reviewer,
    dependencies,
  );
  assert.equal(queue.total, 1);
  assert.equal(queue.items[0]?.sheetStatus, "SUBMITTED");
  assert.equal(queue.items[0]?.enteredCount, 2);
  const outsideCampus = context("HOD", "other-reviewer", ["academics.marks.approve"]);
  outsideCampus.authContext!.user!.scopes = [
    {
      assignmentId: "assignment-other",
      roleId: "role-HOD",
      roleCode: "HOD",
      scope: { scopeType: "CAMPUS", campusIds: ["other-campus"] },
    },
  ];
  const hidden = await getExaminationMarkReviewQueue(
    { page: 1, pageSize: 25 },
    outsideCampus,
    dependencies,
  );
  assert.equal(hidden.total, 0);
  assert.equal(hidden.items.length, 0);
});
