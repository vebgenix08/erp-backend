import { ValidationError } from "@school-erp/errors";
import type {
  AssessmentDeliveryMode,
  AssessmentDefinitionStatus,
  AssessmentGradeBand,
  AssessmentKind,
  AssessmentRubricCriterion,
  AssessmentScoringMode,
  StudentMarkStatus,
} from "./assessments.model";

const object = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown, field: string) => {
  const result = typeof value === "string" ? value.trim() : "";
  if (!result) throw new ValidationError([{ field, message: `${field} is required` }]);
  return result;
};
const optionalText = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;
const date = (value: unknown, field: string) => {
  const result = text(value, field);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result) || Number.isNaN(Date.parse(`${result}T00:00:00.000Z`))) {
    throw new ValidationError([{ field, message: `${field} must be a valid YYYY-MM-DD date` }]);
  }
  return result;
};
const positive = (value: unknown, field: string) => {
  const result = Number(value);
  if (!Number.isFinite(result) || result <= 0) {
    throw new ValidationError([{ field, message: `${field} must be greater than zero` }]);
  }
  return result;
};
const nonNegative = (value: unknown, field: string) => {
  const result = Number(value);
  if (!Number.isFinite(result) || result < 0) {
    throw new ValidationError([{ field, message: `${field} must be zero or greater` }]);
  }
  return result;
};

function gradeScale(value: unknown): AssessmentGradeBand[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value))
    throw new ValidationError([{ field: "gradeScale", message: "gradeScale must be a list" }]);
  const codes = new Set<string>();
  const bands = value.map((item, index) => {
    const row = object(item);
    const code = text(row.code, `gradeScale.${index}.code`).toUpperCase();
    if (codes.has(code))
      throw new ValidationError([
        { field: `gradeScale.${index}.code`, message: "grade code must be unique" },
      ]);
    codes.add(code);
    const minimumPercentage = nonNegative(
      row.minimumPercentage,
      `gradeScale.${index}.minimumPercentage`,
    );
    const maximumPercentage = nonNegative(
      row.maximumPercentage,
      `gradeScale.${index}.maximumPercentage`,
    );
    if (minimumPercentage > maximumPercentage || maximumPercentage > 100) {
      throw new ValidationError([
        {
          field: `gradeScale.${index}`,
          message: "grade percentage range must be between 0 and 100",
        },
      ]);
    }
    const gradePoint =
      row.gradePoint === undefined || row.gradePoint === null || row.gradePoint === ""
        ? undefined
        : nonNegative(row.gradePoint, `gradeScale.${index}.gradePoint`);
    return {
      code,
      label: text(row.label, `gradeScale.${index}.label`),
      minimumPercentage,
      maximumPercentage,
      ...(gradePoint !== undefined ? { gradePoint } : {}),
    };
  });
  const ordered = [...bands].sort(
    (left, right) => left.minimumPercentage - right.minimumPercentage,
  );
  for (let index = 1; index < ordered.length; index += 1) {
    if (ordered[index]!.minimumPercentage <= ordered[index - 1]!.maximumPercentage) {
      throw new ValidationError([
        { field: "gradeScale", message: "grade percentage ranges must not overlap" },
      ]);
    }
  }
  return bands;
}

function rubricCriteria(value: unknown): AssessmentRubricCriterion[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value))
    throw new ValidationError([
      { field: "rubricCriteria", message: "rubricCriteria must be a list" },
    ]);
  const ids = new Set<string>();
  return value.map((item, index) => {
    const row = object(item);
    const id = text(row.id, `rubricCriteria.${index}.id`);
    if (ids.has(id))
      throw new ValidationError([
        { field: `rubricCriteria.${index}.id`, message: "criterion id must be unique" },
      ]);
    ids.add(id);
    return {
      id,
      name: text(row.name, `rubricCriteria.${index}.name`),
      ...(optionalText(row.description) ? { description: optionalText(row.description)! } : {}),
      maximumMarks: positive(row.maximumMarks, `rubricCriteria.${index}.maximumMarks`),
    };
  });
}

export function validateAssessmentDefinitionInput(value: unknown) {
  const input = object(value);
  let assessmentKind: AssessmentKind = "INSTITUTION_TEST";
  if (
    input.assessmentKind !== undefined &&
    input.assessmentKind !== null &&
    input.assessmentKind !== ""
  ) {
    if (
      !(<const>["EXAMINATION", "INSTITUTION_TEST"]).includes(input.assessmentKind as AssessmentKind)
    ) {
      throw new ValidationError([
        {
          field: "assessmentKind",
          message: "assessmentKind must be EXAMINATION or INSTITUTION_TEST",
        },
      ]);
    }
    assessmentKind = input.assessmentKind as AssessmentKind;
  }
  let deliveryMode: AssessmentDeliveryMode = "OFFLINE";
  if (
    input.deliveryMode !== undefined &&
    input.deliveryMode !== null &&
    input.deliveryMode !== ""
  ) {
    if (
      !(<const>["ONLINE", "OFFLINE", "EXTERNAL"]).includes(
        input.deliveryMode as AssessmentDeliveryMode,
      )
    ) {
      throw new ValidationError([
        {
          field: "deliveryMode",
          message: "deliveryMode must be ONLINE, OFFLINE or EXTERNAL",
        },
      ]);
    }
    deliveryMode = input.deliveryMode as AssessmentDeliveryMode;
  }
  const attendanceWindowStart = date(input.attendanceWindowStart, "attendanceWindowStart");
  const attendanceWindowEnd = date(input.attendanceWindowEnd, "attendanceWindowEnd");
  const assessmentDate = date(input.assessmentDate, "assessmentDate");
  if (attendanceWindowStart > attendanceWindowEnd || attendanceWindowEnd > assessmentDate) {
    throw new ValidationError([
      {
        field: "attendanceWindow",
        message: "attendance window must end on or before the assessment date",
      },
    ]);
  }
  const maximumMarks = positive(input.maximumMarks, "maximumMarks");
  const scoringMode: AssessmentScoringMode = input.scoringMode === "RUBRIC" ? "RUBRIC" : "MARKS";
  const criteria = rubricCriteria(input.rubricCriteria);
  if (scoringMode === "RUBRIC" && !criteria.length) {
    throw new ValidationError([
      { field: "rubricCriteria", message: "at least one rubric criterion is required" },
    ]);
  }
  const rubricMaximum = criteria.reduce((sum, criterion) => sum + criterion.maximumMarks, 0);
  if (scoringMode === "RUBRIC" && Math.abs(rubricMaximum - maximumMarks) > 0.001) {
    throw new ValidationError([
      {
        field: "rubricCriteria",
        message: `rubric criteria must total the configured maximum of ${maximumMarks}`,
      },
    ]);
  }
  const passMarks =
    input.passMarks === undefined || input.passMarks === null || input.passMarks === ""
      ? 0
      : nonNegative(input.passMarks, "passMarks");
  if (passMarks > maximumMarks)
    throw new ValidationError([
      { field: "passMarks", message: "passMarks cannot exceed maximumMarks" },
    ]);
  const weightage =
    input.weightage === undefined || input.weightage === null || input.weightage === ""
      ? 100
      : positive(input.weightage, "weightage");
  if (weightage > 100)
    throw new ValidationError([{ field: "weightage", message: "weightage cannot exceed 100" }]);
  const decimalPlaces =
    input.decimalPlaces === undefined
      ? 0
      : Math.trunc(nonNegative(input.decimalPlaces, "decimalPlaces"));
  if (decimalPlaces > 2)
    throw new ValidationError([
      { field: "decimalPlaces", message: "decimalPlaces must be 0, 1 or 2" },
    ]);
  return {
    ...(optionalText(input.id) ? { id: optionalText(input.id)! } : {}),
    campusId: text(input.campusId, "campusId"),
    academicYearId: text(input.academicYearId, "academicYearId"),
    ...(optionalText(input.classId) ? { classId: optionalText(input.classId)! } : {}),
    ...(optionalText(input.subjectOfferingId)
      ? { subjectOfferingId: optionalText(input.subjectOfferingId)! }
      : {}),
    name: text(input.name, "name"),
    assessmentKind,
    assessmentDate,
    attendanceWindowStart,
    attendanceWindowEnd,
    maximumMarks,
    passMarks,
    weightage,
    decimalPlaces,
    deliveryMode,
    scoringMode,
    commentsEnabled: input.commentsEnabled !== false,
    moderationRequired: input.moderationRequired !== false,
    gradeScale: gradeScale(input.gradeScale),
    rubricCriteria: criteria,
    sequence: Math.max(1, Math.trunc(positive(input.sequence, "sequence"))),
    ...(Number.isInteger(input.expectedVersion) && Number(input.expectedVersion) >= 1
      ? { expectedVersion: Number(input.expectedVersion) }
      : {}),
  };
}

export function validateAssessmentStatus(value: unknown) {
  const input = object(value);
  const status = input.status as AssessmentDefinitionStatus;
  if (!(["DRAFT", "OPEN", "CLOSED"] as const).includes(status)) {
    throw new ValidationError([
      { field: "status", message: "status must be DRAFT, OPEN or CLOSED" },
    ]);
  }
  return {
    id: text(input.id, "id"),
    status,
    expectedVersion: Math.trunc(positive(input.expectedVersion, "expectedVersion")),
  };
}

export function validateDeleteAssessmentDefinition(value: unknown) {
  const input = object(value);
  return {
    id: text(input.id, "id"),
    expectedVersion: Math.trunc(positive(input.expectedVersion, "expectedVersion")),
  };
}

export function validateTeacherMarksWorkspaceInput(value: unknown) {
  const input = object(value);
  return {
    ...(optionalText(input.academicYearId)
      ? { academicYearId: optionalText(input.academicYearId)! }
      : {}),
    ...(optionalText(input.campusId) ? { campusId: optionalText(input.campusId)! } : {}),
    ...(optionalText(input.subjectOfferingId)
      ? { subjectOfferingId: optionalText(input.subjectOfferingId)! }
      : {}),
    ...(optionalText(input.assessmentId)
      ? { assessmentId: optionalText(input.assessmentId)! }
      : {}),
    metadataOnly: input.metadataOnly === true,
  };
}

export function validateSaveTeacherMarksInput(value: unknown) {
  const input = object(value);
  if (!Array.isArray(input.students)) {
    throw new ValidationError([{ field: "students", message: "students is required" }]);
  }
  const seen = new Set<string>();
  const students = input.students.map((value, index) => {
    const row = object(value);
    const studentId = text(row.studentId, `students.${index}.studentId`);
    if (seen.has(studentId))
      throw new ValidationError([
        { field: `students.${index}.studentId`, message: "studentId must be unique" },
      ]);
    seen.add(studentId);
    const status = row.status as StudentMarkStatus;
    if (!(["NOT_RECORDED", "RECORDED", "ABSENT"] as const).includes(status)) {
      throw new ValidationError([
        { field: `students.${index}.status`, message: "invalid mark status" },
      ]);
    }
    const marks =
      row.marks === undefined || row.marks === null || row.marks === ""
        ? undefined
        : Number(row.marks);
    const comment = optionalText(row.comment);
    if (comment && comment.length > 1000)
      throw new ValidationError([
        { field: `students.${index}.comment`, message: "comment cannot exceed 1000 characters" },
      ]);
    const rubricScoreIds = new Set<string>();
    const rubricScores = Array.isArray(row.rubricScores)
      ? row.rubricScores.map((value, scoreIndex) => {
          const score = object(value);
          const criterionId = text(
            score.criterionId,
            `students.${index}.rubricScores.${scoreIndex}.criterionId`,
          );
          if (rubricScoreIds.has(criterionId)) {
            throw new ValidationError([
              {
                field: `students.${index}.rubricScores.${scoreIndex}.criterionId`,
                message: "criterionId must be unique for each student",
              },
            ]);
          }
          rubricScoreIds.add(criterionId);
          return {
            criterionId,
            score: nonNegative(score.score, `students.${index}.rubricScores.${scoreIndex}.score`),
          };
        })
      : [];
    if (
      status === "RECORDED" &&
      (!Number.isFinite(marks) || Number(marks) < 0) &&
      !rubricScores.length
    ) {
      throw new ValidationError([
        {
          field: `students.${index}.marks`,
          message: "marks or rubric scores are required when status is RECORDED",
        },
      ]);
    }
    return {
      studentId,
      status,
      ...(marks !== undefined ? { marks } : {}),
      ...(comment ? { comment } : {}),
      ...(rubricScores.length ? { rubricScores } : {}),
    };
  });
  return {
    academicYearId: text(input.academicYearId, "academicYearId"),
    subjectOfferingId: text(input.subjectOfferingId, "subjectOfferingId"),
    assessmentId: text(input.assessmentId, "assessmentId"),
    submit: input.submit === true,
    students,
    ...(Number.isInteger(input.expectedVersion) && Number(input.expectedVersion) >= 1
      ? { expectedVersion: Number(input.expectedVersion) }
      : {}),
  };
}

export function validateMarksModerationInput(value: unknown) {
  const input = object(value);
  const action = input.action;
  if (!(action === "APPROVE" || action === "RETURN" || action === "LOCK")) {
    throw new ValidationError([
      { field: "action", message: "action must be APPROVE, RETURN or LOCK" },
    ]);
  }
  const note = optionalText(input.note);
  if (action === "RETURN" && !note)
    throw new ValidationError([
      { field: "note", message: "a moderation note is required when returning marks" },
    ]);
  if (note && note.length > 1000)
    throw new ValidationError([{ field: "note", message: "note cannot exceed 1000 characters" }]);
  return {
    sheetId: text(input.sheetId, "sheetId"),
    action,
    ...(note ? { note } : {}),
    expectedVersion: Math.trunc(positive(input.expectedVersion, "expectedVersion")),
  } as const;
}

export function validateMarksModerationQueueInput(value: unknown) {
  const input = object(value);
  const status = optionalText(input.status);
  if (
    status &&
    !("DRAFT,SUBMITTED,CHANGES_REQUESTED,APPROVED,LOCKED".split(",") as string[]).includes(status)
  ) {
    throw new ValidationError([{ field: "status", message: "invalid marks sheet status" }]);
  }
  return {
    ...(optionalText(input.academicYearId)
      ? { academicYearId: optionalText(input.academicYearId)! }
      : {}),
    ...(optionalText(input.campusId) ? { campusId: optionalText(input.campusId)! } : {}),
    ...(status ? { status } : {}),
  };
}
