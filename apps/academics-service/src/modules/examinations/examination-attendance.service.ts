import type { RequestContext } from "@school-erp/api";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@school-erp/errors";
import {
  planningStore,
  type PlanningDocument,
  type PlanningStore,
} from "../planning-store/planning-store.repository";
import {
  planningReferenceReader,
  type PlanningReferenceReader,
} from "../planning-store/planning-reference.repository";
import {
  PlanningExaminationRepository,
  type ExaminationRepository,
} from "./examinations.repository";
import type {
  ExaminationAttendanceBatchResult,
  ExaminationAttendanceHistoryEntry,
  ExaminationAttendanceRecord,
  ExaminationAttendanceStatus,
  ExaminationAttendanceWorkspace,
} from "./examination-attendance.model";
import { paperCandidateFilter, paperCandidateIds } from "./examination-candidate-scope";

export interface ExaminationAttendanceDependencies {
  store?: PlanningStore;
  events?: ExaminationRepository;
  references?: PlanningReferenceReader;
  now?: () => Date;
}

const attendanceStatuses: readonly ExaminationAttendanceStatus[] = [
  "PRESENT",
  "ABSENT",
  "LATE",
  "EXEMPT",
  "MALPRACTICE",
  "INTERRUPTED",
];

const fromDocument = <T>(document: PlanningDocument): T => {
  const { _id: _ignored, ...record } = document;
  return structuredClone(record) as T;
};

function object(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ValidationError([{ field: "input", message: "input must be an object" }]);
  return value as Record<string, unknown>;
}

function tenant(context: RequestContext) {
  const value = context.tenantContext?.tenantId?.trim();
  if (!value) throw new ValidationError([{ field: "tenantId", message: "tenant is required" }]);
  return value;
}

function actor(context: RequestContext) {
  const value = context.authContext?.user?.id?.trim();
  if (!value) throw new ForbiddenError("authenticated user is required");
  return value;
}

function isManager(context: RequestContext) {
  const user = context.authContext?.user;
  return Boolean(
    user &&
      (["TENANT_ADMIN", "ADMIN"].includes(user.role ?? "") ||
        user.permissions.includes("academics.examination.manage")),
  );
}

function campusAllowed(context: RequestContext, campusId: string) {
  if (isManager(context)) return true;
  return (context.authContext?.user?.scopes ?? []).some(
    ({ scope }) => scope.scopeType === "TENANT" || scope.campusIds?.includes(campusId),
  );
}

function requireRead(context: RequestContext) {
  const user = context.authContext?.user;
  if (
    !user ||
    (!isManager(context) &&
      !user.permissions.some((permission) =>
        ["academics.examination.read", "academics.examination.conduct"].includes(permission),
      ))
  )
    throw new ForbiddenError("permission academics.examination.read is required");
}

function positiveInteger(value: unknown, field: string, maximum: number, fallback?: number) {
  const result = value === undefined && fallback !== undefined ? fallback : Number(value);
  if (!Number.isInteger(result) || result < 1 || result > maximum)
    throw new ValidationError([
      { field, message: `${field} must be a whole number from 1 to ${maximum}` },
    ]);
  return result;
}

function requiredText(value: unknown, field: string) {
  if (typeof value !== "string" || !value.trim())
    throw new ValidationError([{ field, message: `${field} is required` }]);
  return value.trim();
}

function optionalText(value: unknown, field: string, maximum: number) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.trim().length > maximum)
    throw new ValidationError([
      { field, message: `${field} must be at most ${maximum} characters` },
    ]);
  return value.trim() || undefined;
}

async function eventAndPaper(
  eventId: string,
  paperId: string,
  context: RequestContext,
  dependencies: ExaminationAttendanceDependencies,
) {
  const event = await (
    dependencies.events ?? new PlanningExaminationRepository(dependencies.store)
  ).get(tenant(context), eventId);
  if (!event) throw new NotFoundError("examination event was not found");
  if (!campusAllowed(context, event.campusId))
    throw new ForbiddenError("examination event is outside the user's campus scope");
  const paper = event.papers.find((row) => row.id === paperId);
  if (!paper) throw new NotFoundError("examination paper was not found");
  const store = dependencies.store ?? planningStore();
  const roster = await store.get("examination_rosters", event.tenantId, `exam_roster_${event.id}`);
  if (!roster || !["FROZEN", "AMENDED"].includes(String(roster.status)))
    throw new ConflictError("freeze the candidate roster before recording examination attendance");
  return { event, paper, roster, store };
}

async function assignedEmployeeId(
  context: RequestContext,
  tenantId: string,
  references: PlanningReferenceReader,
) {
  const principalId = context.authContext?.user?.id;
  if (!principalId) return undefined;
  const employee = await references.getEmployeeByPrincipal(tenantId, principalId);
  return typeof employee?.id === "string" ? employee.id : undefined;
}

async function canMarkAttendance(
  context: RequestContext,
  eventId: string,
  paperId: string,
  tenantId: string,
  store: PlanningStore,
  references: PlanningReferenceReader,
) {
  if (isManager(context)) return true;
  const user = context.authContext?.user;
  if (!user?.permissions.includes("academics.examination.conduct")) return false;
  const employeeId = await assignedEmployeeId(context, tenantId, references);
  if (!employeeId) return false;
  const logistics = await store.get(
    "examination_logistics",
    tenantId,
    `exam_logistics_${eventId}_${paperId}`,
  );
  return (
    Array.isArray(logistics?.invigilatorEmployeeIds) &&
    logistics.invigilatorEmployeeIds.includes(employeeId)
  );
}

function validateEntry(value: unknown, index: number, durationMinutes: number) {
  const input = object(value);
  const field = `entries.${index}`;
  const candidateId = requiredText(input.candidateId, `${field}.candidateId`);
  if (
    typeof input.status !== "string" ||
    !attendanceStatuses.includes(input.status as ExaminationAttendanceStatus)
  )
    throw new ValidationError([
      { field: `${field}.status`, message: "select a valid examination attendance status" },
    ]);
  const status = input.status as ExaminationAttendanceStatus;
  const lateMinutes =
    input.lateMinutes === undefined || input.lateMinutes === null || input.lateMinutes === ""
      ? undefined
      : positiveInteger(input.lateMinutes, `${field}.lateMinutes`, durationMinutes);
  if (status === "LATE" && lateMinutes === undefined)
    throw new ValidationError([
      {
        field: `${field}.lateMinutes`,
        message: "enter how many minutes late the candidate arrived",
      },
    ]);
  if (status !== "LATE" && lateMinutes !== undefined)
    throw new ValidationError([
      {
        field: `${field}.lateMinutes`,
        message: "late minutes only apply to candidates marked late",
      },
    ]);
  const note = optionalText(input.note, `${field}.note`, 1000);
  if (["EXEMPT", "MALPRACTICE", "INTERRUPTED"].includes(status) && !note)
    throw new ValidationError([
      {
        field: `${field}.note`,
        message: "add a note for exempt, malpractice or interrupted attendance",
      },
    ]);
  const correctionReason = optionalText(input.correctionReason, `${field}.correctionReason`, 500);
  const expectedVersion = Number(input.expectedVersion);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0)
    throw new ValidationError([
      {
        field: `${field}.expectedVersion`,
        message: "expectedVersion must be 0 for a new entry or the current version",
      },
    ]);
  return {
    candidateId,
    status,
    ...(lateMinutes === undefined ? {} : { lateMinutes }),
    ...(note ? { note } : {}),
    correctionReason,
    expectedVersion,
  };
}

function pageData<T>(items: T[], page: number, pageSize: number, total: number) {
  return { items, page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function getExaminationAttendanceWorkspace(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationAttendanceDependencies = {},
): Promise<ExaminationAttendanceWorkspace> {
  requireRead(context);
  const input = object(value);
  const eventId = requiredText(input.eventId, "eventId");
  const paperId = requiredText(input.paperId, "paperId");
  const page = positiveInteger(input.page, "page", 1_000_000, 1);
  const pageSize = positiveInteger(input.pageSize, "pageSize", 100, 50);
  const classId = optionalText(input.classId, "classId", 100);
  const search = optionalText(input.search, "search", 100);
  const { event, paper, store } = await eventAndPaper(eventId, paperId, context, dependencies);
  const tenantId = tenant(context);
  const expectedScope = { campusId: event.campusId, academicYearId: event.academicYearId };
  const paperScope = await paperCandidateFilter(store, tenantId, paper, expectedScope);
  const candidateFilter: Record<string, unknown> = {
    eventId,
    status: "ACTIVE",
    ...paperScope,
    ...(classId ? { classId } : {}),
    ...(search
      ? {
          $or: ["studentName", "admissionNumber", "registrationNumber", "rollNumber"].map(
            (field) => ({
              [field]: { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" },
            }),
          ),
        }
      : {}),
  };
  const candidatesResult = await store.listPage(
    "examination_candidates",
    tenantId,
    candidateFilter,
    {
      skip: (page - 1) * pageSize,
      limit: pageSize,
      sort: { classId: 1, rollNumber: 1, admissionNumber: 1 },
    },
  );
  const candidateIds = candidatesResult.items.map((row) => row.id);
  const [attendanceResult, logistics] = await Promise.all([
    candidateIds.length
      ? store.listPage(
          "examination_attendance",
          tenantId,
          { eventId, paperId, candidateId: { $in: candidateIds } },
          { skip: 0, limit: pageSize, sort: { candidateId: 1 } },
        )
      : Promise.resolve({ items: [], total: 0 }),
    store.get("examination_logistics", tenantId, `exam_logistics_${eventId}_${paperId}`),
  ]);
  const seatingGeneration =
    typeof logistics?.seatingGeneration === "string" ? logistics.seatingGeneration : undefined;
  const seatResult =
    candidateIds.length && seatingGeneration
      ? await store.listPage(
          "examination_seats",
          tenantId,
          { eventId, paperId, generation: seatingGeneration, candidateId: { $in: candidateIds } },
          { skip: 0, limit: pageSize, sort: { candidateId: 1 } },
        )
      : { items: [], total: 0 };
  const attendanceByCandidate = new Map(
    attendanceResult.items.map((row) => [
      String(row.candidateId),
      fromDocument<ExaminationAttendanceRecord>(row),
    ]),
  );
  const seatByCandidate = new Map(seatResult.items.map((row) => [String(row.candidateId), row]));
  const items = candidatesResult.items.map((row) => {
    const candidate = fromDocument<Record<string, unknown>>(row);
    const seat = seatByCandidate.get(String(row.id));
    const attendance = attendanceByCandidate.get(String(row.id));
    return {
      id: String(candidate.id),
      studentId: String(candidate.studentId),
      studentName: String(candidate.studentName),
      admissionNumber: String(candidate.admissionNumber),
      registrationNumber: String(candidate.registrationNumber),
      classId: String(candidate.classId),
      ...(typeof candidate.sectionId === "string" ? { sectionId: candidate.sectionId } : {}),
      ...(typeof candidate.rollNumber === "string" ? { rollNumber: candidate.rollNumber } : {}),
      ...(typeof seat?.roomCode === "string" ? { roomCode: seat.roomCode } : {}),
      ...(typeof seat?.seatLabel === "string" ? { seatLabel: seat.seatLabel } : {}),
      ...(attendance ? { attendance } : { attendance: null }),
    };
  });
  const scopedCandidates = await paperCandidateIds(store, tenantId, eventId, paper, expectedScope);
  const statusRows = scopedCandidates.candidateIds.length
    ? await store.listPage(
        "examination_attendance",
        tenantId,
        { eventId, paperId, candidateId: { $in: scopedCandidates.candidateIds } },
        { skip: 0, limit: scopedCandidates.candidateIds.length, sort: { candidateId: 1 } },
      )
    : { items: [], total: 0 };
  const counts = attendanceStatuses.map((status) => ({
    status,
    count: statusRows.items.filter((row) => row.status === status).length,
  }));
  const recordedCount = counts.reduce((sum, item) => sum + item.count, 0);
  const candidateCount = scopedCandidates.candidateCount;
  const references = dependencies.references ?? planningReferenceReader();
  const canMark =
    event.status === "IN_PROGRESS" &&
    (await canMarkAttendance(context, eventId, paperId, tenantId, store, references));
  return {
    eventId,
    paperId,
    eventStatus: event.status,
    canMark,
    candidates: pageData(items, page, pageSize, candidatesResult.total),
    summary: {
      candidateCount,
      recordedCount,
      pendingCount: Math.max(0, candidateCount - recordedCount),
      counts,
    },
  };
}

export async function saveExaminationAttendance(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationAttendanceDependencies = {},
): Promise<ExaminationAttendanceBatchResult> {
  const input = object(value);
  const eventId = requiredText(input.eventId, "eventId");
  const paperId = requiredText(input.paperId, "paperId");
  if (!Array.isArray(input.entries) || input.entries.length < 1 || input.entries.length > 100)
    throw new ValidationError([
      { field: "entries", message: "save between 1 and 100 attendance rows at a time" },
    ]);
  const entries = input.entries.map((entry, index) => validateEntry(entry, index, 1_000_000));
  if (new Set(entries.map((entry) => entry.candidateId)).size !== entries.length)
    throw new ValidationError([
      { field: "entries", message: "a candidate can appear only once in a save batch" },
    ]);
  const { event, paper, store } = await eventAndPaper(eventId, paperId, context, dependencies);
  if (event.status !== "IN_PROGRESS")
    throw new ConflictError(
      "exam attendance can be recorded only while the examination is in progress",
    );
  const tenantId = tenant(context);
  const references = dependencies.references ?? planningReferenceReader();
  if (!(await canMarkAttendance(context, eventId, paperId, tenantId, store, references)))
    throw new ForbiddenError(
      "only an assigned invigilator or examination manager can record this paper's attendance",
    );
  const paperScope = await paperCandidateFilter(store, tenantId, paper, {
    campusId: event.campusId,
    academicYearId: event.academicYearId,
  });
  const candidateResult = await store.listPage(
    "examination_candidates",
    tenantId,
    {
      eventId,
      status: "ACTIVE",
      ...paperScope,
      id: { $in: entries.map((entry) => entry.candidateId) },
    },
    { skip: 0, limit: entries.length, sort: { id: 1 } },
  );
  const candidates = new Map(candidateResult.items.map((row) => [row.id, row]));
  const existingResult = await store.listPage(
    "examination_attendance",
    tenantId,
    { eventId, paperId, candidateId: { $in: entries.map((entry) => entry.candidateId) } },
    { skip: 0, limit: entries.length, sort: { candidateId: 1 } },
  );
  const existingByCandidate = new Map(
    existingResult.items.map((row) => [
      String(row.candidateId),
      fromDocument<ExaminationAttendanceRecord>(row),
    ]),
  );
  const actorId = actor(context);
  const now = (dependencies.now ?? (() => new Date()))().toISOString();
  const results = await Promise.all(
    entries.map(async (entry) => {
      const candidate = candidates.get(entry.candidateId);
      if (!candidate)
        return {
          candidateId: entry.candidateId,
          saved: false,
          message: "candidate is not active on this examination roster",
        };
      const current = existingByCandidate.get(entry.candidateId);
      if (
        (!current && entry.expectedVersion !== 0) ||
        (current && current.version !== entry.expectedVersion)
      )
        return {
          candidateId: entry.candidateId,
          saved: false,
          message: "attendance changed; reload this row and try again",
        };
      if (entry.status === "LATE" && (entry.lateMinutes ?? 0) > paper.durationMinutes)
        return {
          candidateId: entry.candidateId,
          saved: false,
          message: "late minutes cannot exceed the paper duration",
        };
      const changed =
        current &&
        (current.status !== entry.status ||
          current.lateMinutes !== entry.lateMinutes ||
          (current.note ?? "") !== (entry.note ?? ""));
      if (changed && !entry.correctionReason)
        return {
          candidateId: entry.candidateId,
          saved: false,
          message: "add a reason before correcting a saved attendance row",
        };
      if (current && !changed)
        return { candidateId: entry.candidateId, saved: true, attendance: current };
      const version = (current?.version ?? 0) + 1;
      const historyEntry: ExaminationAttendanceHistoryEntry = {
        version,
        action: current ? "CORRECTED" : "MARKED",
        ...(current ? { previousStatus: current.status } : {}),
        status: entry.status,
        actorId,
        occurredAt: now,
        ...(current && entry.correctionReason ? { reason: entry.correctionReason } : {}),
      };
      const record: ExaminationAttendanceRecord = {
        id: `exam_attendance_${eventId}_${paperId}_${entry.candidateId}`,
        tenantId,
        eventId,
        paperId,
        candidateId: entry.candidateId,
        studentId: String(candidate.studentId),
        status: entry.status,
        ...(entry.lateMinutes === undefined ? {} : { lateMinutes: entry.lateMinutes }),
        ...(entry.note ? { note: entry.note } : {}),
        version,
        history: [...(current?.history ?? []), historyEntry],
        createdBy: current?.createdBy ?? actorId,
        createdAt: current?.createdAt ?? now,
        updatedBy: actorId,
        updatedAt: now,
      };
      try {
        const saved = current
          ? await store.replace("examination_attendance", tenantId, current.id, current.version, {
              ...record,
              _id: record.id,
            })
          : await store.insert("examination_attendance", tenantId, { ...record, _id: record.id });
        if (!saved)
          return {
            candidateId: entry.candidateId,
            saved: false,
            message: "attendance changed; reload this row and try again",
          };
        return {
          candidateId: entry.candidateId,
          saved: true,
          attendance: fromDocument<ExaminationAttendanceRecord>(saved),
        };
      } catch {
        return {
          candidateId: entry.candidateId,
          saved: false,
          message:
            "attendance could not be saved because another user changed this row; reload and retry",
        };
      }
    }),
  );
  const savedCount = results.filter((result) => result.saved).length;
  return { savedCount, rejectedCount: results.length - savedCount, results };
}
