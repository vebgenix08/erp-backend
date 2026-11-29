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
import type { ExaminationEventRecord } from "./examinations.model";
import { paperCandidateFilter, paperCandidateIds } from "./examination-candidate-scope";
import { loadExaminationPaperScopeLabels } from "./examination-paper-scope";
import type {
  ExaminationMarkRecord,
  ExaminationMarkSheetRecord,
  ExaminationMarkStatus,
  ExaminationMarkQueueItem,
  ExaminationMarkQueuePage,
  ExaminationMarksBatchResult,
  ExaminationMarksWorkspace,
} from "./examination-marks.model";

export interface ExaminationMarksDependencies {
  store?: PlanningStore;
  events?: ExaminationRepository;
  references?: PlanningReferenceReader;
  now?: () => Date;
}

const statuses: readonly ExaminationMarkStatus[] = ["RECORDED", "ABSENT", "EXEMPT", "WITHHELD"];
const markId = (eventId: string, paperId: string, candidateId: string) =>
  `exam_mark_${eventId}_${paperId}_${candidateId}`;
const sheetId = (eventId: string, paperId: string) => `exam_mark_sheet_${eventId}_${paperId}`;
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

function roleCodes(context: RequestContext) {
  const user = context.authContext?.user;
  return new Set(
    [user?.role, ...(user?.scopes ?? []).map((item) => item.roleCode)]
      .filter((value): value is string => Boolean(value))
      .map((value) => value.trim().toUpperCase()),
  );
}

function isReadOnlyLeadership(context: RequestContext) {
  return [...roleCodes(context)].some((role) =>
    ["TENANT_ADMIN", "ADMIN", "PRINCIPAL", "VICE_PRINCIPAL", "EXAM_COORDINATOR"].includes(role),
  );
}

function isManager(context: RequestContext) {
  return ["TENANT_ADMIN", "ADMIN"].some((role) => roleCodes(context).has(role));
}

function campusAllowed(context: RequestContext, campusId: string) {
  return (
    isManager(context) ||
    (context.authContext?.user?.scopes ?? []).some(
      ({ scope }) => scope.scopeType === "TENANT" || scope.campusIds?.includes(campusId),
    )
  );
}

function requireRead(context: RequestContext) {
  const user = context.authContext?.user;
  if (
    !user ||
    (!isManager(context) &&
      !user.permissions.some((permission) =>
        [
          "academics.examination.read",
          "academics.examination.evaluate",
          "academics.marks.approve",
        ].includes(permission),
      ))
  )
    throw new ForbiddenError("permission academics.examination.read is required");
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

function pageNumber(value: unknown, field: string, maximum: number, fallback: number) {
  const result = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(result) || result < 1 || result > maximum)
    throw new ValidationError([{ field, message: `${field} is outside the allowed range` }]);
  return result;
}

function stringIds(value: unknown): string[] {
  return Array.isArray(value)
    ? [
        ...new Set(
          value.filter((item): item is string => typeof item === "string" && item.length > 0),
        ),
      ]
    : [];
}

async function eventPaper(
  eventId: string,
  paperId: string,
  context: RequestContext,
  dependencies: ExaminationMarksDependencies,
) {
  const store = dependencies.store ?? planningStore();
  const event = await (dependencies.events ?? new PlanningExaminationRepository(store)).get(
    tenant(context),
    eventId,
  );
  if (!event) throw new NotFoundError("examination event was not found");
  if (!campusAllowed(context, event.campusId))
    throw new ForbiddenError("examination event is outside the user's campus scope");
  const paper = event.papers.find((item) => item.id === paperId);
  if (!paper) throw new NotFoundError("examination paper was not found");
  if (!paper.schemeComponentId || !event.examinationSchemeId)
    throw new ConflictError(
      "map this paper to an active result scheme component before entering marks",
    );
  const [roster, scheme, logistics, sheetDocument] = await Promise.all([
    store.get("examination_rosters", event.tenantId, `exam_roster_${event.id}`),
    store.get("examination_schemes", event.tenantId, event.examinationSchemeId),
    store.get("examination_logistics", event.tenantId, `exam_logistics_${event.id}_${paper.id}`),
    store.get("examination_mark_sheets", event.tenantId, sheetId(event.id, paper.id)),
  ]);
  if (!roster || !["FROZEN", "AMENDED"].includes(String(roster.status)))
    throw new ConflictError("freeze the candidate roster before entering examination marks");
  if (!scheme || scheme.status !== "ACTIVE")
    throw new ConflictError("the examination result scheme is not active");
  const component = (Array.isArray(scheme.components) ? scheme.components : []).find(
    (item) => item.id === paper.schemeComponentId,
  );
  if (!component) throw new ConflictError("paper result component is not in the active scheme");
  const evaluatorEmployeeIds = stringIds(logistics?.evaluatorEmployeeIds);
  if (!logistics || evaluatorEmployeeIds.length === 0)
    throw new ConflictError("assign an evaluator to this paper before entering marks");
  const sheet = sheetDocument ? fromDocument<ExaminationMarkSheetRecord>(sheetDocument) : null;
  return { event, paper, roster, scheme, component, evaluatorEmployeeIds, sheet, store };
}

async function currentEmployee(
  context: RequestContext,
  tenantId: string,
  references: PlanningReferenceReader,
) {
  const principalId = context.authContext?.user?.id;
  if (!principalId) return null;
  const employee = await references.getEmployeeByPrincipal(tenantId, principalId);
  return typeof employee?.id === "string" ? String(employee.id) : null;
}

async function evaluatorAccess(
  context: RequestContext,
  eventId: string,
  paperId: string,
  tenantId: string,
  store: PlanningStore,
  references: PlanningReferenceReader,
) {
  const user = context.authContext?.user;
  if (
    !user ||
    isReadOnlyLeadership(context) ||
    !user.permissions.includes("academics.examination.evaluate")
  )
    return null;
  const employeeId = await currentEmployee(context, tenantId, references);
  if (!employeeId) return null;
  const logistics = await store.get(
    "examination_logistics",
    tenantId,
    `exam_logistics_${eventId}_${paperId}`,
  );
  return stringIds(logistics?.evaluatorEmployeeIds).includes(employeeId) ? employeeId : null;
}

function managerCanReview(context: RequestContext) {
  const user = context.authContext?.user;
  return Boolean(
    user &&
      (user.permissions.includes("academics.marks.approve") ||
        user.permissions.includes("academics.examination.manage")),
  );
}

function pageData<T>(items: T[], page: number, pageSize: number, total: number) {
  return { items, page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function getExaminationMarksWorkspace(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationMarksDependencies = {},
): Promise<ExaminationMarksWorkspace> {
  requireRead(context);
  const input = object(value);
  const eventId = requiredText(input.eventId, "eventId");
  const paperId = requiredText(input.paperId, "paperId");
  const page = pageNumber(input.page, "page", 1_000_000, 1);
  const pageSize = pageNumber(input.pageSize, "pageSize", 100, 50);
  const search = optionalText(input.search, "search", 100);
  const { event, paper, scheme, component, evaluatorEmployeeIds, sheet, store } = await eventPaper(
    eventId,
    paperId,
    context,
    dependencies,
  );
  const tenantId = tenant(context);
  const expectedScope = { campusId: event.campusId, academicYearId: event.academicYearId };
  const paperScope = await paperCandidateFilter(store, tenantId, paper, expectedScope);
  const candidateFilter: Record<string, unknown> = {
    eventId,
    status: "ACTIVE",
    ...paperScope,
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
  const candidates = await store.listPage("examination_candidates", tenantId, candidateFilter, {
    skip: (page - 1) * pageSize,
    limit: pageSize,
    sort: { classId: 1, rollNumber: 1, admissionNumber: 1 },
  });
  const candidateIds = candidates.items.map((row) => row.id);
  const [markRows, attendanceRows] = await Promise.all([
    candidateIds.length
      ? store.listPage(
          "examination_marks",
          tenantId,
          { eventId, paperId, candidateId: { $in: candidateIds } },
          { skip: 0, limit: pageSize, sort: { candidateId: 1 } },
        )
      : Promise.resolve({ items: [], total: 0 }),
    candidateIds.length
      ? store.listPage(
          "examination_attendance",
          tenantId,
          { eventId, paperId, candidateId: { $in: candidateIds } },
          { skip: 0, limit: pageSize, sort: { candidateId: 1 } },
        )
      : Promise.resolve({ items: [], total: 0 }),
  ]);
  const markByCandidate = new Map(
    markRows.items.map((row) => [
      String(row.candidateId),
      fromDocument<ExaminationMarkRecord>(row),
    ]),
  );
  const attendanceByCandidate = new Map(
    attendanceRows.items.map((row) => [String(row.candidateId), String(row.status)]),
  );
  const items = candidates.items.map((row) => {
    const candidate = fromDocument<Record<string, unknown>>(row);
    const mark = markByCandidate.get(String(row.id));
    return {
      id: String(row.id),
      studentId: String(candidate.studentId),
      studentName: String(candidate.studentName),
      admissionNumber: String(candidate.admissionNumber),
      registrationNumber: String(candidate.registrationNumber),
      ...(typeof candidate.rollNumber === "string" ? { rollNumber: candidate.rollNumber } : {}),
      attendanceStatus: attendanceByCandidate.get(String(row.id)) ?? "NOT_RECORDED",
      ...(mark ? { mark } : {}),
    };
  });
  const scopedCandidates = await paperCandidateIds(store, tenantId, eventId, paper, expectedScope);
  const statusRows = scopedCandidates.candidateIds.length
    ? await store.listPage(
        "examination_marks",
        tenantId,
        { eventId, paperId, candidateId: { $in: scopedCandidates.candidateIds } },
        { skip: 0, limit: scopedCandidates.candidateIds.length, sort: { candidateId: 1 } },
      )
    : { items: [], total: 0 };
  const countStatuses = statuses.map((status) => ({
    status,
    count: statusRows.items.filter((row) => row.status === status).length,
  }));
  const enteredCount = countStatuses.reduce((sum, item) => sum + item.count, 0);
  const references = dependencies.references ?? planningReferenceReader();
  const employeeId = await currentEmployee(context, tenantId, references);
  const assigned = Boolean(employeeId && evaluatorEmployeeIds.includes(employeeId));
  const canEdit = Boolean(
    event.status === "EVALUATION_PENDING" &&
      assigned &&
      context.authContext?.user?.permissions.includes("academics.examination.evaluate") &&
      !isReadOnlyLeadership(context) &&
      (!sheet || ["DRAFT", "RETURNED"].includes(sheet.status)),
  );
  const canReview = Boolean(sheet?.status === "SUBMITTED" && managerCanReview(context));
  const candidateCount = scopedCandidates.candidateCount;
  const missingCount = Math.max(0, candidateCount - enteredCount);
  return {
    eventId,
    paperId,
    eventStatus: event.status,
    paperMaximumMarks: paper.maximumMarks,
    passingMarks: paper.passingMarks,
    decimalPlaces: Number(scheme.decimalPlaces ?? 0),
    schemeComponentId: String(component.id),
    canEdit,
    canSubmit: canEdit && missingCount === 0,
    canReview,
    candidates: pageData(items, page, pageSize, candidates.total),
    summary: { candidateCount, enteredCount, missingCount, counts: countStatuses },
    sheet,
  };
}

function queuePage(
  items: ExaminationMarkQueueItem[],
  page: number,
  pageSize: number,
  total: number,
): ExaminationMarkQueuePage {
  return {
    items,
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

async function queueItems(
  rows: PlanningDocument[],
  context: RequestContext,
  dependencies: ExaminationMarksDependencies,
) {
  const store = dependencies.store ?? planningStore();
  const repository = dependencies.events ?? new PlanningExaminationRepository(store);
  const tenantId = tenant(context);
  const loaded = await Promise.all(
    rows.map(async (row) => {
      const eventId = String(row.eventId ?? "");
      const paperId = String(row.paperId ?? "");
      const [event, sheet] = await Promise.all([
        repository.get(tenantId, eventId),
        store.get("examination_mark_sheets", tenantId, sheetId(eventId, paperId)),
      ]);
      const paper = event?.papers.find((item) => item.id === paperId);
      if (!event || !paper || !campusAllowed(context, event.campusId)) return null;
      return { event, paper, sheet, eventId, paperId };
    }),
  );
  const active = loaded.filter((item) => item !== null);
  const scopeLabels = await loadExaminationPaperScopeLabels(
    store,
    tenantId,
    active.map(({ paper }) => paper.subjectOfferingId),
  );
  return Promise.all(
    active.map(async ({ event, paper, sheet, eventId, paperId }) => {
      const scoped = await paperCandidateIds(store, tenantId, eventId, paper, {
        campusId: event.campusId,
        academicYearId: event.academicYearId,
      });
      const marks = scoped.candidateIds.length
        ? await store.listPage(
            "examination_marks",
            tenantId,
            { eventId, paperId, candidateId: { $in: scoped.candidateIds } },
            { skip: 0, limit: scoped.candidateIds.length, sort: { candidateId: 1 } },
          )
        : { items: [], total: 0 };
      const candidateCount = scoped.candidateCount;
      const enteredCount = marks.total;
      const markSheet = sheet ? fromDocument<ExaminationMarkSheetRecord>(sheet) : null;
      return {
        eventId,
        paperId,
        eventName: event.name,
        eventStatus: event.status,
        subjectName:
          scopeLabels.get(paper.subjectOfferingId)?.subjectName ??
          paper.subjectName ??
          "Examination paper",
        ...scopeLabels.get(paper.subjectOfferingId),
        examDate: paper.examDate,
        startTime: paper.startTime,
        paperMaximumMarks: paper.maximumMarks,
        candidateCount,
        enteredCount,
        missingCount: Math.max(0, candidateCount - enteredCount),
        sheetStatus: markSheet?.status ?? "NOT_STARTED",
        sheetVersion: markSheet?.version ?? 0,
      } satisfies ExaminationMarkQueueItem;
    }),
  );
}

export async function getExaminationEvaluatorQueue(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationMarksDependencies = {},
): Promise<ExaminationMarkQueuePage> {
  const user = context.authContext?.user;
  if (
    !user ||
    isReadOnlyLeadership(context) ||
    !user.permissions.includes("academics.examination.evaluate")
  )
    throw new ForbiddenError("only an assigned evaluator can view this queue");
  const input = object(value);
  const page = pageNumber(input.page, "page", 1_000_000, 1);
  const pageSize = pageNumber(input.pageSize, "pageSize", 100, 25);
  const tenantId = tenant(context);
  const store = dependencies.store ?? planningStore();
  const references = dependencies.references ?? planningReferenceReader();
  const employeeId = await currentEmployee(context, tenantId, references);
  if (!employeeId)
    throw new ForbiddenError("an active employee profile is required for evaluator assignments");
  const assignments = await store.listPage(
    "examination_logistics",
    tenantId,
    { evaluatorEmployeeIds: { $in: [employeeId] } },
    {
      skip: (page - 1) * pageSize,
      limit: pageSize,
      sort: { updatedAt: -1, eventId: 1, paperId: 1 },
    },
  );
  const items = (await queueItems(assignments.items, context, dependencies)).filter(
    (item): item is ExaminationMarkQueueItem => Boolean(item),
  );
  return queuePage(items, page, pageSize, assignments.total);
}

export async function getExaminationMarkReviewQueue(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationMarksDependencies = {},
): Promise<ExaminationMarkQueuePage> {
  if (!managerCanReview(context))
    throw new ForbiddenError("permission academics.marks.approve is required");
  const input = object(value);
  const page = pageNumber(input.page, "page", 1_000_000, 1);
  const pageSize = pageNumber(input.pageSize, "pageSize", 100, 25);
  const tenantId = tenant(context);
  const store = dependencies.store ?? planningStore();
  const user = context.authContext?.user;
  const tenantScope = (user?.scopes ?? []).some(({ scope }) => scope.scopeType === "TENANT");
  const campusIds = [
    ...new Set((user?.scopes ?? []).flatMap(({ scope }) => scope.campusIds ?? [])),
  ];
  if (!isManager(context) && !tenantScope && !campusIds.length)
    throw new ForbiddenError("a campus scope is required to review examination marks");
  const filter: Record<string, unknown> = {
    status: "SUBMITTED",
    ...(!isManager(context) && !tenantScope ? { campusId: { $in: campusIds } } : {}),
  };
  const sheets = await store.listPage("examination_mark_sheets", tenantId, filter, {
    skip: (page - 1) * pageSize,
    limit: pageSize,
    sort: { updatedAt: -1, eventId: 1, paperId: 1 },
  });
  const items = (await queueItems(sheets.items, context, dependencies)).filter(
    (item): item is ExaminationMarkQueueItem => Boolean(item),
  );
  return queuePage(items, page, pageSize, sheets.total);
}

interface ValidatedMarkEntry {
  candidateId: string;
  status: ExaminationMarkStatus;
  score?: number;
  note?: string;
  reason?: string;
  expectedVersion: number;
}

function validateEntry(value: unknown, index: number, maximum: number, decimalPlaces: number) {
  const row = object(value);
  const field = `entries.${index}`;
  const candidateId = requiredText(row.candidateId, `${field}.candidateId`);
  if (typeof row.status !== "string" || !statuses.includes(row.status as ExaminationMarkStatus))
    throw new ValidationError([
      { field: `${field}.status`, message: "select a valid marks status" },
    ]);
  const status = row.status as ExaminationMarkStatus;
  let score: number | undefined;
  if (status === "RECORDED") {
    score = Number(row.score);
    if (!Number.isFinite(score) || score < 0 || score > maximum)
      throw new ValidationError([
        { field: `${field}.score`, message: `marks must be from 0 to ${maximum}` },
      ]);
    if (Number(score.toFixed(decimalPlaces)) !== score)
      throw new ValidationError([
        { field: `${field}.score`, message: `marks allow at most ${decimalPlaces} decimal places` },
      ]);
  } else if (row.score !== undefined && row.score !== null && row.score !== "") {
    throw new ValidationError([
      { field: `${field}.score`, message: "only recorded marks can include a numeric score" },
    ]);
  }
  const note = optionalText(row.note, `${field}.note`, 1000);
  if (["EXEMPT", "WITHHELD"].includes(status) && !note)
    throw new ValidationError([
      { field: `${field}.note`, message: "add a reason for exempt or withheld marks" },
    ]);
  const expectedVersion = Number(row.expectedVersion);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0)
    throw new ValidationError([
      {
        field: `${field}.expectedVersion`,
        message: "expectedVersion must be 0 or the current version",
      },
    ]);
  const reason = optionalText(row.correctionReason, `${field}.correctionReason`, 500);
  return {
    candidateId,
    status,
    ...(score === undefined ? {} : { score }),
    ...(note ? { note } : {}),
    ...(reason ? { reason } : {}),
    expectedVersion,
  } satisfies ValidatedMarkEntry;
}

function attendanceCompatible(attendance: string, status: ExaminationMarkStatus) {
  if (attendance === "ABSENT") return status === "ABSENT";
  if (attendance === "EXEMPT") return status === "EXEMPT";
  if (attendance === "MALPRACTICE" || attendance === "INTERRUPTED") return status === "WITHHELD";
  return ["PRESENT", "LATE"].includes(attendance) && status !== "ABSENT";
}

function newSheet(
  event: ExaminationEventRecord,
  paperId: string,
  evaluatorEmployeeIds: string[],
  candidateCount: number,
  actorId: string,
  now: string,
): ExaminationMarkSheetRecord {
  return {
    id: sheetId(event.id, paperId),
    tenantId: event.tenantId,
    campusId: event.campusId,
    eventId: event.id,
    paperId,
    evaluatorEmployeeIds,
    status: "DRAFT",
    version: 1,
    candidateCount,
    recordedCount: 0,
    history: [{ version: 1, action: "CREATED", actorId, occurredAt: now }],
    createdBy: actorId,
    createdAt: now,
    updatedBy: actorId,
    updatedAt: now,
  };
}

export async function saveExaminationMarks(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationMarksDependencies = {},
): Promise<ExaminationMarksBatchResult> {
  const input = object(value);
  const eventId = requiredText(input.eventId, "eventId");
  const paperId = requiredText(input.paperId, "paperId");
  if (input.source !== undefined && input.source !== "MANUAL" && input.source !== "XLSX")
    throw new ValidationError([{ field: "source", message: "source must be MANUAL or XLSX" }]);
  const source: "XLSX" | "MANUAL" = input.source === "XLSX" ? "XLSX" : "MANUAL";
  if (!Array.isArray(input.entries) || input.entries.length < 1 || input.entries.length > 100)
    throw new ValidationError([{ field: "entries", message: "save between 1 and 100 mark rows" }]);
  const {
    event,
    paper,
    scheme,
    evaluatorEmployeeIds,
    sheet: loadedSheet,
    store,
  } = await eventPaper(eventId, paperId, context, dependencies);
  if (event.status !== "EVALUATION_PENDING")
    throw new ConflictError("marks can be entered only after exam conduct is complete");
  const tenantId = tenant(context);
  const references = dependencies.references ?? planningReferenceReader();
  const evaluatorEmployeeId = await evaluatorAccess(
    context,
    eventId,
    paperId,
    tenantId,
    store,
    references,
  );
  if (!evaluatorEmployeeId)
    throw new ForbiddenError("only an assigned evaluator can enter this paper's marks");
  if (!evaluatorEmployeeIds.includes(evaluatorEmployeeId))
    throw new ForbiddenError("this employee is not assigned to evaluate this paper");
  if (loadedSheet && !["DRAFT", "RETURNED"].includes(loadedSheet.status))
    throw new ConflictError("submitted or approved marks are locked until a reviewer returns them");
  const entries = input.entries.map((entry, index) =>
    validateEntry(entry, index, paper.maximumMarks, Number(scheme.decimalPlaces ?? 0)),
  );
  if (new Set(entries.map((entry) => entry.candidateId)).size !== entries.length)
    throw new ValidationError([
      { field: "entries", message: "a candidate can appear once per save batch" },
    ]);
  const expectedScope = { campusId: event.campusId, academicYearId: event.academicYearId };
  const paperScope = await paperCandidateFilter(store, tenantId, paper, expectedScope);
  const scopedCandidates = await paperCandidateIds(store, tenantId, eventId, paper, expectedScope);
  const candidateRows = await store.listPage(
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
  const candidates = new Map(candidateRows.items.map((row) => [row.id, row]));
  const attendanceRows = await store.listPage(
    "examination_attendance",
    tenantId,
    { eventId, paperId, candidateId: { $in: entries.map((entry) => entry.candidateId) } },
    { skip: 0, limit: entries.length, sort: { candidateId: 1 } },
  );
  const attendanceByCandidate = new Map(
    attendanceRows.items.map((row) => [String(row.candidateId), String(row.status)]),
  );
  const existingRows = await store.listPage(
    "examination_marks",
    tenantId,
    { eventId, paperId, candidateId: { $in: entries.map((entry) => entry.candidateId) } },
    { skip: 0, limit: entries.length, sort: { candidateId: 1 } },
  );
  const existingByCandidate = new Map(
    existingRows.items.map((row) => [
      String(row.candidateId),
      fromDocument<ExaminationMarkRecord>(row),
    ]),
  );
  const now = (dependencies.now ?? (() => new Date()))().toISOString();
  const actorId = actor(context);
  let sheet = loadedSheet;
  if (!sheet) {
    const initial = newSheet(
      event,
      paperId,
      evaluatorEmployeeIds,
      scopedCandidates.candidateCount,
      actorId,
      now,
    );
    try {
      const saved = await store.insert("examination_mark_sheets", tenantId, {
        ...initial,
        _id: initial.id,
      });
      sheet = fromDocument<ExaminationMarkSheetRecord>(saved);
    } catch {
      const current = await store.get("examination_mark_sheets", tenantId, initial.id);
      sheet = current ? fromDocument<ExaminationMarkSheetRecord>(current) : null;
    }
    if (!sheet)
      throw new ConflictError("could not initialize the marks sheet; refresh and try again");
  }
  const results = await Promise.all(
    entries.map(async (entry) => {
      const candidate = candidates.get(entry.candidateId);
      if (!candidate)
        return {
          candidateId: entry.candidateId,
          saved: false,
          message: "candidate is not active on the roster",
        };
      const attendance = attendanceByCandidate.get(entry.candidateId);
      if (!attendance)
        return {
          candidateId: entry.candidateId,
          saved: false,
          message: "record attendance before entering marks",
        };
      if (!attendanceCompatible(attendance, entry.status))
        return {
          candidateId: entry.candidateId,
          saved: false,
          message: `mark status conflicts with exam attendance (${attendance.toLowerCase()})`,
        };
      const current = existingByCandidate.get(entry.candidateId);
      if (
        (!current && entry.expectedVersion !== 0) ||
        (current && current.version !== entry.expectedVersion)
      )
        return {
          candidateId: entry.candidateId,
          saved: false,
          message: "marks changed; reload this candidate",
        };
      if (current && current.evaluatorEmployeeId !== evaluatorEmployeeId)
        return {
          candidateId: entry.candidateId,
          saved: false,
          message: "this candidate's marks are owned by another assigned evaluator",
        };
      const changed =
        current &&
        (current.status !== entry.status ||
          current.score !== entry.score ||
          (current.note ?? "") !== (entry.note ?? ""));
      if (current && !changed)
        return { candidateId: entry.candidateId, saved: true, mark: current };
      if (current && !entry.reason)
        return {
          candidateId: entry.candidateId,
          saved: false,
          message: "add a correction reason before changing a saved mark",
        };
      const version = (current?.version ?? 0) + 1;
      const historyEntry = {
        version,
        action: current ? ("CORRECTED" as const) : ("SAVED" as const),
        ...(current ? { previousStatus: current.status } : {}),
        ...(current?.score === undefined ? {} : { previousScore: current.score }),
        status: entry.status,
        ...(entry.score === undefined ? {} : { score: entry.score }),
        source,
        actorId,
        occurredAt: now,
        ...(current && entry.reason ? { reason: entry.reason } : {}),
      };
      const record: ExaminationMarkRecord = {
        id: markId(eventId, paperId, entry.candidateId),
        tenantId,
        eventId,
        paperId,
        candidateId: entry.candidateId,
        studentId: String(candidate.studentId),
        evaluatorEmployeeId,
        schemeComponentId: String(paper.schemeComponentId),
        status: entry.status,
        ...(entry.score === undefined ? {} : { score: entry.score }),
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
          ? await store.replace("examination_marks", tenantId, current.id, current.version, {
              ...record,
              _id: record.id,
            })
          : await store.insert("examination_marks", tenantId, { ...record, _id: record.id });
        if (!saved)
          return {
            candidateId: entry.candidateId,
            saved: false,
            message: "marks changed; reload this candidate",
          };
        return {
          candidateId: entry.candidateId,
          saved: true,
          mark: fromDocument<ExaminationMarkRecord>(saved),
        };
      } catch {
        return {
          candidateId: entry.candidateId,
          saved: false,
          message: "marks could not be saved because another evaluator changed this row",
        };
      }
    }),
  );
  const savedCount = results.filter((result) => result.saved).length;
  if (sheet && savedCount) {
    const currentMarks = scopedCandidates.candidateIds.length
      ? await store.listPage(
          "examination_marks",
          tenantId,
          { eventId, paperId, candidateId: { $in: scopedCandidates.candidateIds } },
          { skip: 0, limit: scopedCandidates.candidateIds.length, sort: { candidateId: 1 } },
        )
      : { items: [], total: 0 };
    const next: ExaminationMarkSheetRecord = {
      ...sheet,
      version: sheet.version + 1,
      candidateCount: scopedCandidates.candidateCount,
      recordedCount: currentMarks.total,
      updatedBy: actorId,
      updatedAt: now,
      history: [
        ...sheet.history,
        { version: sheet.version + 1, action: "DRAFT_SAVED", actorId, occurredAt: now },
      ],
    };
    let updated = await store.replace(
      "examination_mark_sheets",
      tenantId,
      sheet.id,
      sheet.version,
      { ...next, _id: next.id },
    );
    for (let attempt = 0; !updated && attempt < 2; attempt += 1) {
      const latest = await store.get("examination_mark_sheets", tenantId, sheet.id);
      if (!latest) break;
      const currentSheet = fromDocument<ExaminationMarkSheetRecord>(latest);
      const retry: ExaminationMarkSheetRecord = {
        ...currentSheet,
        version: currentSheet.version + 1,
        candidateCount: scopedCandidates.candidateCount,
        recordedCount: currentMarks.total,
        updatedBy: actorId,
        updatedAt: now,
        history: [
          ...currentSheet.history,
          { version: currentSheet.version + 1, action: "DRAFT_SAVED", actorId, occurredAt: now },
        ],
      };
      updated = await store.replace(
        "examination_mark_sheets",
        tenantId,
        sheet.id,
        currentSheet.version,
        { ...retry, _id: retry.id },
      );
    }
    if (!updated)
      throw new ConflictError(
        "marks saved, but sheet version could not be updated; reload before editing again",
      );
    sheet = fromDocument<ExaminationMarkSheetRecord>(updated);
  }
  return {
    savedCount,
    rejectedCount: results.length - savedCount,
    results,
    ...(sheet ? { sheet } : {}),
  };
}

async function submitCompleteness(
  eventId: string,
  paperId: string,
  tenantId: string,
  candidateIds: string[],
  store: PlanningStore,
) {
  const marks = candidateIds.length
    ? await store.listPage(
        "examination_marks",
        tenantId,
        { eventId, paperId, candidateId: { $in: candidateIds } },
        { skip: 0, limit: candidateIds.length, sort: { candidateId: 1 } },
      )
    : { items: [], total: 0 };
  if (marks.total !== candidateIds.length)
    throw new ConflictError(
      `${Math.max(0, candidateIds.length - marks.total)} candidates still need a marks status`,
    );
}

export async function submitExaminationMarkSheet(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationMarksDependencies = {},
) {
  const input = object(value);
  const eventId = requiredText(input.eventId, "eventId");
  const paperId = requiredText(input.paperId, "paperId");
  const expectedVersion = Number(input.expectedVersion);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1)
    throw new ValidationError([
      { field: "expectedVersion", message: "expectedVersion is required" },
    ]);
  const { event, paper, scheme, store } = await eventPaper(eventId, paperId, context, dependencies);
  if (event.status !== "EVALUATION_PENDING")
    throw new ConflictError("exam conduct must be complete before marks are submitted");
  const tenantId = tenant(context);
  const references = dependencies.references ?? planningReferenceReader();
  const evaluatorId = await evaluatorAccess(context, eventId, paperId, tenantId, store, references);
  if (!evaluatorId)
    throw new ForbiddenError("only an assigned evaluator can submit this paper's marks");
  const sheetDocument = await store.get(
    "examination_mark_sheets",
    tenantId,
    sheetId(eventId, paperId),
  );
  if (!sheetDocument) throw new ConflictError("save the marks sheet before submitting it");
  const sheet = fromDocument<ExaminationMarkSheetRecord>(sheetDocument);
  if (sheet.version !== expectedVersion)
    throw new ConflictError("marks sheet changed; reload and try again");
  if (!["DRAFT", "RETURNED"].includes(sheet.status))
    throw new ConflictError("only a draft or returned marks sheet can be submitted");
  const scopedCandidates = await paperCandidateIds(store, tenantId, eventId, paper, {
    campusId: event.campusId,
    academicYearId: event.academicYearId,
  });
  await submitCompleteness(eventId, paperId, tenantId, scopedCandidates.candidateIds, store);
  const now = (dependencies.now ?? (() => new Date()))().toISOString();
  const autoApproved = scheme.moderationRequired === false;
  const version = sheet.version + 1;
  const next: ExaminationMarkSheetRecord = {
    ...sheet,
    status: autoApproved ? "APPROVED" : "SUBMITTED",
    version,
    candidateCount: scopedCandidates.candidateCount,
    recordedCount: scopedCandidates.candidateCount,
    submittedBy: actor(context),
    submittedAt: now,
    ...(autoApproved
      ? {
          reviewedBy: "SYSTEM",
          reviewedAt: now,
          reviewReason: "Moderation is disabled by the active scheme.",
        }
      : {}),
    updatedBy: actor(context),
    updatedAt: now,
    history: [
      ...sheet.history,
      { version, action: "SUBMITTED", actorId: actor(context), occurredAt: now },
      ...(autoApproved
        ? [
            {
              version,
              action: "APPROVED" as const,
              actorId: "SYSTEM",
              occurredAt: now,
              reason: "Moderation is disabled by the active scheme.",
            },
          ]
        : []),
    ],
  };
  const updated = await store.replace(
    "examination_mark_sheets",
    tenantId,
    sheet.id,
    sheet.version,
    { ...next, _id: next.id },
  );
  if (!updated) throw new ConflictError("marks sheet changed; reload and try again");
  return fromDocument<ExaminationMarkSheetRecord>(updated);
}

export async function reviewExaminationMarkSheet(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationMarksDependencies = {},
) {
  const input = object(value);
  const eventId = requiredText(input.eventId, "eventId");
  const paperId = requiredText(input.paperId, "paperId");
  const action = input.action;
  if (action !== "APPROVE" && action !== "RETURN")
    throw new ValidationError([{ field: "action", message: "action must be APPROVE or RETURN" }]);
  const expectedVersion = Number(input.expectedVersion);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1)
    throw new ValidationError([
      { field: "expectedVersion", message: "expectedVersion is required" },
    ]);
  const reason = optionalText(input.reason, "reason", 500);
  if (action === "RETURN" && !reason)
    throw new ValidationError([{ field: "reason", message: "a return reason is required" }]);
  if (!managerCanReview(context))
    throw new ForbiddenError("permission academics.marks.approve is required");
  const { event, store } = await eventPaper(eventId, paperId, context, dependencies);
  const tenantId = tenant(context);
  const doc = await store.get("examination_mark_sheets", tenantId, sheetId(eventId, paperId));
  if (!doc) throw new NotFoundError("examination marks sheet was not found");
  const sheet = fromDocument<ExaminationMarkSheetRecord>(doc);
  if (!campusAllowed(context, event.campusId))
    throw new ForbiddenError("marks sheet is outside the user's campus scope");
  if (sheet.version !== expectedVersion)
    throw new ConflictError("marks sheet changed; reload and try again");
  if (sheet.status !== "SUBMITTED") throw new ConflictError("only submitted marks can be reviewed");
  if (sheet.submittedBy === actor(context))
    throw new ForbiddenError("the submitting evaluator cannot review their own marks");
  const now = (dependencies.now ?? (() => new Date()))().toISOString();
  const version = sheet.version + 1;
  const next: ExaminationMarkSheetRecord = {
    ...sheet,
    status: action === "APPROVE" ? "APPROVED" : "RETURNED",
    version,
    reviewedBy: actor(context),
    reviewedAt: now,
    ...(reason ? { reviewReason: reason } : {}),
    updatedBy: actor(context),
    updatedAt: now,
    history: [
      ...sheet.history,
      {
        version,
        action: action === "APPROVE" ? "APPROVED" : "RETURNED",
        actorId: actor(context),
        occurredAt: now,
        ...(reason ? { reason } : {}),
      },
    ],
  };
  const updated = await store.replace(
    "examination_mark_sheets",
    tenantId,
    sheet.id,
    sheet.version,
    { ...next, _id: next.id },
  );
  if (!updated) throw new ConflictError("marks sheet changed; reload and try again");
  return fromDocument<ExaminationMarkSheetRecord>(updated);
}
