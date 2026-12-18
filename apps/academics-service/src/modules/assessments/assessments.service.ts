import type { RequestContext } from "@school-erp/api";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@school-erp/errors";
import { planningStore, type PlanningStore } from "../planning-store/planning-store.repository";
import { planningReferenceReader } from "../planning-store/planning-reference.repository";
import { studentRepository, type StudentRepository } from "../students/students.repository";
import {
  getTeacherWorkloadWorkspace,
  type TeacherWorkloadDependencies,
} from "../teacher-workload/teacher-workload.service";
import type { WorkloadAssignmentView } from "../teacher-workload/teacher-workload.model";
import { assessmentRepository, type AssessmentRepository } from "./assessments.repository";
import type {
  AssessmentDefinitionRecord,
  AssessmentDefinitionPage,
  AssessmentDefinitionStatus,
  MarksModerationQueue,
  MarksHistoryEntry,
  MarksSheetRecord,
  MarksSheetStudentEntry,
  TeacherMarksOffering,
  TeacherMarksStudent,
  TeacherMarksWorkspace,
} from "./assessments.model";
import {
  validateAssessmentDefinitionInput,
  validateDeleteAssessmentDefinition,
  validateAssessmentStatus,
  validateMarksModerationInput,
  validateMarksModerationQueueInput,
  validateSaveTeacherMarksInput,
  validateTeacherMarksWorkspaceInput,
} from "./assessments.validator";

export interface AssessmentServiceDependencies extends TeacherWorkloadDependencies {
  repository?: AssessmentRepository;
  students?: StudentRepository | Promise<StudentRepository>;
  workspaceReader?: typeof getTeacherWorkloadWorkspace;
  now?: () => Date;
}

function tenant(context: RequestContext) {
  const value = context.tenantContext?.tenantId?.trim();
  if (!value) throw new BadRequestError("tenantId is required");
  return value;
}

function actor(context: RequestContext) {
  const value = context.authContext?.user?.id?.trim();
  if (!value) throw new ForbiddenError("authenticated user is required");
  return value;
}

function requireAssessmentManager(context: RequestContext) {
  const user = context.authContext?.user;
  if (user?.role === "TENANT_ADMIN" || user?.permissions.includes("academics.assessment.manage"))
    return;
  throw new ForbiddenError("permission academics.assessment.manage is required");
}

function requireMarksApprover(context: RequestContext) {
  const user = context.authContext?.user;
  if (
    user?.role === "TENANT_ADMIN" ||
    ["HOD", "PRINCIPAL", "VICE_PRINCIPAL", "DEAN", "ACADEMIC_COORDINATOR"].includes(
      user?.role ?? "",
    ) ||
    user?.permissions.includes("academics.marks.approve")
  )
    return;
  throw new ForbiddenError("permission academics.marks.approve is required");
}

function normalizedAssessment(record: AssessmentDefinitionRecord): AssessmentDefinitionRecord {
  return {
    ...record,
    assessmentKind: record.assessmentKind === "EXAMINATION" ? "EXAMINATION" : "INSTITUTION_TEST",
    passMarks: Number.isFinite(record.passMarks) ? record.passMarks : 0,
    weightage: Number.isFinite(record.weightage) ? record.weightage : 100,
    decimalPlaces: Number.isInteger(record.decimalPlaces) ? record.decimalPlaces : 0,
    deliveryMode:
      record.deliveryMode === "ONLINE" || record.deliveryMode === "EXTERNAL"
        ? record.deliveryMode
        : "OFFLINE",
    scoringMode: record.scoringMode === "RUBRIC" ? "RUBRIC" : "MARKS",
    commentsEnabled: record.commentsEnabled !== false,
    moderationRequired: record.moderationRequired !== false,
    gradeScale: Array.isArray(record.gradeScale) ? record.gradeScale : [],
    rubricCriteria: Array.isArray(record.rubricCriteria) ? record.rubricCriteria : [],
  };
}

const round = (value: number, decimalPlaces: number) => {
  const factor = 10 ** decimalPlaces;
  return Math.round((value + Number.EPSILON) * factor) / factor;
};

function evaluatedStudent(
  entry: ReturnType<typeof validateSaveTeacherMarksInput>["students"][number],
  assessmentValue: AssessmentDefinitionRecord,
): Omit<MarksSheetStudentEntry, "enrollmentId" | "studentName" | "rollNumber"> {
  const assessment = normalizedAssessment(assessmentValue);
  if (entry.status !== "RECORDED") {
    return {
      studentId: entry.studentId,
      status: entry.status,
      ...(assessment.commentsEnabled && entry.comment ? { comment: entry.comment } : {}),
    };
  }
  let marks = Number(entry.marks);
  let rubricScores = entry.rubricScores;
  if (assessment.scoringMode === "RUBRIC") {
    const scores = new Map((rubricScores ?? []).map((score) => [score.criterionId, score.score]));
    if (
      scores.size !== assessment.rubricCriteria.length ||
      assessment.rubricCriteria.some((criterion) => !scores.has(criterion.id))
    ) {
      throw new ValidationError([
        { field: "students.rubricScores", message: "every rubric criterion must be scored" },
      ]);
    }
    for (const criterion of assessment.rubricCriteria) {
      const score = scores.get(criterion.id)!;
      if (score > criterion.maximumMarks) {
        throw new ValidationError([
          {
            field: "students.rubricScores",
            message: `${criterion.name} cannot exceed ${criterion.maximumMarks}`,
          },
        ]);
      }
    }
    rubricScores = assessment.rubricCriteria.map((criterion) => ({
      criterionId: criterion.id,
      score: round(scores.get(criterion.id)!, assessment.decimalPlaces),
    }));
    marks = rubricScores.reduce((sum, score) => sum + score.score, 0);
  }
  if (!Number.isFinite(marks) || marks < 0 || marks > assessment.maximumMarks) {
    throw new ValidationError([
      {
        field: "students.marks",
        message: `marks must be between 0 and ${assessment.maximumMarks}`,
      },
    ]);
  }
  marks = round(marks, assessment.decimalPlaces);
  const percentage = round((marks * 100) / assessment.maximumMarks, 2);
  const weightedScore = round((percentage * assessment.weightage) / 100, 2);
  const grade = assessment.gradeScale.find(
    (band) => percentage >= band.minimumPercentage && percentage <= band.maximumPercentage,
  );
  return {
    studentId: entry.studentId,
    status: entry.status,
    marks,
    percentage,
    weightedScore,
    passed: marks >= assessment.passMarks,
    ...(grade
      ? {
          gradeCode: grade.code,
          gradeLabel: grade.label,
          ...(grade.gradePoint !== undefined ? { gradePoint: grade.gradePoint } : {}),
        }
      : {}),
    ...(assessment.commentsEnabled && entry.comment ? { comment: entry.comment } : {}),
    ...(rubricScores?.length ? { rubricScores } : {}),
  };
}

const assignmentOffering = (assignment: WorkloadAssignmentView): TeacherMarksOffering => ({
  id: assignment.subjectOfferingId,
  campusId: assignment.campusId,
  campusName: assignment.campusName,
  ...(assignment.programId ? { programId: assignment.programId } : {}),
  ...(assignment.programName ? { programName: assignment.programName } : {}),
  subjectName: assignment.subjectName,
  ...(assignment.classId ? { classId: assignment.classId } : {}),
  ...(assignment.className ? { className: assignment.className } : {}),
  ...(assignment.sectionId ? { sectionId: assignment.sectionId } : {}),
  ...(assignment.sectionName ? { sectionName: assignment.sectionName } : {}),
  ...(assignment.subjectBatchId ? { subjectBatchId: assignment.subjectBatchId } : {}),
  ...(assignment.subjectBatchName ? { subjectBatchName: assignment.subjectBatchName } : {}),
});

async function roster(
  tenantId: string,
  offering: TeacherMarksOffering,
  academicYearId: string,
  students: StudentRepository,
  store: PlanningStore,
) {
  if (offering.sectionId) {
    return students.list(tenantId, {
      campusId: offering.campusId,
      academicYearId,
      sectionId: offering.sectionId,
      status: "ACTIVE",
      limit: 500,
    });
  }
  if (!offering.subjectBatchId) return [];
  const memberships = await store.list("subject_batch_memberships", tenantId, {
    subjectBatchId: offering.subjectBatchId,
    status: "ACTIVE",
  });
  const rows = await Promise.all(
    memberships.map((membership) => students.getById(tenantId, String(membership.studentId))),
  );
  return rows.filter((row): row is NonNullable<typeof row> => Boolean(row));
}

async function attendanceByStudent(
  tenantId: string,
  offeringId: string,
  assessment: AssessmentDefinitionRecord,
  store: PlanningStore,
) {
  const sessions = (
    await store.list("attendance_sessions", tenantId, {
      subjectOfferingId: offeringId,
      status: "SUBMITTED",
    })
  ).filter((session) => {
    const date = String(session.date);
    return date >= assessment.attendanceWindowStart && date <= assessment.attendanceWindowEnd;
  });
  const totals = new Map<string, { attended: number; held: number }>();
  for (const session of sessions) {
    const entries = Array.isArray(session.students) ? session.students : [];
    for (const value of entries) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const entry = value as Record<string, unknown>;
      const studentId = typeof entry.studentId === "string" ? entry.studentId : "";
      if (!studentId) continue;
      const current = totals.get(studentId) ?? { attended: 0, held: 0 };
      current.held += 1;
      if (entry.status === "PRESENT") current.attended += 1;
      totals.set(studentId, current);
    }
  }
  return totals;
}

function marksSummary(students: TeacherMarksStudent[]) {
  const marks = students
    .filter((student) => student.status === "RECORDED" && student.marks !== undefined)
    .map((student) => student.marks!);
  return {
    students: students.length,
    recorded: marks.length,
    absent: students.filter((student) => student.status === "ABSENT").length,
    pending: students.filter((student) => student.status === "NOT_RECORDED").length,
    ...(marks.length
      ? {
          averageMarks:
            Math.round((marks.reduce((sum, mark) => sum + mark, 0) * 100) / marks.length) / 100,
          highestMarks: Math.max(...marks),
          lowestMarks: Math.min(...marks),
        }
      : {}),
  };
}

export async function listAssessmentDefinitions(
  value: unknown,
  context: RequestContext,
  deps: AssessmentServiceDependencies = {},
) {
  const input =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const academicYearId =
    typeof input.academicYearId === "string" ? input.academicYearId.trim() : "";
  if (!academicYearId)
    throw new ValidationError([{ field: "academicYearId", message: "academicYearId is required" }]);
  const campusId = typeof input.campusId === "string" ? input.campusId.trim() : undefined;
  const classId = typeof input.classId === "string" ? input.classId.trim() : undefined;
  const rows = await (deps.repository ?? assessmentRepository()).listDefinitions(
    tenant(context),
    academicYearId,
  );
  return rows
    .filter(
      (row) =>
        (!campusId || row.campusId === campusId) &&
        (!classId || !row.classId || row.classId === classId),
    )
    .map(normalizedAssessment);
}

export async function listAssessmentDefinitionPage(
  value: unknown,
  context: RequestContext,
  deps: AssessmentServiceDependencies = {},
): Promise<AssessmentDefinitionPage> {
  const input = assessmentDefinitionPageInput(value);
  const page = await (deps.repository ?? assessmentRepository()).listDefinitionPage(
    tenant(context),
    input,
  );
  return { ...page, items: page.items.map(normalizedAssessment) };
}

function assessmentDefinitionPageInput(value: unknown) {
  const input =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const academicYearId =
    typeof input.academicYearId === "string" ? input.academicYearId.trim() : "";
  if (!academicYearId)
    throw new ValidationError([{ field: "academicYearId", message: "academicYearId is required" }]);
  const integer = (key: "page" | "pageSize", fallback: number, maximum: number) => {
    const raw = input[key];
    const parsed = raw === undefined ? fallback : Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum)
      throw new ValidationError([
        { field: key, message: `${key} must be between 1 and ${maximum}` },
      ]);
    return parsed;
  };
  const optionalText = (key: "campusId" | "classId" | "search") =>
    typeof input[key] === "string" && input[key].trim() ? input[key].trim() : undefined;
  const campusId = optionalText("campusId");
  const classId = optionalText("classId");
  const search = optionalText("search");
  const optionalDate = (key: "dateFrom" | "dateTo") => {
    if (input[key] === undefined || input[key] === null || input[key] === "") return undefined;
    if (typeof input[key] !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input[key])) {
      throw new ValidationError([{ field: key, message: `${key} must be a valid date` }]);
    }
    return input[key];
  };
  const dateFrom = optionalDate("dateFrom");
  const dateTo = optionalDate("dateTo");
  if (dateFrom && dateTo && dateFrom > dateTo) {
    throw new ValidationError([
      { field: "dateTo", message: "dateTo must be on or after dateFrom" },
    ]);
  }
  let status: AssessmentDefinitionStatus | undefined;
  if (input.status === "DRAFT" || input.status === "OPEN" || input.status === "CLOSED") {
    status = input.status;
  } else if (input.status !== undefined) {
    throw new ValidationError([{ field: "status", message: "status is invalid" }]);
  }
  let assessmentKind: "EXAMINATION" | "INSTITUTION_TEST" | undefined;
  if (input.assessmentKind === "EXAMINATION" || input.assessmentKind === "INSTITUTION_TEST") {
    assessmentKind = input.assessmentKind;
  } else if (input.assessmentKind !== undefined) {
    throw new ValidationError([{ field: "assessmentKind", message: "assessmentKind is invalid" }]);
  }
  let deliveryMode: "ONLINE" | "OFFLINE" | "EXTERNAL" | undefined;
  if (
    input.deliveryMode === "ONLINE" ||
    input.deliveryMode === "OFFLINE" ||
    input.deliveryMode === "EXTERNAL"
  ) {
    deliveryMode = input.deliveryMode;
  } else if (input.deliveryMode !== undefined) {
    throw new ValidationError([{ field: "deliveryMode", message: "deliveryMode is invalid" }]);
  }
  return {
    academicYearId,
    ...(campusId ? { campusId } : {}),
    ...(classId ? { classId } : {}),
    ...(search ? { search } : {}),
    ...(status ? { status } : {}),
    ...(assessmentKind ? { assessmentKind } : {}),
    ...(deliveryMode ? { deliveryMode } : {}),
    ...(dateFrom ? { dateFrom } : {}),
    ...(dateTo ? { dateTo } : {}),
    page: integer("page", 1, 100_000),
    pageSize: integer("pageSize", 25, 100),
  };
}

export async function saveAssessmentDefinition(
  value: unknown,
  context: RequestContext,
  deps: AssessmentServiceDependencies = {},
) {
  requireAssessmentManager(context);
  const input = validateAssessmentDefinitionInput(value);
  const repository = deps.repository ?? assessmentRepository();
  const tenantId = tenant(context);
  const userId = actor(context);
  const timestamp = (deps.now ?? (() => new Date()))().toISOString();
  const stored = input.id ? await repository.getDefinition(tenantId, input.id) : null;
  const existing = stored ? normalizedAssessment(stored) : null;
  if (input.id && !existing) throw new NotFoundError("assessment definition was not found");
  if (existing && existing.status !== "DRAFT") {
    throw new ConflictError("only a draft assessment definition can be edited");
  }
  if (input.expectedVersion !== undefined && input.expectedVersion !== existing?.version) {
    throw new ConflictError("assessment definition version is stale");
  }
  const store = deps.store ?? planningStore();
  let subjectOfferingId: string | undefined;
  let classId = input.classId;
  if (input.assessmentKind === "INSTITUTION_TEST") {
    if (!input.subjectOfferingId) {
      throw new ValidationError([
        {
          field: "subjectOfferingId",
          message: "select the class, section or course subject for this institution test",
        },
      ]);
    }
    const offering = await store.get("subject_offerings", tenantId, input.subjectOfferingId);
    if (
      !offering ||
      offering.status !== "ACTIVE" ||
      offering.campusId !== input.campusId ||
      offering.academicYearId !== input.academicYearId
    ) {
      throw new ValidationError([
        {
          field: "subjectOfferingId",
          message: "subject offering must be active in the selected campus and academic year",
        },
      ]);
    }
    const plan = await store.get(
      "academic_year_subject_plans",
      tenantId,
      String(offering.subjectPlanId ?? ""),
    );
    if (
      !plan ||
      plan.status !== "ACTIVE" ||
      plan.campusId !== input.campusId ||
      plan.academicYearId !== input.academicYearId ||
      !plan.academicLevelId
    ) {
      throw new ValidationError([
        {
          field: "subjectOfferingId",
          message: "subject offering is not linked to an active class or course level",
        },
      ]);
    }
    const offeringClassId = String(plan.academicLevelId);
    if (classId && classId !== offeringClassId) {
      throw new ValidationError([
        {
          field: "subjectOfferingId",
          message: "subject offering does not belong to the selected class or course level",
        },
      ]);
    }
    if (offering.sectionId) {
      const section = await store.get("academics_sections", tenantId, String(offering.sectionId));
      if (
        !section ||
        section.status !== "ACTIVE" ||
        section.campusId !== input.campusId ||
        section.classId !== offeringClassId
      ) {
        throw new ValidationError([
          {
            field: "subjectOfferingId",
            message:
              "subject offering section does not belong to the selected class or course level",
          },
        ]);
      }
    }
    if (offering.subjectBatchId) {
      const batch = await store.get("subject_batches", tenantId, String(offering.subjectBatchId));
      if (
        !batch ||
        batch.status !== "ACTIVE" ||
        batch.campusId !== input.campusId ||
        batch.academicYearId !== input.academicYearId ||
        batch.academicLevelId !== offeringClassId
      ) {
        throw new ValidationError([
          {
            field: "subjectOfferingId",
            message: "subject offering batch does not belong to the selected class or course level",
          },
        ]);
      }
    }
    classId = offeringClassId;
    subjectOfferingId = input.subjectOfferingId;
  }
  const record: AssessmentDefinitionRecord = {
    id: existing?.id ?? `assessment_${crypto.randomUUID()}`,
    tenantId,
    campusId: input.campusId,
    academicYearId: input.academicYearId,
    ...(classId ? { classId } : {}),
    ...(subjectOfferingId ? { subjectOfferingId } : {}),
    name: input.name,
    assessmentKind: input.assessmentKind,
    assessmentDate: input.assessmentDate,
    attendanceWindowStart: input.attendanceWindowStart,
    attendanceWindowEnd: input.attendanceWindowEnd,
    maximumMarks: input.maximumMarks,
    passMarks: input.passMarks,
    weightage: input.weightage,
    decimalPlaces: input.decimalPlaces,
    deliveryMode: input.deliveryMode,
    scoringMode: input.scoringMode,
    commentsEnabled: input.commentsEnabled,
    moderationRequired: input.moderationRequired,
    gradeScale: input.gradeScale,
    rubricCriteria: input.rubricCriteria,
    sequence: input.sequence,
    status: "DRAFT",
    version: (existing?.version ?? 0) + 1,
    createdBy: existing?.createdBy ?? userId,
    createdAt: existing?.createdAt ?? timestamp,
    updatedBy: userId,
    updatedAt: timestamp,
  };
  return repository.saveDefinition(record, existing?.version);
}

export async function setAssessmentDefinitionStatus(
  value: unknown,
  context: RequestContext,
  deps: AssessmentServiceDependencies = {},
) {
  requireAssessmentManager(context);
  const input = validateAssessmentStatus(value);
  const repository = deps.repository ?? assessmentRepository();
  const tenantId = tenant(context);
  const stored = await repository.getDefinition(tenantId, input.id);
  if (!stored) throw new NotFoundError("assessment definition was not found");
  const existing = normalizedAssessment(stored);
  if (existing.version !== input.expectedVersion)
    throw new ConflictError("assessment definition version is stale");
  const allowed =
    (existing.status === "DRAFT" && input.status === "OPEN") ||
    (existing.status === "OPEN" && input.status === "CLOSED");
  if (!allowed)
    throw new ConflictError(`assessment cannot move from ${existing.status} to ${input.status}`);
  const timestamp = (deps.now ?? (() => new Date()))().toISOString();
  return repository.saveDefinition(
    {
      ...existing,
      status: input.status,
      version: existing.version + 1,
      updatedBy: actor(context),
      updatedAt: timestamp,
    },
    existing.version,
  );
}

export async function deleteAssessmentDefinition(
  value: unknown,
  context: RequestContext,
  deps: AssessmentServiceDependencies = {},
) {
  requireAssessmentManager(context);
  const input = validateDeleteAssessmentDefinition(value);
  const repository = deps.repository ?? assessmentRepository();
  const tenantId = tenant(context);
  const stored = await repository.getDefinition(tenantId, input.id);
  if (!stored) throw new NotFoundError("assessment definition was not found");
  const existing = normalizedAssessment(stored);
  if (existing.status !== "DRAFT") {
    throw new ConflictError("only a draft examination or test can be deleted");
  }
  if (existing.version !== input.expectedVersion) {
    throw new ConflictError("assessment definition version is stale");
  }
  const deleted = await repository.deleteDefinition(tenantId, existing.id, existing.version);
  if (!deleted) throw new ConflictError("assessment definition version is stale");
  return true;
}

async function marksWorkspace(
  value: unknown,
  context: RequestContext,
  deps: AssessmentServiceDependencies,
): Promise<TeacherMarksWorkspace> {
  const input = validateTeacherMarksWorkspaceInput(value);
  const store = deps.store ?? planningStore();
  const references =
    deps.references ?? (deps.workspaceReader ? undefined : planningReferenceReader());
  const workload = await (deps.workspaceReader ?? getTeacherWorkloadWorkspace)(
    {
      ...(input.academicYearId ? { academicYearId: input.academicYearId } : {}),
      viewMode: "PUBLISHED",
    },
    context,
    { store, ...(references ? { references } : {}) },
  );
  const offerings = [
    ...new Map(
      workload.assignments
        .filter((assignment) => !input.campusId || assignment.campusId === input.campusId)
        .map((assignment) => [assignment.subjectOfferingId, assignmentOffering(assignment)]),
    ).values(),
  ];
  const selectedOffering = input.subjectOfferingId
    ? offerings.find((offering) => offering.id === input.subjectOfferingId)
    : offerings[0];
  if (input.subjectOfferingId && !selectedOffering)
    throw new ForbiddenError("subject offering is not assigned to this teacher");
  if (!selectedOffering) {
    return {
      teacher: { id: workload.teacher.id, name: workload.teacher.fullName },
      academicYear: workload.academicYear,
      offerings,
      assessments: [],
      students: [],
      summary: marksSummary([]),
      canEdit: false,
    };
  }
  const repository = deps.repository ?? assessmentRepository();
  const definitions = (
    await repository.listDefinitions(tenant(context), workload.academicYear.id)
  ).map(normalizedAssessment);
  const unscopedTests = definitions.filter(
    (definition) =>
      definition.assessmentKind === "INSTITUTION_TEST" && !definition.subjectOfferingId,
  );
  const legacySubjectByAssessment = new Map<string, string>();
  if (unscopedTests.length) {
    const legacySheets = await store.list("marks_sheets", tenant(context), {
      academicYearId: workload.academicYear.id,
      assessmentId: { $in: unscopedTests.map((definition) => definition.id) },
    });
    const offeringsByAssessment = new Map<string, Set<string>>();
    for (const sheet of legacySheets) {
      const assessmentId = String(sheet.assessmentId ?? "");
      const subjectOfferingId = String(sheet.subjectOfferingId ?? "");
      if (!assessmentId || !subjectOfferingId) continue;
      const offeringIds = offeringsByAssessment.get(assessmentId) ?? new Set<string>();
      offeringIds.add(subjectOfferingId);
      offeringsByAssessment.set(assessmentId, offeringIds);
    }
    for (const definition of unscopedTests) {
      const offeringIds = offeringsByAssessment.get(definition.id) ?? new Set<string>();
      if (offeringIds.size === 1) {
        legacySubjectByAssessment.set(definition.id, [...offeringIds][0]!);
      }
    }
  }
  const assessments = definitions
    .filter(
      (definition) =>
        definition.status !== "DRAFT" &&
        definition.campusId === selectedOffering.campusId &&
        (!definition.classId || definition.classId === selectedOffering.classId) &&
        (definition.assessmentKind === "EXAMINATION"
          ? true
          : (definition.subjectOfferingId ?? legacySubjectByAssessment.get(definition.id)) ===
            selectedOffering.id),
    )
    .map((definition) => {
      const inferredSubjectOfferingId = legacySubjectByAssessment.get(definition.id);
      return !definition.subjectOfferingId && inferredSubjectOfferingId
        ? { ...definition, subjectOfferingId: inferredSubjectOfferingId }
        : definition;
    });
  const selectedAssessment = input.assessmentId
    ? assessments.find((assessment) => assessment.id === input.assessmentId)
    : (assessments.find((assessment) => assessment.status === "OPEN") ?? assessments[0]);
  if (input.assessmentId && !selectedAssessment)
    throw new NotFoundError("assessment is not available for the selected offering");
  if (!selectedAssessment) {
    return {
      teacher: { id: workload.teacher.id, name: workload.teacher.fullName },
      academicYear: workload.academicYear,
      offerings,
      assessments,
      selectedOffering,
      students: [],
      summary: marksSummary([]),
      canEdit: false,
    };
  }
  if (input.metadataOnly) {
    return {
      teacher: { id: workload.teacher.id, name: workload.teacher.fullName },
      academicYear: workload.academicYear,
      offerings,
      assessments,
      selectedOffering,
      selectedAssessment,
      students: [],
      summary: marksSummary([]),
      canEdit: false,
    };
  }
  const tenantId = tenant(context);
  const studentRepositoryValue = await (deps.students ?? studentRepository());
  const studentRows = await roster(
    tenantId,
    selectedOffering,
    workload.academicYear.id,
    studentRepositoryValue,
    store,
  );
  const sheet = await repository.findSheet(
    tenantId,
    workload.teacher.id,
    selectedAssessment.id,
    selectedOffering.id,
  );
  const existingMarks = new Map(sheet?.students.map((entry) => [entry.studentId, entry]));
  const attendance = await attendanceByStudent(
    tenantId,
    selectedOffering.id,
    selectedAssessment,
    store,
  );
  const activeRosterByStudentId = new Map(studentRows.map((row) => [row.student.id, row]));
  const marksRoster =
    sheet && sheet.status !== "DRAFT"
      ? await Promise.all(
          sheet.students.map(async (snapshot) => {
            const active = activeRosterByStudentId.get(snapshot.studentId);
            const historical = active
              ? null
              : await studentRepositoryValue.getById(tenantId, snapshot.studentId);
            return {
              snapshot,
              student: active?.student ?? historical?.student,
              enrollment: active?.enrollment ?? historical?.enrollment,
            };
          }),
        )
      : studentRows.map(({ student, enrollment }) => ({
          snapshot: existingMarks.get(student.id),
          student,
          enrollment,
        }));
  const students: TeacherMarksStudent[] = marksRoster
    .map(({ snapshot, student, enrollment }) => {
      const studentId = snapshot?.studentId ?? student?.id;
      if (!studentId) return null;
      const total = attendance.get(studentId) ?? { attended: 0, held: 0 };
      return {
        ...snapshot,
        studentId,
        enrollmentId: snapshot?.enrollmentId ?? enrollment?.id ?? "",
        studentName: student?.name ?? snapshot?.studentName ?? "Former student",
        registrationNumber: student?.registrationNumber ?? "",
        ...((snapshot?.rollNumber ?? enrollment?.rollNumber)
          ? { rollNumber: snapshot?.rollNumber ?? enrollment?.rollNumber }
          : {}),
        status: snapshot?.status ?? "NOT_RECORDED",
        attendanceAttended: total.attended,
        attendanceHeld: total.held,
        ...(total.held
          ? { attendancePercentage: Math.round((total.attended * 100) / total.held) }
          : {}),
      };
    })
    .filter((student): student is TeacherMarksStudent => student !== null)
    .sort(
      (left, right) =>
        (left.rollNumber ?? "").localeCompare(right.rollNumber ?? "", undefined, {
          numeric: true,
        }) || left.studentName.localeCompare(right.studentName),
    );
  return {
    teacher: { id: workload.teacher.id, name: workload.teacher.fullName },
    academicYear: workload.academicYear,
    offerings,
    assessments,
    selectedOffering,
    selectedAssessment,
    ...(sheet ? { sheet } : {}),
    students,
    summary: marksSummary(students),
    canEdit:
      selectedAssessment.status === "OPEN" &&
      (!sheet || sheet.status === "DRAFT" || sheet.status === "CHANGES_REQUESTED"),
  };
}

export function getTeacherMarksWorkspace(
  value: unknown,
  context: RequestContext,
  deps: AssessmentServiceDependencies = {},
) {
  return marksWorkspace(value, context, deps);
}

export async function saveTeacherMarks(
  value: unknown,
  context: RequestContext,
  deps: AssessmentServiceDependencies = {},
) {
  const input = validateSaveTeacherMarksInput(value);
  const workspace = await marksWorkspace(input, context, deps);
  const offering = workspace.selectedOffering;
  const assessment = workspace.selectedAssessment;
  if (!offering || !assessment) throw new NotFoundError("marks workspace is not available");
  if (!workspace.canEdit) throw new ConflictError("marks entry is closed or already submitted");
  if (input.expectedVersion !== undefined && input.expectedVersion !== workspace.sheet?.version) {
    throw new ConflictError("marks sheet version is stale");
  }
  const rosterById = new Map(workspace.students.map((student) => [student.studentId, student]));
  if (
    input.students.length !== rosterById.size ||
    input.students.some((entry) => !rosterById.has(entry.studentId))
  ) {
    throw new ValidationError([
      {
        field: "students",
        message: "marks must include every active student in the assigned group",
      },
    ]);
  }
  for (const entry of input.students) {
    evaluatedStudent(entry, assessment);
    if (input.submit && entry.status === "NOT_RECORDED") {
      throw new ValidationError([
        {
          field: "students.status",
          message: "every student must be recorded or marked absent before submission",
        },
      ]);
    }
  }
  const inputByStudent = new Map(input.students.map((entry) => [entry.studentId, entry]));
  const students: MarksSheetStudentEntry[] = workspace.students.map((student) => {
    const entry = inputByStudent.get(student.studentId)!;
    const evaluated = evaluatedStudent(entry, assessment);
    return {
      ...evaluated,
      enrollmentId: student.enrollmentId,
      studentName: student.studentName,
      ...(student.rollNumber ? { rollNumber: student.rollNumber } : {}),
    };
  });
  const timestamp = (deps.now ?? (() => new Date()))().toISOString();
  const userId = actor(context);
  const existing = workspace.sheet;
  const action: MarksHistoryEntry["action"] = input.submit ? "SUBMIT" : "SAVE";
  const record = {
    id: existing?.id ?? `marks_sheet_${crypto.randomUUID()}`,
    tenantId: tenant(context),
    employeeId: workspace.teacher.id,
    academicYearId: workspace.academicYear.id,
    campusId: offering.campusId,
    assessmentId: assessment.id,
    subjectOfferingId: offering.id,
    teacherName: workspace.teacher.name,
    subjectName: offering.subjectName,
    ...(offering.classId ? { classId: offering.classId } : {}),
    ...(offering.className ? { className: offering.className } : {}),
    ...(offering.sectionName ? { sectionName: offering.sectionName } : {}),
    ...(offering.sectionId ? { sectionId: offering.sectionId } : {}),
    ...(offering.subjectBatchId ? { subjectBatchId: offering.subjectBatchId } : {}),
    status: input.submit
      ? assessment.moderationRequired
        ? ("SUBMITTED" as const)
        : ("APPROVED" as const)
      : existing?.status === "CHANGES_REQUESTED"
        ? ("CHANGES_REQUESTED" as const)
        : ("DRAFT" as const),
    students,
    version: (existing?.version ?? 0) + 1,
    history: [
      ...(existing?.history ?? []),
      {
        action,
        actorId: userId,
        actorName: workspace.teacher.name,
        at: timestamp,
        version: (existing?.version ?? 0) + 1,
      },
    ],
    createdBy: existing?.createdBy ?? userId,
    createdAt: existing?.createdAt ?? timestamp,
    updatedBy: userId,
    updatedAt: timestamp,
    ...(input.submit ? { submittedBy: userId, submittedAt: timestamp } : {}),
    ...(existing?.moderationNote && !input.submit
      ? { moderationNote: existing.moderationNote }
      : {}),
  };
  return (deps.repository ?? assessmentRepository()).saveSheet(record, existing?.version);
}

export async function getMarksModerationQueue(
  value: unknown,
  context: RequestContext,
  deps: AssessmentServiceDependencies = {},
): Promise<MarksModerationQueue> {
  requireMarksApprover(context);
  const input = validateMarksModerationQueueInput(value);
  const store = deps.store ?? planningStore();
  const references =
    deps.references ?? (deps.workspaceReader ? undefined : planningReferenceReader());
  const workload = await (deps.workspaceReader ?? getTeacherWorkloadWorkspace)(
    {
      ...(input.academicYearId ? { academicYearId: input.academicYearId } : {}),
      viewMode: "PUBLISHED",
    },
    context,
    { store, ...(references ? { references } : {}) },
  );
  const repository = deps.repository ?? assessmentRepository();
  const tenantId = tenant(context);
  const definitions = new Map(
    (await repository.listDefinitions(tenantId, workload.academicYear.id))
      .map(normalizedAssessment)
      .map((definition) => [definition.id, definition]),
  );
  const role = context.authContext?.user?.role ?? "";
  const leadership = ["TENANT_ADMIN", "PRINCIPAL", "VICE_PRINCIPAL", "DEAN"].includes(role);
  const responsibilityScopes = workload.responsibilities.filter((item) =>
    role === "HOD"
      ? item.responsibilityType === "HOD"
      : item.responsibilityType === "PROGRAM_COORDINATOR",
  );
  const sheets = await repository.listSheetsForAcademicYear(tenantId, workload.academicYear.id);
  const scoped = [] as MarksSheetRecord[];
  for (const sheet of sheets) {
    if (input.campusId && sheet.campusId !== input.campusId) continue;
    if (input.status && sheet.status !== input.status) continue;
    if (leadership) {
      if (!workload.teacher.campusIds.includes(sheet.campusId)) continue;
      scoped.push(sheet);
      continue;
    }
    const legacySection =
      !sheet.classId && sheet.sectionId
        ? await store.get("academics_sections", tenantId, sheet.sectionId)
        : null;
    const classId = sheet.classId ?? (String(legacySection?.classId ?? "") || undefined);
    const academicClass = classId ? await store.get("academics_classes", tenantId, classId) : null;
    const allowed = responsibilityScopes.some(
      (scope) =>
        scope.campusId === sheet.campusId &&
        (!scope.classId || scope.classId === classId) &&
        (!scope.programId || String(academicClass?.programId ?? "") === scope.programId),
    );
    if (allowed) scoped.push(classId && !sheet.classId ? { ...sheet, classId } : sheet);
  }
  return {
    academicYear: workload.academicYear,
    items: scoped
      .filter((sheet) => definitions.has(sheet.assessmentId))
      .map((sheet) => {
        const assessment = definitions.get(sheet.assessmentId)!;
        const students = sheet.students.map((student) => {
          if (student.status !== "RECORDED" || !Number.isFinite(student.marks)) return student;
          const percentage =
            student.percentage ?? round((Number(student.marks) * 100) / assessment.maximumMarks, 2);
          const weightedScore =
            student.weightedScore ?? round((percentage * assessment.weightage) / 100, 2);
          const grade = assessment.gradeScale.find(
            (band) => percentage >= band.minimumPercentage && percentage <= band.maximumPercentage,
          );
          return {
            ...student,
            percentage,
            weightedScore,
            passed: student.passed ?? Number(student.marks) >= assessment.passMarks,
            ...(student.gradeCode || !grade
              ? {}
              : {
                  gradeCode: grade.code,
                  gradeLabel: grade.label,
                  ...(grade.gradePoint !== undefined ? { gradePoint: grade.gradePoint } : {}),
                }),
          };
        });
        const normalizedSheet = { ...sheet, students };
        const recorded = students.filter((student) => student.status === "RECORDED");
        const percentages = recorded
          .map((student) => student.percentage)
          .filter((percentage): percentage is number => percentage !== undefined);
        return {
          sheet: normalizedSheet,
          assessment,
          recorded: recorded.length,
          absent: students.filter((student) => student.status === "ABSENT").length,
          passed: recorded.filter((student) => student.passed === true).length,
          failed: recorded.filter((student) => student.passed === false).length,
          ...(percentages.length
            ? {
                averagePercentage: round(
                  percentages.reduce((sum, percentage) => sum + percentage, 0) / percentages.length,
                  2,
                ),
              }
            : {}),
        };
      }),
  };
}

export async function moderateMarksSheet(
  value: unknown,
  context: RequestContext,
  deps: AssessmentServiceDependencies = {},
) {
  requireMarksApprover(context);
  const input = validateMarksModerationInput(value);
  const repository = deps.repository ?? assessmentRepository();
  const tenantId = tenant(context);
  const existing = await repository.getSheet(tenantId, input.sheetId);
  if (!existing) throw new NotFoundError("marks sheet was not found");
  if (existing.version !== input.expectedVersion)
    throw new ConflictError("marks sheet version is stale");
  const queue = await getMarksModerationQueue(
    { academicYearId: existing.academicYearId, campusId: existing.campusId },
    context,
    deps,
  );
  if (!queue.items.some((item) => item.sheet.id === existing.id)) {
    throw new ForbiddenError("marks sheet is outside the assigned academic scope");
  }
  if (input.action === "LOCK" && existing.status !== "APPROVED") {
    throw new ConflictError("only approved marks can be locked");
  }
  if (input.action !== "LOCK" && existing.status !== "SUBMITTED") {
    throw new ConflictError("only submitted marks can be moderated");
  }
  const timestamp = (deps.now ?? (() => new Date()))().toISOString();
  const userId = actor(context);
  const status =
    input.action === "APPROVE"
      ? ("APPROVED" as const)
      : input.action === "RETURN"
        ? ("CHANGES_REQUESTED" as const)
        : ("LOCKED" as const);
  return repository.saveSheet(
    {
      ...existing,
      status,
      version: existing.version + 1,
      history: [
        ...(existing.history ?? []),
        {
          action: input.action,
          actorId: userId,
          ...(context.authContext?.user?.email
            ? { actorName: context.authContext.user.email }
            : {}),
          at: timestamp,
          version: existing.version + 1,
          ...(input.note ? { note: input.note } : {}),
        },
      ],
      updatedBy: userId,
      updatedAt: timestamp,
      ...(input.action === "LOCK"
        ? { lockedBy: userId, lockedAt: timestamp }
        : {
            moderatedBy: userId,
            moderatedAt: timestamp,
            ...(input.note ? { moderationNote: input.note } : {}),
          }),
    },
    existing.version,
  );
}
