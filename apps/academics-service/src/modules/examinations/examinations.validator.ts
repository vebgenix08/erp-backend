import { ValidationError } from "@school-erp/errors";
import type {
  ExaminationEventAction,
  ExaminationEventStatus,
  ExaminationEventType,
  ExaminationMode,
  ExaminationPaperRecord,
} from "./examinations.model";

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
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(result);
  if (!match) throw new ValidationError([{ field, message: `${field} must be YYYY-MM-DD` }]);
  const normalized = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
    .toISOString()
    .slice(0, 10);
  if (normalized !== result)
    throw new ValidationError([{ field, message: `${field} must be a real calendar date` }]);
  return result;
};
const oneOf = <Value extends string>(value: unknown, field: string, values: readonly Value[]) => {
  if (typeof value !== "string" || !values.includes(value as Value)) {
    throw new ValidationError([{ field, message: `${field} is invalid` }]);
  }
  return value as Value;
};
const positiveInteger = (value: unknown, field: string, maximum: number) => {
  const result = Number(value);
  if (!Number.isInteger(result) || result < 1 || result > maximum) {
    throw new ValidationError([
      { field, message: `${field} must be a whole number between 1 and ${maximum}` },
    ]);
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

function paper(value: unknown, index: number): ExaminationPaperRecord {
  const row = object(value);
  const field = `papers.${index}`;
  const startTime = text(row.startTime, `${field}.startTime`);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) {
    throw new ValidationError([
      { field: `${field}.startTime`, message: "startTime must use 24-hour HH:mm format" },
    ]);
  }
  const maximumMarks = nonNegative(row.maximumMarks, `${field}.maximumMarks`);
  if (maximumMarks <= 0)
    throw new ValidationError([
      { field: `${field}.maximumMarks`, message: "maximumMarks must be greater than zero" },
    ]);
  const passingMarks = nonNegative(row.passingMarks, `${field}.passingMarks`);
  if (passingMarks > maximumMarks)
    throw new ValidationError([
      { field: `${field}.passingMarks`, message: "passingMarks cannot exceed maximumMarks" },
    ]);
  return {
    id: optionalText(row.id) ?? `paper-${index + 1}`,
    subjectOfferingId: text(row.subjectOfferingId, `${field}.subjectOfferingId`),
    ...(optionalText(row.schemeComponentId)
      ? { schemeComponentId: optionalText(row.schemeComponentId)! }
      : {}),
    ...(optionalText(row.examinationSchemeId)
      ? { examinationSchemeId: optionalText(row.examinationSchemeId)! }
      : {}),
    examDate: date(row.examDate, `${field}.examDate`),
    startTime,
    durationMinutes: positiveInteger(row.durationMinutes, `${field}.durationMinutes`, 1440),
    maximumMarks,
    passingMarks,
  };
}

export function validateSaveExaminationEvent(value: unknown) {
  const input = object(value);
  const eventType = oneOf(input.eventType, "eventType", [
    "INSTITUTION",
    "BOARD",
    "UNIVERSITY",
    "OTHER",
  ] as const) as ExaminationEventType;
  const mode = oneOf(input.mode, "mode", [
    "ON_CAMPUS",
    "ONLINE",
    "EXTERNAL",
  ] as const) as ExaminationMode;
  const startDate = date(input.startDate, "startDate");
  const endDate = date(input.endDate, "endDate");
  if (endDate < startDate)
    throw new ValidationError([
      { field: "endDate", message: "endDate cannot be before startDate" },
    ]);
  const attendanceFrom = input.attendanceFrom
    ? date(input.attendanceFrom, "attendanceFrom")
    : undefined;
  const attendanceTo = input.attendanceTo ? date(input.attendanceTo, "attendanceTo") : undefined;
  if (
    Boolean(attendanceFrom) !== Boolean(attendanceTo) ||
    (attendanceFrom && attendanceTo && attendanceFrom > attendanceTo)
  )
    throw new ValidationError([
      {
        field: "attendanceTo",
        message: "Choose both teaching dates, with the end on or after the start.",
      },
    ]);
  const programIds = Array.isArray(input.programIds)
    ? input.programIds.map((id, index) => text(id, `programIds.${index}`))
    : [];
  const classIds = Array.isArray(input.classIds)
    ? input.classIds.map((id, index) => text(id, `classIds.${index}`))
    : [];
  if (new Set(programIds).size !== programIds.length)
    throw new ValidationError([
      { field: "programIds", message: "programIds cannot contain duplicates" },
    ]);
  if (new Set(classIds).size !== classIds.length)
    throw new ValidationError([
      { field: "classIds", message: "classIds cannot contain duplicates" },
    ]);
  if (programIds.length === 0 && classIds.length === 0)
    throw new ValidationError([
      { field: "programIds", message: "select at least one programme or class" },
    ]);
  const papers = Array.isArray(input.papers) ? input.papers.map(paper) : [];
  if (papers.length > 1000)
    throw new ValidationError([{ field: "papers", message: "an event cannot exceed 1000 papers" }]);
  const paperIds = new Set<string>();
  const offeringComponents = new Set<string>();
  for (const item of papers) {
    if (paperIds.has(item.id))
      throw new ValidationError([{ field: "papers", message: "paper ids must be unique" }]);
    const offeringComponent = `${item.subjectOfferingId}:${item.schemeComponentId ?? "UNMAPPED"}`;
    if (offeringComponents.has(offeringComponent))
      throw new ValidationError([
        {
          field: "papers",
          message: "a subject offering can appear once per result component in an event",
        },
      ]);
    paperIds.add(item.id);
    offeringComponents.add(offeringComponent);
    if (item.examDate < startDate || item.examDate > endDate)
      throw new ValidationError([
        { field: "papers", message: "each paper date must fall inside the event date range" },
      ]);
  }
  return {
    ...(optionalText(input.id) ? { id: optionalText(input.id)! } : {}),
    campusId: text(input.campusId, "campusId"),
    academicYearId: text(input.academicYearId, "academicYearId"),
    programIds,
    classIds,
    name: text(input.name, "name"),
    eventType,
    mode,
    ...(optionalText(input.examinationSchemeId)
      ? { examinationSchemeId: optionalText(input.examinationSchemeId)! }
      : {}),
    startDate,
    endDate,
    ...(attendanceFrom && attendanceTo ? { attendanceFrom, attendanceTo } : {}),
    papers,
    ...(input.expectedVersion === undefined
      ? {}
      : { expectedVersion: positiveInteger(input.expectedVersion, "expectedVersion", 2147483647) }),
  };
}

export function validateExaminationEventPage(value: unknown) {
  const input = object(value);
  const page = input.page === undefined ? 1 : positiveInteger(input.page, "page", 2147483647);
  const pageSize =
    input.pageSize === undefined ? 25 : positiveInteger(input.pageSize, "pageSize", 100);
  const status = input.status
    ? (oneOf(input.status, "status", [
        "DRAFT",
        "PLANNED",
        "VALIDATED",
        "PUBLISHED",
        "IN_PROGRESS",
        "EVALUATION_PENDING",
        "RESULTS_APPROVED",
        "RESULTS_PUBLISHED",
        "CLOSED",
        "ARCHIVED",
        "CANCELLED",
      ] as const) as ExaminationEventStatus)
    : undefined;
  const eventType = input.eventType
    ? (oneOf(input.eventType, "eventType", [
        "INSTITUTION",
        "BOARD",
        "UNIVERSITY",
        "OTHER",
      ] as const) as ExaminationEventType)
    : undefined;
  const mode = input.mode
    ? (oneOf(input.mode, "mode", ["ON_CAMPUS", "ONLINE", "EXTERNAL"] as const) as ExaminationMode)
    : undefined;
  const dateFrom = optionalText(input.dateFrom) ? date(input.dateFrom, "dateFrom") : undefined;
  const dateTo = optionalText(input.dateTo) ? date(input.dateTo, "dateTo") : undefined;
  if (dateFrom && dateTo && dateFrom > dateTo) {
    throw new ValidationError([{ field: "dateTo", message: "dateTo cannot be before dateFrom" }]);
  }
  return {
    ...(optionalText(input.campusId) ? { campusId: optionalText(input.campusId)! } : {}),
    ...(optionalText(input.academicYearId)
      ? { academicYearId: optionalText(input.academicYearId)! }
      : {}),
    ...(status ? { status } : {}),
    ...(eventType ? { eventType } : {}),
    ...(mode ? { mode } : {}),
    ...(optionalText(input.classId) ? { classId: optionalText(input.classId)! } : {}),
    ...(optionalText(input.sectionId) ? { sectionId: optionalText(input.sectionId)! } : {}),
    ...(dateFrom ? { dateFrom } : {}),
    ...(dateTo ? { dateTo } : {}),
    ...(optionalText(input.search) ? { search: optionalText(input.search)! } : {}),
    page,
    pageSize,
  };
}

export function validateExaminationEventAction(value: unknown) {
  const input = object(value);
  return {
    id: text(input.id, "id"),
    action: oneOf(input.action, "action", [
      "PLAN",
      "VALIDATE",
      "PUBLISH",
      "START",
      "COMPLETE_CONDUCT",
      "CANCEL",
    ] as const) as ExaminationEventAction,
    ...(optionalText(input.reason) ? { reason: optionalText(input.reason)! } : {}),
    expectedVersion: positiveInteger(input.expectedVersion, "expectedVersion", 2147483647),
  };
}
