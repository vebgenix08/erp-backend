import { ValidationError } from "@school-erp/errors";
import type {
  CorrectTeacherAttendanceInput,
  SaveTeacherAttendanceInput,
  CreateTeacherAttendanceSessionInput,
  StudentAttendanceStatus,
  TeacherAttendanceWorkspaceInput,
} from "./attendance.model";

const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function date(value: unknown, field: string) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!datePattern.test(normalized) || Number.isNaN(Date.parse(`${normalized}T00:00:00.000Z`))) {
    throw new ValidationError([{ field, message: `${field} must be a valid YYYY-MM-DD date` }]);
  }
  return normalized;
}

function optionalId(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function validateCreateTeacherAttendanceSessionInput(
  value: unknown,
): CreateTeacherAttendanceSessionInput {
  const input =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const base = validateTeacherAttendanceWorkspaceInput(input);
  const academicYearId = optionalId(input.academicYearId);
  const campusId = optionalId(input.campusId);
  const subjectOfferingId = optionalId(input.subjectOfferingId);
  const startTime = typeof input.startTime === "string" ? input.startTime.trim() : "";
  const endTime = typeof input.endTime === "string" ? input.endTime.trim() : "";
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  const issues: Array<{ field: string; message: string }> = [];
  if (!academicYearId)
    issues.push({ field: "academicYearId", message: "academicYearId is required" });
  if (!campusId) issues.push({ field: "campusId", message: "campusId is required" });
  if (!subjectOfferingId)
    issues.push({ field: "subjectOfferingId", message: "subjectOfferingId is required" });
  if (!timePattern.test(startTime))
    issues.push({ field: "startTime", message: "startTime must use 24-hour HH:mm format" });
  if (!timePattern.test(endTime))
    issues.push({ field: "endTime", message: "endTime must use 24-hour HH:mm format" });
  if (timePattern.test(startTime) && timePattern.test(endTime) && startTime >= endTime)
    issues.push({ field: "endTime", message: "endTime must be later than startTime" });
  if (reason.length < 3 || reason.length > 240)
    issues.push({ field: "reason", message: "reason must contain 3 to 240 characters" });
  if (issues.length) throw new ValidationError(issues);
  return {
    ...base,
    academicYearId: academicYearId!,
    campusId: campusId!,
    subjectOfferingId: subjectOfferingId!,
    startTime,
    endTime,
    reason,
  };
}

export function validateTeacherAttendanceWorkspaceInput(
  value: unknown,
): TeacherAttendanceWorkspaceInput {
  const input =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const academicYearId = optionalId(input.academicYearId);
  const campusId = optionalId(input.campusId);
  const lessonId = optionalId(input.lessonId);
  return {
    date: date(input.date, "date"),
    ...(academicYearId ? { academicYearId } : {}),
    ...(campusId ? { campusId } : {}),
    ...(lessonId ? { lessonId } : {}),
  };
}

export function validateSaveTeacherAttendanceInput(value: unknown): SaveTeacherAttendanceInput {
  const input =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const base = validateTeacherAttendanceWorkspaceInput(input);
  const lessonId = optionalId(input.lessonId);
  if (!lessonId)
    throw new ValidationError([{ field: "lessonId", message: "lessonId is required" }]);
  if (!Array.isArray(input.students)) {
    throw new ValidationError([{ field: "students", message: "students is required" }]);
  }
  const submit = input.submit === true;
  const seen = new Set<string>();
  const students = input.students.map((value, index) => {
    const row =
      value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    const studentId = optionalId(row.studentId);
    const status = row.status as StudentAttendanceStatus;
    if (!studentId)
      throw new ValidationError([
        { field: `students.${index}.studentId`, message: "studentId is required" },
      ]);
    if (seen.has(studentId))
      throw new ValidationError([
        { field: `students.${index}.studentId`, message: "studentId must be unique" },
      ]);
    if (status !== "PRESENT" && status !== "ABSENT" && status !== "UNMARKED") {
      throw new ValidationError([
        {
          field: `students.${index}.status`,
          message: "status must be PRESENT, ABSENT, or UNMARKED",
        },
      ]);
    }
    if (submit && status === "UNMARKED") {
      throw new ValidationError([
        {
          field: `students.${index}.status`,
          message: "every student must be marked Present or Absent before submission",
        },
      ]);
    }
    seen.add(studentId);
    return { studentId, status };
  });
  return {
    ...base,
    lessonId,
    submit,
    students,
    ...(Number.isInteger(input.expectedVersion) && Number(input.expectedVersion) >= 1
      ? { expectedVersion: Number(input.expectedVersion) }
      : {}),
  };
}

export function validateCorrectTeacherAttendanceInput(
  value: unknown,
): CorrectTeacherAttendanceInput {
  const input =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const base = validateTeacherAttendanceWorkspaceInput(input);
  const lessonId = optionalId(input.lessonId);
  const expectedVersion = input.expectedVersion;
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  const issues: Array<{ field: string; message: string }> = [];
  if (!lessonId) issues.push({ field: "lessonId", message: "lessonId is required" });
  if (!Number.isInteger(expectedVersion) || Number(expectedVersion) < 1) {
    issues.push({ field: "expectedVersion", message: "expectedVersion is required" });
  }
  if (reason.length < 3 || reason.length > 500) {
    issues.push({ field: "reason", message: "reason must contain 3 to 500 characters" });
  }
  if (!Array.isArray(input.students)) {
    issues.push({ field: "students", message: "students is required" });
    throw new ValidationError(issues);
  }

  const seen = new Set<string>();
  const students = input.students.map((value, index) => {
    const row =
      value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    const studentId = optionalId(row.studentId);
    const status = row.status;
    if (!studentId) {
      issues.push({ field: `students.${index}.studentId`, message: "studentId is required" });
    } else if (seen.has(studentId)) {
      issues.push({ field: `students.${index}.studentId`, message: "studentId must be unique" });
    } else {
      seen.add(studentId);
    }
    if (status !== "PRESENT" && status !== "ABSENT") {
      issues.push({
        field: `students.${index}.status`,
        message: "corrected status must be PRESENT or ABSENT",
      });
    }
    return {
      studentId: studentId ?? "",
      status: status === "ABSENT" ? ("ABSENT" as const) : ("PRESENT" as const),
    };
  });
  if (issues.length) throw new ValidationError(issues);
  return {
    ...base,
    lessonId: lessonId!,
    expectedVersion: Number(expectedVersion),
    reason,
    students,
  };
}
