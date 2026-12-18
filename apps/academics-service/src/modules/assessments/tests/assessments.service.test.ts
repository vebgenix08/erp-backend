import test from "node:test";
import assert from "node:assert/strict";
import type { RequestContext } from "@school-erp/api";
import { ValidationError } from "@school-erp/errors";
import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";
import { InMemoryStudentRepository } from "../../students/students.repository";
import type { TeacherWorkloadWorkspace } from "../../teacher-workload/teacher-workload.model";
import { PlanningAssessmentRepository } from "../assessments.repository";
import {
  deleteAssessmentDefinition,
  getMarksModerationQueue,
  getTeacherMarksWorkspace,
  listAssessmentDefinitionPage,
  moderateMarksSheet,
  saveAssessmentDefinition,
  saveTeacherMarks,
  setAssessmentDefinitionStatus,
} from "../assessments.service";
import { validateAssessmentDefinitionInput } from "../assessments.validator";

const tenantId = "tenant-assessments";
const academicYearId = "year-2026";

function context(role: "TENANT_ADMIN" | "TEACHER" | "PRINCIPAL" | "HOD"): RequestContext {
  return {
    requestId: `request-${role}`,
    path: "graphql:assessment",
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
        id:
          role === "TEACHER"
            ? "cognito-teacher"
            : role === "PRINCIPAL" || role === "HOD"
              ? `cognito-${role.toLowerCase()}`
              : "tenant-admin",
        email: `${role.toLowerCase()}@example.com`,
        role,
        source: "jwt-claims",
        permissions: role === "TENANT_ADMIN" ? ["academics.assessment.manage"] : [],
      },
    },
  } as RequestContext;
}

const workload: TeacherWorkloadWorkspace = {
  teacher: {
    id: "employee-teacher",
    employeeCode: "EMP/000001",
    fullName: "Ananya Rao",
    staffType: "TEACHER",
    primaryCampusId: "campus-main",
    campusIds: ["campus-main"],
  },
  academicYear: { id: academicYearId, name: "2026-2027" },
  viewMode: "PUBLISHED",
  weekStartDate: "2026-08-17",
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
    requiredPeriods: 5,
    scheduledPeriods: 5,
    unscheduledPeriods: 0,
    permanentPeriods: 5,
    actualWeeklyPeriods: 5,
    teachingSessions: 5,
    substitutionPeriods: 0,
    cancelledPeriods: 0,
    maximumWeeklyPeriods: 30,
    remainingCapacity: 25,
    overloadPeriods: 0,
    maximumConsecutivePeriods: 1,
    weightedUnits: 5,
  },
  campusBreakdown: [],
  componentBreakdown: [],
  dailyBreakdown: [],
  assignments: [
    {
      id: "assignment-one",
      campusId: "campus-main",
      campusName: "Main Campus",
      programId: "program-school",
      programName: "Primary School",
      classId: "class-eight",
      className: "Class 8",
      sectionId: "section-a",
      sectionName: "Section A",
      subjectOfferingId: "offering-mathematics",
      subjectComponentId: "component-theory",
      subjectName: "Mathematics",
      componentType: "THEORY",
      assignmentRole: "PRIMARY",
      requiredPeriods: 5,
      scheduledPeriods: 5,
      unscheduledPeriods: 0,
      status: "COMPLETE",
    },
  ],
  timetableEntries: [],
  availabilityExceptions: [],
  responsibilities: [],
  issues: [],
};

async function dependencies() {
  const store = new InMemoryPlanningStore();
  const students = new InMemoryStudentRepository();
  await seedSubjectOffering(store, "offering-mathematics", "plan-mathematics", "class-eight");
  for (const [index, name] of ["Aarav Sharma", "Bhavya Patel"].entries()) {
    await students.createFromAdmission(
      tenantId,
      {
        admissionApplicationId: `application-${index}`,
        admissionNumber: `ADM-${index}`,
        registrationNumber: `REG-${index}`,
        rollNumber: String(index + 1),
        campusId: "campus-main",
        academicYearId,
        classId: "class-eight",
        sectionId: "section-a",
        studentName: name,
        phone: `900000000${index}`,
        parentName: "Parent",
        confirmedBy: "admin",
        confirmedAt: "2026-06-01T00:00:00.000Z",
      },
      "program-school",
    );
  }
  const repository = new PlanningAssessmentRepository(store);
  const deps = {
    store,
    students,
    repository,
    workspaceReader: async () => structuredClone(workload),
    now: () => new Date("2026-08-20T10:00:00.000Z"),
  };
  const draft = await saveAssessmentDefinition(
    {
      campusId: "campus-main",
      academicYearId,
      classId: "class-eight",
      subjectOfferingId: "offering-mathematics",
      name: "Unit Test 2",
      assessmentDate: "2026-08-20",
      attendanceWindowStart: "2026-08-01",
      attendanceWindowEnd: "2026-08-19",
      maximumMarks: 25,
      sequence: 2,
    },
    context("TENANT_ADMIN"),
    deps,
  );
  assert.equal(draft.deliveryMode, "OFFLINE");
  assert.equal(draft.assessmentKind, "INSTITUTION_TEST");
  const assessment = await setAssessmentDefinitionStatus(
    {
      id: draft.id,
      status: "OPEN",
      expectedVersion: draft.version,
    },
    context("TENANT_ADMIN"),
    deps,
  );
  const roster = await students.list(tenantId, { sectionId: "section-a", status: "ACTIVE" });
  await store.insert("attendance_sessions", tenantId, {
    _id: "attendance-one",
    id: "attendance-one",
    tenantId,
    subjectOfferingId: "offering-mathematics",
    date: "2026-08-10",
    status: "SUBMITTED",
    students: roster.map(({ student }, index) => ({
      studentId: student.id,
      status: index === 0 ? "PRESENT" : "ABSENT",
    })),
    version: 1,
  });
  return { ...deps, assessment, roster };
}

async function seedSubjectOffering(
  store: InMemoryPlanningStore,
  offeringId: string,
  planId: string,
  academicLevelId: string,
  campusId = "campus-main",
  offeringAcademicYearId = academicYearId,
) {
  const sectionId = `${offeringId}-section`;
  await store.insert("academic_year_subject_plans", tenantId, {
    _id: planId,
    id: planId,
    tenantId,
    campusId,
    academicYearId: offeringAcademicYearId,
    academicLevelId,
    status: "ACTIVE",
  });
  await store.insert("academics_sections", tenantId, {
    _id: sectionId,
    id: sectionId,
    tenantId,
    campusId,
    classId: academicLevelId,
    status: "ACTIVE",
  });
  await store.insert("subject_offerings", tenantId, {
    _id: offeringId,
    id: offeringId,
    tenantId,
    campusId,
    academicYearId: offeringAcademicYearId,
    subjectPlanId: planId,
    subjectName: offeringId.includes("english") ? "English" : "Mathematics",
    targetType: "SECTION",
    sectionId,
    status: "ACTIVE",
  });
}

test("teacher marks workspace uses assigned offering, active roster and submitted attendance", async () => {
  const deps = await dependencies();
  const result = await getTeacherMarksWorkspace({ academicYearId }, context("TEACHER"), deps);
  assert.equal(result.selectedOffering?.id, "offering-mathematics");
  assert.equal(result.selectedOffering?.programName, "Primary School");
  assert.equal(result.selectedAssessment?.maximumMarks, 25);
  assert.equal(result.students.length, 2);
  assert.deepEqual(
    result.students.map((student) => student.registrationNumber),
    ["REG-0", "REG-1"],
  );
  assert.deepEqual(
    result.students.map((student) => student.attendanceHeld),
    [1, 1],
  );
  assert.deepEqual(
    result.students.map((student) => student.attendanceAttended),
    [1, 0],
  );
});

test("institution-test definitions are visible only for their linked subject offering", async () => {
  const deps = await dependencies();
  await seedSubjectOffering(deps.store, "offering-english", "plan-english", "class-eight");
  const englishWorkload = structuredClone(workload);
  englishWorkload.assignments.push({
    ...englishWorkload.assignments[0]!,
    id: "assignment-english",
    subjectOfferingId: "offering-english",
    subjectName: "English",
  });
  const result = await getTeacherMarksWorkspace(
    { academicYearId, subjectOfferingId: "offering-english" },
    context("TEACHER"),
    { ...deps, workspaceReader: async () => englishWorkload },
  );
  assert.equal(result.selectedOffering?.id, "offering-english");
  assert.equal(
    result.assessments.some((item) => item.id === deps.assessment.id),
    false,
  );
  await assert.rejects(
    getTeacherMarksWorkspace(
      {
        academicYearId,
        subjectOfferingId: "offering-english",
        assessmentId: deps.assessment.id,
      },
      context("TEACHER"),
      { ...deps, workspaceReader: async () => englishWorkload },
    ),
    /assessment is not available for the selected offering/,
  );
});

test("legacy institution tests with marks from one offering are inferred to that subject", async () => {
  const deps = await dependencies();
  const legacy = structuredClone(deps.assessment);
  legacy.id = "assessment-legacy-unscoped";
  delete legacy.subjectOfferingId;
  await deps.repository.saveDefinition(legacy);
  await deps.repository.saveSheet({
    id: "sheet-legacy-mathematics",
    tenantId,
    employeeId: workload.teacher.id,
    academicYearId,
    campusId: "campus-main",
    assessmentId: legacy.id,
    subjectOfferingId: "offering-mathematics",
    teacherName: workload.teacher.fullName,
    subjectName: "Mathematics",
    classId: "class-eight",
    className: "Class 8",
    sectionName: "Section A",
    status: "LOCKED",
    students: [],
    version: 1,
    createdBy: "teacher-user",
    createdAt: "2026-08-20T09:00:00.000Z",
    updatedBy: "hod-user",
    updatedAt: "2026-08-20T10:00:00.000Z",
    lockedBy: "hod-user",
    lockedAt: "2026-08-20T10:00:00.000Z",
  });
  const englishWorkload = structuredClone(workload);
  englishWorkload.assignments.push({
    ...englishWorkload.assignments[0]!,
    id: "assignment-english",
    subjectOfferingId: "offering-english",
    subjectName: "English",
  });
  await seedSubjectOffering(deps.store, "offering-english", "plan-english", "class-eight");

  const english = await getTeacherMarksWorkspace(
    { academicYearId, subjectOfferingId: "offering-english" },
    context("TEACHER"),
    { ...deps, workspaceReader: async () => englishWorkload },
  );
  const mathematics = await getTeacherMarksWorkspace(
    { academicYearId, subjectOfferingId: "offering-mathematics" },
    context("TEACHER"),
    deps,
  );

  assert.equal(
    english.assessments.some((item) => item.id === legacy.id),
    false,
  );
  assert.equal(
    mathematics.assessments.find((item) => item.id === legacy.id)?.subjectOfferingId,
    "offering-mathematics",
  );
});

test("institution tests reject missing or mismatched subject offerings", async () => {
  const store = new InMemoryPlanningStore();
  const repository = new PlanningAssessmentRepository(store);
  await seedSubjectOffering(store, "offering-other", "plan-other", "class-nine");
  const deps = { store, repository };
  const baseInput = {
    campusId: "campus-main",
    academicYearId,
    classId: "class-eight",
    name: "Subject scope check",
    assessmentDate: "2026-08-20",
    attendanceWindowStart: "2026-08-01",
    attendanceWindowEnd: "2026-08-19",
    maximumMarks: 25,
    sequence: 1,
  };
  await assert.rejects(
    saveAssessmentDefinition(baseInput, context("TENANT_ADMIN"), deps),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) => field.field === "subjectOfferingId"),
  );
  await assert.rejects(
    saveAssessmentDefinition(
      { ...baseInput, subjectOfferingId: "offering-other" },
      context("TENANT_ADMIN"),
      deps,
    ),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) => field.message.includes("does not belong")),
  );
});

test("submitted marks keep their original roster when a student enrolls later", async () => {
  const deps = await dependencies();
  const originalStudent = deps.roster[0]!;
  await deps.repository.saveSheet({
    id: "marks-sheet-original-roster",
    tenantId,
    employeeId: workload.teacher.id,
    academicYearId,
    campusId: "campus-main",
    assessmentId: deps.assessment.id,
    subjectOfferingId: "offering-mathematics",
    teacherName: workload.teacher.fullName,
    subjectName: "Mathematics",
    classId: "class-eight",
    className: "Class 8",
    sectionId: "section-a",
    sectionName: "Section A",
    status: "SUBMITTED",
    students: [
      {
        studentId: originalStudent.student.id,
        enrollmentId: originalStudent.enrollment.id,
        studentName: originalStudent.student.name,
        ...(originalStudent.enrollment.rollNumber
          ? { rollNumber: originalStudent.enrollment.rollNumber }
          : {}),
        status: "RECORDED",
        marks: 23,
      },
    ],
    version: 1,
    createdBy: "teacher-user",
    createdAt: "2026-08-20T09:00:00.000Z",
    updatedBy: "teacher-user",
    updatedAt: "2026-08-20T09:30:00.000Z",
    submittedBy: "teacher-user",
    submittedAt: "2026-08-20T09:30:00.000Z",
  });
  await deps.students.createFromAdmission(
    tenantId,
    {
      admissionApplicationId: "application-later-enrollment",
      admissionNumber: "ADM-LATER",
      registrationNumber: "REG-LATER",
      rollNumber: "03",
      campusId: "campus-main",
      academicYearId,
      classId: "class-eight",
      sectionId: "section-a",
      studentName: "Chitra Nair",
      phone: "9000000002",
      parentName: "Parent",
      confirmedBy: "admin",
      confirmedAt: "2026-08-21T00:00:00.000Z",
    },
    "program-school",
  );

  const result = await getTeacherMarksWorkspace(
    {
      academicYearId,
      subjectOfferingId: "offering-mathematics",
      assessmentId: deps.assessment.id,
    },
    context("TEACHER"),
    deps,
  );

  assert.equal(result.canEdit, false);
  assert.equal(result.students.length, 1);
  assert.equal(result.students[0]?.studentId, originalStudent.student.id);
  assert.equal(result.summary.students, 1);
  assert.equal(result.summary.recorded, 1);
  assert.equal(result.summary.pending, 0);
});

test("tenant admin can delete only a draft assessment definition", async () => {
  const store = new InMemoryPlanningStore();
  const repository = new PlanningAssessmentRepository(store);
  await seedSubjectOffering(store, "offering-mathematics", "plan-mathematics", "class-eight");
  const deps = {
    repository,
    store,
    now: () => new Date("2026-08-20T10:00:00.000Z"),
  };
  const draft = await saveAssessmentDefinition(
    {
      campusId: "campus-main",
      academicYearId,
      classId: "class-eight",
      subjectOfferingId: "offering-mathematics",
      name: "Temporary verification test",
      assessmentDate: "2026-08-20",
      attendanceWindowStart: "2026-08-01",
      attendanceWindowEnd: "2026-08-19",
      maximumMarks: 25,
      sequence: 1,
    },
    context("TENANT_ADMIN"),
    deps,
  );

  assert.equal(
    await deleteAssessmentDefinition(
      { id: draft.id, expectedVersion: draft.version },
      context("TENANT_ADMIN"),
      deps,
    ),
    true,
  );
  assert.equal(await repository.getDefinition(tenantId, draft.id), null);

  const openedDraft = await saveAssessmentDefinition(
    {
      campusId: "campus-main",
      academicYearId,
      classId: "class-eight",
      subjectOfferingId: "offering-mathematics",
      name: "Published verification test",
      assessmentDate: "2026-08-21",
      attendanceWindowStart: "2026-08-01",
      attendanceWindowEnd: "2026-08-20",
      maximumMarks: 25,
      sequence: 2,
    },
    context("TENANT_ADMIN"),
    deps,
  );
  const opened = await setAssessmentDefinitionStatus(
    { id: openedDraft.id, status: "OPEN", expectedVersion: openedDraft.version },
    context("TENANT_ADMIN"),
    deps,
  );
  await assert.rejects(
    deleteAssessmentDefinition(
      { id: opened.id, expectedVersion: opened.version },
      context("TENANT_ADMIN"),
      deps,
    ),
    /only a draft examination or test can be deleted/,
  );
});

test("teacher report options do not load student result data", async () => {
  const deps = await dependencies();
  const result = await getTeacherMarksWorkspace(
    { academicYearId, metadataOnly: true },
    context("TEACHER"),
    deps,
  );
  assert.equal(result.selectedOffering?.id, "offering-mathematics");
  assert.equal(result.selectedAssessment?.id, deps.assessment.id);
  assert.deepEqual(result.students, []);
  assert.deepEqual(result.summary, {
    students: 0,
    recorded: 0,
    absent: 0,
    pending: 0,
  });
});

test("assessment setup pages definitions on the server and retains all-class assessments", async () => {
  const store = new InMemoryPlanningStore();
  const repository = new PlanningAssessmentRepository(store);
  const records = [
    { id: "assessment-one", name: "Unit Test 1", classId: "class-eight", sequence: 1 },
    { id: "assessment-global", name: "General Assignment", classId: undefined, sequence: 2 },
    {
      id: "assessment-two",
      name: "Semester Examination",
      classId: "class-eight",
      sequence: 3,
      assessmentKind: "EXAMINATION" as const,
      deliveryMode: "ONLINE" as const,
      assessmentDate: "2026-09-15",
    },
  ];
  for (const record of records) {
    await repository.saveDefinition({
      id: record.id,
      tenantId,
      campusId: "campus-main",
      academicYearId,
      ...(record.classId ? { classId: record.classId } : {}),
      name: record.name,
      assessmentKind: record.assessmentKind ?? "INSTITUTION_TEST",
      assessmentDate: record.assessmentDate ?? "2026-08-20",
      attendanceWindowStart: "2026-08-01",
      attendanceWindowEnd: "2026-08-19",
      maximumMarks: 25,
      passMarks: 9,
      weightage: 100,
      decimalPlaces: 0,
      deliveryMode: record.deliveryMode ?? "OFFLINE",
      scoringMode: "MARKS",
      commentsEnabled: true,
      moderationRequired: true,
      gradeScale: [],
      rubricCriteria: [],
      sequence: record.sequence,
      status: "DRAFT",
      version: 1,
      createdBy: "admin",
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedBy: "admin",
      updatedAt: "2026-08-01T00:00:00.000Z",
    });
  }
  const listDefinitionPage = repository.listDefinitionPage.bind(repository);
  repository.listDefinitionPage = async (requestedTenantId, filter) => {
    const result = await listDefinitionPage(requestedTenantId, filter);
    return {
      ...result,
      items: result.items.map((item) =>
        item.id === "assessment-global"
          ? ({
              ...item,
              assessmentKind: undefined,
              passMarks: undefined,
              weightage: undefined,
              decimalPlaces: undefined,
              deliveryMode: undefined,
              scoringMode: undefined,
              commentsEnabled: undefined,
              moderationRequired: undefined,
              gradeScale: undefined,
              rubricCriteria: undefined,
            } as unknown as typeof item)
          : item,
      ),
    };
  };
  const page = await listAssessmentDefinitionPage(
    { academicYearId, campusId: "campus-main", classId: "class-eight", page: 2, pageSize: 1 },
    context("TENANT_ADMIN"),
    { repository },
  );
  assert.equal(page.total, 3);
  assert.equal(page.totalPages, 3);
  assert.deepEqual(
    page.items.map((item) => item.id),
    ["assessment-global"],
  );
  assert.equal(page.items[0]?.assessmentKind, "INSTITUTION_TEST");
  assert.equal(page.items[0]?.passMarks, 0);
  assert.equal(page.items[0]?.weightage, 100);
  assert.equal(page.items[0]?.deliveryMode, "OFFLINE");
  assert.equal(page.items[0]?.scoringMode, "MARKS");
  assert.equal(page.items[0]?.commentsEnabled, true);
  assert.equal(page.items[0]?.moderationRequired, true);
  assert.deepEqual(page.items[0]?.gradeScale, []);
  assert.deepEqual(page.items[0]?.rubricCriteria, []);
  const filtered = await listAssessmentDefinitionPage(
    {
      academicYearId,
      campusId: "campus-main",
      assessmentKind: "EXAMINATION",
      deliveryMode: "ONLINE",
      dateFrom: "2026-09-01",
      dateTo: "2026-09-30",
      page: 1,
      pageSize: 25,
    },
    context("TENANT_ADMIN"),
    { repository },
  );
  assert.equal(filtered.total, 1);
  assert.deepEqual(
    filtered.items.map((item) => item.id),
    ["assessment-two"],
  );
});

test("teacher marks workspace stays inside the selected campus", async () => {
  const deps = await dependencies();
  deps.workspaceReader = async () => ({
    ...structuredClone(workload),
    assignments: [
      ...structuredClone(workload.assignments),
      {
        ...workload.assignments[0]!,
        id: "assignment-other-campus",
        campusId: "campus-other",
        campusName: "Other Campus",
        subjectOfferingId: "offering-other-campus",
      },
    ],
  });

  const result = await getTeacherMarksWorkspace(
    { academicYearId, campusId: "campus-main" },
    context("TEACHER"),
    deps,
  );
  assert.deepEqual(
    result.offerings.map((offering) => offering.campusId),
    ["campus-main"],
  );
});

test("marks enforce configured maximum and submitted sheets are immutable", async () => {
  const deps = await dependencies();
  const workspace = await getTeacherMarksWorkspace({ academicYearId }, context("TEACHER"), deps);
  const base = {
    academicYearId,
    subjectOfferingId: workspace.selectedOffering!.id,
    assessmentId: workspace.selectedAssessment!.id,
  };
  const invalid = workspace.students.map((student, index) => ({
    studentId: student.studentId,
    status: "RECORDED" as const,
    marks: index === 0 ? 26 : 20,
  }));
  await assert.rejects(
    saveTeacherMarks({ ...base, submit: false, students: invalid }, context("TEACHER"), deps),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) => field.message.includes("between 0 and 25")),
  );

  const valid = workspace.students.map((student, index) => ({
    studentId: student.studentId,
    status: index === 0 ? ("RECORDED" as const) : ("ABSENT" as const),
    ...(index === 0 ? { marks: 23 } : {}),
  }));
  const draft = await saveTeacherMarks(
    { ...base, submit: false, students: valid },
    context("TEACHER"),
    deps,
  );
  assert.equal(draft.status, "DRAFT");
  const submitted = await saveTeacherMarks(
    { ...base, expectedVersion: 1, submit: true, students: valid },
    context("TEACHER"),
    deps,
  );
  assert.equal(submitted.status, "SUBMITTED");
  await assert.rejects(
    saveTeacherMarks(
      { ...base, expectedVersion: 2, submit: false, students: valid },
      context("TEACHER"),
      deps,
    ),
    /closed or already submitted/i,
  );
});

test("assessment repository does not return definitions from another tenant", async () => {
  const deps = await dependencies();
  assert.equal((await deps.repository.listDefinitions("another-tenant", academicYearId)).length, 0);
});

test("assessment delivery mode rejects unsupported values", () => {
  assert.throws(
    () =>
      validateAssessmentDefinitionInput({
        campusId: "campus-main",
        academicYearId,
        name: "Unsupported delivery",
        assessmentDate: "2026-08-20",
        attendanceWindowStart: "2026-08-01",
        attendanceWindowEnd: "2026-08-19",
        maximumMarks: 25,
        sequence: 1,
        deliveryMode: "HYBRID",
      }),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some(
        (field) => field.message === "deliveryMode must be ONLINE, OFFLINE or EXTERNAL",
      ),
  );
});

test("rubric gradebooks calculate results and require moderation before locking", async () => {
  const deps = await dependencies();
  const rubricDraft = await saveAssessmentDefinition(
    {
      campusId: "campus-main",
      academicYearId,
      classId: "class-eight",
      subjectOfferingId: "offering-mathematics",
      name: "Project Assessment",
      assessmentDate: "2026-08-25",
      attendanceWindowStart: "2026-08-01",
      attendanceWindowEnd: "2026-08-24",
      maximumMarks: 25,
      passMarks: 10,
      weightage: 20,
      decimalPlaces: 1,
      scoringMode: "RUBRIC",
      commentsEnabled: true,
      moderationRequired: true,
      gradeScale: [
        {
          code: "A",
          label: "Excellent",
          minimumPercentage: 75,
          maximumPercentage: 100,
          gradePoint: 9,
        },
        {
          code: "B",
          label: "Developing",
          minimumPercentage: 0,
          maximumPercentage: 74.99,
          gradePoint: 5,
        },
      ],
      rubricCriteria: [
        { id: "knowledge", name: "Knowledge", maximumMarks: 10 },
        { id: "application", name: "Application", maximumMarks: 15 },
      ],
      sequence: 3,
    },
    context("TENANT_ADMIN"),
    deps,
  );
  const rubric = await setAssessmentDefinitionStatus(
    { id: rubricDraft.id, status: "OPEN", expectedVersion: rubricDraft.version },
    context("TENANT_ADMIN"),
    deps,
  );
  const workspace = await getTeacherMarksWorkspace(
    { academicYearId, assessmentId: rubric.id },
    context("TEACHER"),
    deps,
  );
  const submitted = await saveTeacherMarks(
    {
      academicYearId,
      subjectOfferingId: workspace.selectedOffering!.id,
      assessmentId: rubric.id,
      submit: true,
      students: workspace.students.map((student, index) => ({
        studentId: student.studentId,
        status: index === 0 ? ("RECORDED" as const) : ("ABSENT" as const),
        ...(index === 0
          ? {
              comment: "Clear reasoning",
              rubricScores: [
                { criterionId: "knowledge", score: 8 },
                { criterionId: "application", score: 12 },
              ],
            }
          : {}),
      })),
    },
    context("TEACHER"),
    deps,
  );
  assert.equal(submitted.status, "SUBMITTED");
  assert.equal(submitted.students[0]?.marks, 20);
  assert.equal(submitted.students[0]?.percentage, 80);
  assert.equal(submitted.students[0]?.weightedScore, 16);
  assert.equal(submitted.students[0]?.gradeCode, "A");
  assert.equal(submitted.students[0]?.passed, true);

  await deps.store.insert("academics_classes", tenantId, {
    _id: "class-eight",
    id: "class-eight",
    tenantId,
    campusId: "campus-main",
    programId: "program-school",
    name: "Class 8",
    status: "ACTIVE",
    version: 1,
  });
  deps.workspaceReader = async () => ({
    ...structuredClone(workload),
    responsibilities: [
      {
        id: "hod-school",
        responsibilityType: "HOD",
        campusId: "campus-main",
        campusName: "Main Campus",
        programId: "program-school",
        programName: "School",
        effectiveFrom: "2026-06-01",
      },
    ],
  });

  const queue = await getMarksModerationQueue(
    { academicYearId, campusId: "campus-main", status: "SUBMITTED" },
    context("HOD"),
    deps,
  );
  assert.equal(queue.items.length, 1);
  const approved = await moderateMarksSheet(
    { sheetId: submitted.id, action: "APPROVE", expectedVersion: submitted.version },
    context("HOD"),
    deps,
  );
  assert.equal(approved.status, "APPROVED");
  const locked = await moderateMarksSheet(
    { sheetId: approved.id, action: "LOCK", expectedVersion: approved.version },
    context("HOD"),
    deps,
  );
  assert.equal(locked.status, "LOCKED");
  assert.equal(locked.lockedBy, "cognito-hod");
  assert.deepEqual(
    locked.history?.map(({ action, version }) => [action, version]),
    [
      ["SUBMIT", submitted.version],
      ["APPROVE", approved.version],
      ["LOCK", locked.version],
    ],
  );
  assert.equal(locked.history?.[0]?.actorId, submitted.submittedBy);
  assert.equal(locked.history?.[2]?.actorId, locked.lockedBy);
});
