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
import type { ExaminationEventRecord, ExaminationPaperRecord } from "./examinations.model";
import type {
  ExaminationLogisticsRecord,
  ExaminationLogisticsWorkspace,
  ExaminationSeatRecord,
} from "./examination-logistics.model";
import type { ExaminationCandidateRecord } from "./examination-rosters.model";
import { paperCandidateFilter, paperCandidateIds } from "./examination-candidate-scope";

export interface ExaminationLogisticsDependencies {
  store?: PlanningStore;
  events?: ExaminationRepository;
  references?: PlanningReferenceReader;
  now?: () => Date;
  makeGenerationId?: () => string;
}

const fromDocument = <T>(document: PlanningDocument) => {
  const { _id: _ignored, ...record } = document;
  return structuredClone(record) as unknown as T;
};

function fromLogisticsDocument(document: PlanningDocument): ExaminationLogisticsRecord {
  const record = fromDocument<ExaminationLogisticsRecord>(document);
  return {
    ...record,
    invigilatorEmployeeIds: Array.isArray(record.invigilatorEmployeeIds)
      ? record.invigilatorEmployeeIds
      : [],
    evaluatorEmployeeIds: Array.isArray(record.evaluatorEmployeeIds)
      ? record.evaluatorEmployeeIds
      : [],
  };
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

function isAdmin(context: RequestContext) {
  return ["TENANT_ADMIN", "ADMIN"].includes(context.authContext?.user?.role ?? "");
}

function campusAllowed(context: RequestContext, campusId: string) {
  if (isAdmin(context)) return true;
  return (context.authContext?.user?.scopes ?? []).some(
    ({ scope }) => scope.scopeType === "TENANT" || scope.campusIds?.includes(campusId),
  );
}

function requireRead(context: RequestContext) {
  const user = context.authContext?.user;
  if (
    !user ||
    (!isAdmin(context) &&
      !user.permissions.some((permission) =>
        ["academics.examination.read", "academics.examination.manage"].includes(permission),
      ))
  )
    throw new ForbiddenError("permission academics.examination.read is required");
}

function requireManage(context: RequestContext) {
  const user = context.authContext?.user;
  if (!user || (!isAdmin(context) && !user.permissions.includes("academics.examination.manage")))
    throw new ForbiddenError("permission academics.examination.manage is required");
}

function object(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ValidationError([{ field: "input", message: "input must be an object" }]);
  return value as Record<string, unknown>;
}

function requiredText(input: Record<string, unknown>, field: string) {
  const value = input[field];
  if (typeof value !== "string" || !value.trim())
    throw new ValidationError([{ field, message: `${field} is required` }]);
  return value.trim();
}

function expectedVersion(input: Record<string, unknown>, required: boolean) {
  const value = input.expectedVersion;
  if (value === undefined && !required) return undefined;
  const result = Number(value);
  if (!Number.isInteger(result) || result < 1)
    throw new ValidationError([
      { field: "expectedVersion", message: "expectedVersion is invalid" },
    ]);
  return result;
}

function pageNumber(value: unknown, fallback: number, maximum: number) {
  const number = Number(value ?? fallback);
  return Number.isInteger(number) && number > 0 ? Math.min(number, maximum) : fallback;
}

function roomPlanId(eventId: string, paperId: string) {
  return `exam_logistics_${eventId}_${paperId}`;
}

function rosterId(eventId: string) {
  return `exam_roster_${eventId}`;
}

function timeMinutes(value: string) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) throw new ValidationError([{ field: "startTime", message: "paper time is invalid" }]);
  return Number(match[1]) * 60 + Number(match[2]);
}

function roomReservationSlots(paper: ExaminationPaperRecord, roomIds: string[]): string[] {
  const start = timeMinutes(paper.startTime);
  if (
    !Number.isInteger(paper.durationMinutes) ||
    paper.durationMinutes < 1 ||
    start + paper.durationMinutes > 24 * 60
  )
    throw new ValidationError([{ field: "durationMinutes", message: "paper duration is invalid" }]);
  const slots: string[] = [];
  for (const roomId of roomIds) {
    for (let minute = start; minute < start + paper.durationMinutes; minute += 1) {
      slots.push(`${encodeURIComponent(roomId)}|${paper.examDate}|${minute}`);
    }
  }
  return slots;
}

function isRoomReservationConflict(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const value = error as { code?: unknown; message?: unknown };
  return (
    value.code === 11000 ||
    /duplicate examination room slot reservation/i.test(String(value.message ?? ""))
  );
}

function paperOverlaps(left: ExaminationPaperRecord, right: ExaminationPaperRecord) {
  if (left.examDate !== right.examDate) return false;
  const leftStart = timeMinutes(left.startTime);
  const rightStart = timeMinutes(right.startTime);
  const leftEnd = leftStart + left.durationMinutes;
  const rightEnd = rightStart + right.durationMinutes;
  return leftStart < rightEnd && rightStart < leftEnd;
}

function stringIds(value: unknown, field: string, fallback: string[]) {
  if (value === undefined) return fallback;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim()))
    throw new ValidationError([{ field, message: `${field} must contain valid staff records` }]);
  const ids = value.map((item) => String(item).trim());
  if (ids.length > 50 || new Set(ids).size !== ids.length)
    throw new ValidationError([
      { field, message: `${field} cannot contain duplicate entries or exceed 50 people` },
    ]);
  return ids;
}

async function validateStaffAssignments(
  store: PlanningStore,
  references: PlanningReferenceReader,
  event: ExaminationEventRecord,
  paper: ExaminationPaperRecord,
  invigilatorEmployeeIds: string[],
  evaluatorEmployeeIds: string[],
  tenantId: string,
  ignorePlanId?: string,
) {
  const allIds = [...invigilatorEmployeeIds, ...evaluatorEmployeeIds];
  if (new Set(allIds).size !== allIds.length)
    throw new ValidationError([
      { field: "staff", message: "a person cannot hold two duties on the same paper" },
    ]);
  if (!allIds.length) return;
  const employees = references.getEmployees
    ? await references.getEmployees(tenantId, allIds)
    : await Promise.all(allIds.map((id) => references.getEmployee(tenantId, id)));
  const employeeById = new Map(employees.map((employee) => [String(employee.id), employee]));
  for (const employeeId of allIds) {
    const employee = employeeById.get(employeeId);
    if (
      !employee ||
      employee.status !== "ACTIVE" ||
      !Array.isArray(employee.campusIds) ||
      !employee.campusIds.includes(event.campusId)
    )
      throw new ValidationError([
        { field: "staff", message: "assigned staff must be active at this examination campus" },
      ]);
  }
  if (
    evaluatorEmployeeIds.some(
      (employeeId) => employeeById.get(employeeId)?.staffCategory !== "TEACHING",
    )
  )
    throw new ValidationError([
      { field: "evaluatorEmployeeIds", message: "evaluators must be teaching staff" },
    ]);

  const [events, plans] = await Promise.all([
    store.list("examination_events", tenantId, { campusId: event.campusId }),
    store.list("examination_logistics", tenantId, { campusId: event.campusId }),
  ]);
  const eventById = new Map(
    events.map((document) => [document.id, fromDocument<ExaminationEventRecord>(document)]),
  );
  for (const planDocument of plans) {
    const plan = fromLogisticsDocument(planDocument);
    if (plan.id === ignorePlanId) continue;
    const otherEvent = eventById.get(plan.eventId);
    if (!otherEvent || ["CANCELLED", "ARCHIVED"].includes(otherEvent.status)) continue;
    const otherPaper = otherEvent.papers.find((item) => item.id === plan.paperId);
    if (!otherPaper || !paperOverlaps(paper, otherPaper)) continue;
    const assignedElsewhere = new Set([
      ...plan.invigilatorEmployeeIds,
      ...plan.evaluatorEmployeeIds,
    ]);
    const conflict = allIds.find((id) => assignedElsewhere.has(id));
    if (conflict)
      throw new ConflictError(
        "a selected staff member is already assigned to an overlapping examination paper",
      );
  }
}

async function loadEvent(
  eventId: string,
  context: RequestContext,
  dependencies: ExaminationLogisticsDependencies,
) {
  const event = await (
    dependencies.events ?? new PlanningExaminationRepository(dependencies.store ?? planningStore())
  ).get(tenant(context), eventId);
  if (!event) throw new NotFoundError("examination event was not found");
  if (!campusAllowed(context, event.campusId))
    throw new ForbiddenError("examination event is outside the user's campus scope");
  return event;
}

function getPaper(event: ExaminationEventRecord, paperId: string) {
  const paper = event.papers.find((item) => item.id === paperId);
  if (!paper) throw new NotFoundError("examination paper was not found");
  return paper;
}

async function loadRoster(store: PlanningStore, event: ExaminationEventRecord, tenantId: string) {
  const document = await store.get("examination_rosters", tenantId, rosterId(event.id));
  if (!document || !["FROZEN", "AMENDED"].includes(String(document.status)))
    throw new ConflictError("freeze the candidate roster before assigning rooms");
  const roster = fromDocument<{ version: number; candidateCount: number }>(document);
  if (roster.candidateCount < 1) throw new ConflictError("the frozen candidate roster is empty");
  return roster;
}

async function activeCandidateCount(store: PlanningStore, eventId: string, tenantId: string) {
  const result = await store.listPage(
    "examination_candidates",
    tenantId,
    { eventId, status: "ACTIVE" },
    { skip: 0, limit: 1 },
  );
  return result.total;
}

async function activeRooms(store: PlanningStore, event: ExaminationEventRecord, tenantId: string) {
  const all = await store.list("rooms", tenantId, { campusId: event.campusId, status: "ACTIVE" });
  return all.map((room) => ({
    id: room.id,
    code: String(room.code ?? ""),
    name: String(room.name ?? ""),
    capacity: Number(room.capacity ?? 0),
    roomType: String(room.roomType ?? ""),
  }));
}

async function validateRoomSelection(
  store: PlanningStore,
  event: ExaminationEventRecord,
  paper: ExaminationPaperRecord,
  roomIds: string[],
  candidateCount: number,
  tenantId: string,
  ignorePlanId?: string,
) {
  if (new Set(roomIds).size !== roomIds.length)
    throw new ValidationError([{ field: "roomIds", message: "a room can be selected only once" }]);
  if (roomIds.length < 1)
    throw new ValidationError([{ field: "roomIds", message: "assign at least one exam room" }]);
  const rooms = await activeRooms(store, event, tenantId);
  const selected = rooms.filter((room) => roomIds.includes(room.id));
  if (selected.length !== roomIds.length)
    throw new ValidationError([
      { field: "roomIds", message: "all rooms must be active and belong to the exam campus" },
    ]);
  const capacity = selected.reduce((sum, room) => sum + room.capacity, 0);
  if (capacity < candidateCount)
    throw new ValidationError([
      {
        field: "roomIds",
        message: `selected rooms seat ${capacity} candidates; ${candidateCount} seats are required`,
      },
    ]);

  const [events, plans] = await Promise.all([
    store.list("examination_events", tenantId, { campusId: event.campusId }),
    store.list("examination_logistics", tenantId, { campusId: event.campusId }),
  ]);
  const eventById = new Map(
    events.map((document) => [document.id, fromDocument<ExaminationEventRecord>(document)]),
  );
  for (const planDocument of plans) {
    const plan = fromDocument<ExaminationLogisticsRecord>(planDocument);
    if (plan.id === ignorePlanId) continue;
    const otherEvent = eventById.get(plan.eventId);
    if (!otherEvent || ["CANCELLED", "ARCHIVED"].includes(otherEvent.status)) continue;
    const otherPaper = otherEvent.papers.find((item) => item.id === plan.paperId);
    if (!otherPaper || !paperOverlaps(paper, otherPaper)) continue;
    const sharedRoom = plan.roomIds.find((roomId) => roomIds.includes(roomId));
    if (sharedRoom)
      throw new ConflictError(
        `selected room is already reserved for an overlapping paper in ${otherEvent.name}`,
      );
  }
  return selected;
}

function seatSearchFilter(input: Record<string, unknown>) {
  const search = typeof input.search === "string" ? input.search.trim() : "";
  const filter: Record<string, unknown> = {};
  if (search) {
    const safe = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter.$or = [
      { studentName: { $regex: safe, $options: "i" } },
      { admissionNumber: { $regex: safe, $options: "i" } },
      { registrationNumber: { $regex: safe, $options: "i" } },
      { seatLabel: { $regex: safe, $options: "i" } },
    ];
  }
  return filter;
}

function pageSeats(
  rows: PlanningDocument[],
  page: number,
  pageSize: number,
  total: number,
): ExaminationLogisticsWorkspace["seats"] {
  return {
    items: rows.map((row) => fromDocument<ExaminationSeatRecord>(row)),
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

function pageStaff(
  rows: PlanningDocument[],
  page: number,
  pageSize: number,
  total: number,
): ExaminationLogisticsWorkspace["availableStaff"] {
  return {
    items: rows.map((row) => ({
      id: String(row.id),
      fullName: String(row.fullName ?? ""),
      employeeCode: String(row.employeeCode ?? ""),
      staffCategory: row.staffCategory === "TEACHING" ? "TEACHING" : "NON_TEACHING",
      staffType: String(row.staffType ?? "OTHER"),
    })),
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export async function getExaminationLogisticsWorkspace(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationLogisticsDependencies = {},
): Promise<ExaminationLogisticsWorkspace> {
  requireRead(context);
  const input = object(value);
  const eventId = requiredText(input, "eventId");
  const paperId = requiredText(input, "paperId");
  const event = await loadEvent(eventId, context, dependencies);
  getPaper(event, paperId);
  const store = dependencies.store ?? planningStore();
  const tenantId = tenant(context);
  const includeStaff = input.includeStaff === true;
  const staffPage = pageNumber(input.staffPage, 1, 1_000_000);
  const staffPageSize = pageNumber(input.staffPageSize, 50, 100);
  const evaluatorPage = pageNumber(input.evaluatorPage, 1, 1_000_000);
  const evaluatorPageSize = pageNumber(input.evaluatorPageSize, 50, 100);
  const staffSearch = typeof input.staffSearch === "string" ? input.staffSearch.trim() : "";
  const references = includeStaff
    ? (dependencies.references ?? planningReferenceReader())
    : undefined;
  const [rooms, activeRosterCount, roster, planDocument, scopedCandidates] = await Promise.all([
    activeRooms(store, event, tenantId),
    activeCandidateCount(store, eventId, tenantId),
    store.get("examination_rosters", tenantId, rosterId(eventId)),
    store.get("examination_logistics", tenantId, roomPlanId(eventId, paperId)),
    paperCandidateIds(store, tenantId, eventId, getPaper(event, paperId), {
      campusId: event.campusId,
      academicYearId: event.academicYearId,
    }),
  ]);
  const count = scopedCandidates.candidateCount;
  const [availableStaffResult, availableEvaluatorsResult] = references?.listActiveCampusEmployees
    ? await Promise.all([
        references.listActiveCampusEmployees(tenantId, event.campusId, {
          search: staffSearch,
          page: staffPage,
          pageSize: staffPageSize,
        }),
        references.listActiveCampusEmployees(tenantId, event.campusId, {
          search: staffSearch,
          staffCategory: "TEACHING",
          page: evaluatorPage,
          pageSize: evaluatorPageSize,
        }),
      ])
    : [
        { items: [], page: staffPage, pageSize: staffPageSize, total: 0, totalPages: 1 },
        { items: [], page: evaluatorPage, pageSize: evaluatorPageSize, total: 0, totalPages: 1 },
      ];
  const availableStaff = pageStaff(
    availableStaffResult.items,
    availableStaffResult.page,
    availableStaffResult.pageSize,
    availableStaffResult.total,
  );
  const availableEvaluators = pageStaff(
    availableEvaluatorsResult.items,
    availableEvaluatorsResult.page,
    availableEvaluatorsResult.pageSize,
    availableEvaluatorsResult.total,
  );
  const plan = planDocument ? fromLogisticsDocument(planDocument) : null;
  const rosterVersion = roster ? Number(roster.version) : undefined;
  const seatingCurrent = Boolean(
    plan?.seatingGeneration &&
      plan.rosterVersion === rosterVersion &&
      plan.candidateCount === count &&
      activeRosterCount === Number(roster?.candidateCount ?? 0) &&
      JSON.stringify(plan.roomIds) === JSON.stringify(plan.seatingRoomIds),
  );
  const page = pageNumber(input.page, 1, 1_000_000);
  const pageSize = pageNumber(input.pageSize, 50, 100);
  const result = seatingCurrent
    ? await store.listPage(
        "examination_seats",
        tenantId,
        {
          eventId,
          paperId,
          generation: plan!.seatingGeneration,
          ...seatSearchFilter(input),
        },
        { skip: (page - 1) * pageSize, limit: pageSize, sort: { classId: 1, seatLabel: 1 } },
      )
    : { items: [], total: 0 };
  return {
    eventId,
    paperId,
    plan,
    rooms,
    availableStaff,
    availableEvaluators,
    activeCandidateCount: count,
    seatingCurrent,
    seats: pageSeats(result.items, page, pageSize, result.total),
  };
}

export async function saveExaminationLogistics(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationLogisticsDependencies = {},
) {
  requireManage(context);
  const input = object(value);
  const eventId = requiredText(input, "eventId");
  const paperId = requiredText(input, "paperId");
  if (!Array.isArray(input.roomIds) || input.roomIds.some((id) => typeof id !== "string"))
    throw new ValidationError([{ field: "roomIds", message: "select one or more rooms" }]);
  const roomIds = input.roomIds.map((id) => String(id).trim());
  const event = await loadEvent(eventId, context, dependencies);
  if (!["VALIDATED", "PUBLISHED"].includes(event.status))
    throw new ConflictError("validate the examination and freeze its candidate roster first");
  const paper = getPaper(event, paperId);
  const store = dependencies.store ?? planningStore();
  const tenantId = tenant(context);
  const roster = await loadRoster(store, event, tenantId);
  const activeRosterCount = await activeCandidateCount(store, eventId, tenantId);
  if (activeRosterCount !== roster.candidateCount)
    throw new ConflictError("candidate roster count changed; reload the examination roster");
  const expectedScope = { campusId: event.campusId, academicYearId: event.academicYearId };
  const scopedCandidates = await paperCandidateIds(store, tenantId, eventId, paper, expectedScope);
  const candidateCount = scopedCandidates.candidateCount;
  if (candidateCount < 1)
    throw new ConflictError("this paper has no active candidates in its subject offering");
  const id = roomPlanId(eventId, paperId);
  const currentDocument = await store.get("examination_logistics", tenantId, id);
  const current = currentDocument ? fromLogisticsDocument(currentDocument) : null;
  const expected = expectedVersion(input, Boolean(current));
  if (current && current.version !== expected)
    throw new ConflictError("room plan changed; reload it before saving");
  if (!current && expected !== undefined)
    throw new ConflictError("room plan does not exist; reload before saving");
  const invigilatorEmployeeIds = stringIds(
    input.invigilatorEmployeeIds,
    "invigilatorEmployeeIds",
    current?.invigilatorEmployeeIds ?? [],
  );
  const evaluatorEmployeeIds = stringIds(
    input.evaluatorEmployeeIds,
    "evaluatorEmployeeIds",
    current?.evaluatorEmployeeIds ?? [],
  );
  const staffInputProvided =
    input.invigilatorEmployeeIds !== undefined || input.evaluatorEmployeeIds !== undefined;
  if (staffInputProvided)
    await validateStaffAssignments(
      store,
      dependencies.references ?? planningReferenceReader(),
      event,
      paper,
      invigilatorEmployeeIds,
      evaluatorEmployeeIds,
      tenantId,
      current?.id ?? id,
    );
  if (event.mode === "ON_CAMPUS" || roomIds.length)
    await validateRoomSelection(
      store,
      event,
      paper,
      roomIds,
      candidateCount,
      tenantId,
      current?.id,
    );
  else if (!staffInputProvided)
    throw new ValidationError([{ field: "staff", message: "Choose staff for this paper." }]);
  const now = (dependencies.now ?? (() => new Date()))().toISOString();
  const actorId = actor(context);
  const reservationSlots = roomReservationSlots(paper, roomIds);
  const staffChanged =
    JSON.stringify(invigilatorEmployeeIds) !==
      JSON.stringify(current?.invigilatorEmployeeIds ?? []) ||
    JSON.stringify(evaluatorEmployeeIds) !== JSON.stringify(current?.evaluatorEmployeeIds ?? []);
  const historyAction = staffChanged
    ? current && JSON.stringify(current.roomIds) !== JSON.stringify(roomIds)
      ? "LOGISTICS_UPDATED"
      : "STAFF_ASSIGNED"
    : "ROOMS_ASSIGNED";
  if (!current) {
    const record: ExaminationLogisticsRecord = {
      id,
      tenantId,
      eventId,
      paperId,
      campusId: event.campusId,
      roomIds,
      invigilatorEmployeeIds,
      evaluatorEmployeeIds,
      reservationSlots,
      version: 1,
      candidateCount,
      history: [{ version: 1, action: historyAction, actorId, occurredAt: now }],
      createdBy: actorId,
      createdAt: now,
      updatedBy: actorId,
      updatedAt: now,
    };
    try {
      return fromLogisticsDocument(
        await store.insert("examination_logistics", tenantId, { ...record, _id: id }),
      );
    } catch (error) {
      const raced = await store.get("examination_logistics", tenantId, id);
      if (raced) throw new ConflictError("room plan was saved by another user; reload it");
      if (isRoomReservationConflict(error))
        throw new ConflictError("a selected room is already reserved for an overlapping paper");
      throw error;
    }
  }

  const updated: ExaminationLogisticsRecord = {
    ...current,
    roomIds,
    invigilatorEmployeeIds,
    evaluatorEmployeeIds,
    reservationSlots,
    candidateCount,
    version: current.version + 1,
    history: [
      ...current.history,
      { version: current.version + 1, action: historyAction, actorId, occurredAt: now },
    ],
    updatedBy: actorId,
    updatedAt: now,
  };
  let saved;
  try {
    saved = await store.replace("examination_logistics", tenantId, id, current.version, {
      ...updated,
      _id: id,
    });
  } catch (error) {
    if (isRoomReservationConflict(error))
      throw new ConflictError("a selected room is already reserved for an overlapping paper");
    throw error;
  }
  if (!saved) {
    throw new ConflictError("room plan changed; reload it before saving");
  }
  return fromLogisticsDocument(saved);
}

export async function generateExaminationSeating(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationLogisticsDependencies = {},
) {
  requireManage(context);
  const input = object(value);
  const eventId = requiredText(input, "eventId");
  const paperId = requiredText(input, "paperId");
  const version = expectedVersion(input, true)!;
  const event = await loadEvent(eventId, context, dependencies);
  if (!["VALIDATED", "PUBLISHED"].includes(event.status))
    throw new ConflictError("validate the examination and freeze its candidate roster first");
  const paper = getPaper(event, paperId);
  const store = dependencies.store ?? planningStore();
  const tenantId = tenant(context);
  const roster = await loadRoster(store, event, tenantId);
  const id = roomPlanId(eventId, paperId);
  const planDocument = await store.get("examination_logistics", tenantId, id);
  if (!planDocument) throw new ConflictError("assign exam rooms before generating seating");
  const plan = fromLogisticsDocument(planDocument);
  if (plan.version !== version)
    throw new ConflictError("room plan changed; reload before generating seating");
  const activeRosterCount = await activeCandidateCount(store, eventId, tenantId);
  if (activeRosterCount !== roster.candidateCount)
    throw new ConflictError("candidate roster count changed; reload the examination roster");
  const expectedScope = { campusId: event.campusId, academicYearId: event.academicYearId };
  const scopedCandidates = await paperCandidateIds(store, tenantId, eventId, paper, expectedScope);
  const candidateCount = scopedCandidates.candidateCount;
  if (candidateCount < 1)
    throw new ConflictError("this paper has no active candidates in its subject offering");
  if (plan.candidateCount !== candidateCount)
    throw new ConflictError("paper eligibility changed; reload and save room assignments again");
  const rooms = await validateRoomSelection(
    store,
    event,
    paper,
    plan.roomIds,
    candidateCount,
    tenantId,
    plan.id,
  );
  const candidates: ExaminationCandidateRecord[] = [];
  const paperScope = await paperCandidateFilter(store, tenantId, paper, expectedScope);
  let skip = 0;
  while (skip < candidateCount) {
    const batch = await store.listPage(
      "examination_candidates",
      tenantId,
      { eventId, status: "ACTIVE", ...paperScope },
      { skip, limit: 500, sort: { classId: 1, rollNumber: 1, admissionNumber: 1 } },
    );
    candidates.push(...batch.items.map((row) => fromDocument<ExaminationCandidateRecord>(row)));
    skip += batch.items.length;
    if (!batch.items.length) break;
  }
  if (candidates.length !== candidateCount)
    throw new ConflictError("candidate roster changed while seating was being generated");

  const generation =
    dependencies.makeGenerationId?.() ??
    `seat-generation-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const now = (dependencies.now ?? (() => new Date()))().toISOString();
  const seats: PlanningDocument[] = [];
  let roomIndex = 0;
  let usedInRoom = 0;
  for (const candidate of candidates) {
    while (roomIndex < rooms.length && usedInRoom >= rooms[roomIndex]!.capacity) {
      roomIndex += 1;
      usedInRoom = 0;
    }
    const room = rooms[roomIndex];
    if (!room) throw new ConflictError("selected rooms no longer have enough seating capacity");
    usedInRoom += 1;
    const seat: ExaminationSeatRecord = {
      id: `exam_seat_${eventId}_${paperId}_${generation}_${candidate.id}`,
      tenantId,
      eventId,
      paperId,
      generation,
      candidateId: candidate.id,
      studentId: candidate.studentId,
      studentName: candidate.studentName,
      admissionNumber: candidate.admissionNumber,
      registrationNumber: candidate.registrationNumber,
      classId: candidate.classId,
      ...(candidate.sectionId ? { sectionId: candidate.sectionId } : {}),
      ...(candidate.rollNumber ? { rollNumber: candidate.rollNumber } : {}),
      roomId: room.id,
      roomCode: room.code,
      roomName: room.name,
      seatLabel: `${room.code}-${String(usedInRoom).padStart(3, "0")}`,
      createdAt: now,
    };
    seats.push({ ...seat, _id: seat.id });
  }
  for (let offset = 0; offset < seats.length; offset += 100)
    await store.insertMany("examination_seats", tenantId, seats.slice(offset, offset + 100));

  const actorId = actor(context);
  const updated: ExaminationLogisticsRecord = {
    ...plan,
    candidateCount,
    rosterVersion: roster.version,
    seatingGeneration: generation,
    seatingRoomIds: [...plan.roomIds],
    seatingGeneratedBy: actorId,
    seatingGeneratedAt: now,
    version: plan.version + 1,
    history: [
      ...plan.history,
      {
        version: plan.version + 1,
        action: "SEATING_GENERATED",
        actorId,
        occurredAt: now,
        reason: `${candidateCount} seats were assigned across ${rooms.length} rooms`,
      },
    ],
    updatedBy: actorId,
    updatedAt: now,
  };
  const saved = await store.replace("examination_logistics", tenantId, id, plan.version, {
    ...updated,
    _id: id,
  });
  if (!saved)
    throw new ConflictError("room plan changed while seating was generated; reload and try again");
  return fromLogisticsDocument(saved);
}
