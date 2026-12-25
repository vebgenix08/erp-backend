import { loadPortraits, ticketCandidates } from "./exam-documents";
import type { RequestContext } from "@school-erp/api";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@school-erp/errors";
import { studentRepository, type StudentRepository } from "../students/students.repository";
import type { StudentWithEnrollment } from "../students/students.model";
import {
  planningStore,
  type PlanningDocument,
  type PlanningStore,
} from "../planning-store/planning-store.repository";
import {
  PlanningExaminationRepository,
  type ExaminationRepository,
} from "./examinations.repository";
import type { ExaminationEventRecord } from "./examinations.model";
import type {
  ExaminationCandidateRecord,
  ExaminationRosterRecord,
} from "./examination-rosters.model";

export interface ExaminationRosterDependencies {
  portraits?: typeof loadPortraits;
  store?: PlanningStore;
  events?: ExaminationRepository;
  students?: StudentRepository;
  now?: () => Date;
}

const fromDocument = <T>(document: PlanningDocument) => {
  const { _id: _ignored, ...record } = document;
  return structuredClone(record) as unknown as T;
};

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

async function getEvent(
  eventId: string,
  context: RequestContext,
  dependencies: ExaminationRosterDependencies,
) {
  const store = dependencies.store ?? planningStore();
  const event = await (dependencies.events ?? new PlanningExaminationRepository(store)).get(
    tenant(context),
    eventId,
  );
  if (!event) throw new NotFoundError("examination event was not found");
  if (!campusAllowed(context, event.campusId))
    throw new ForbiddenError("examination event is outside the user's campus scope");
  return event;
}

function rosterId(eventId: string) {
  return `exam_roster_${eventId}`;
}

function candidateId(eventId: string, enrollmentId: string) {
  return `exam_candidate_${eventId}_${enrollmentId}`;
}

function candidateSnapshot(
  event: ExaminationEventRecord,
  roster: ExaminationRosterRecord,
  row: StudentWithEnrollment,
  actorId: string,
  now: Date,
  action: "FROZEN" | "ADDED",
  reason?: string,
): ExaminationCandidateRecord {
  return {
    id: candidateId(event.id, row.enrollment.id),
    tenantId: event.tenantId,
    eventId: event.id,
    rosterId: roster.id,
    enrollmentId: row.enrollment.id,
    studentId: row.student.id,
    campusId: row.enrollment.campusId,
    academicYearId: row.enrollment.academicYearId,
    programId: row.enrollment.programId,
    classId: row.enrollment.classId,
    ...(row.enrollment.sectionId ? { sectionId: row.enrollment.sectionId } : {}),
    studentName: row.student.name,
    admissionNumber: row.student.admissionNumber,
    registrationNumber: row.student.registrationNumber,
    ...(row.enrollment.rollNumber ? { rollNumber: row.enrollment.rollNumber } : {}),
    status: "ACTIVE",
    version: 1,
    history: [
      {
        version: 1,
        action,
        actorId,
        occurredAt: now.toISOString(),
        ...(reason ? { reason } : {}),
      },
    ],
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
}

async function eligibleStudents(event: ExaminationEventRecord, repository: StudentRepository) {
  const rows: StudentWithEnrollment[] = [];
  const pageSize = 1000;
  let page = 1;
  let totalPages = 1;
  do {
    const result = await repository.listPage(event.tenantId, {
      campusId: event.campusId,
      academicYearId: event.academicYearId,
      status: "ACTIVE",
      page,
      pageSize,
      sortBy: "name",
      sortDirection: "ASC",
    });
    rows.push(
      ...result.items.filter(
        ({ enrollment }) =>
          (!event.classIds.length || event.classIds.includes(enrollment.classId)) &&
          (!event.programIds.length || event.programIds.includes(enrollment.programId)),
      ),
    );
    totalPages = result.totalPages;
    page += 1;
  } while (page <= totalPages);
  return rows;
}

function requireRosterAmendmentWindow(event: ExaminationEventRecord) {
  if (!["VALIDATED", "PUBLISHED"].includes(event.status))
    throw new ConflictError("candidate changes are closed after the examination starts");
}

async function persistRosterAmendment(
  store: PlanningStore,
  tenantId: string,
  eventId: string,
  action: "ADD" | "WITHDRAW",
  actorId: string,
  reason: string,
  occurredAt: string,
) {
  const id = rosterId(eventId);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const currentDocument = await store.get("examination_rosters", tenantId, id);
    if (!currentDocument) throw new ConflictError("candidate roster no longer exists");
    const current = fromDocument<ExaminationRosterRecord>(currentDocument);
    const activeCount = (
      await store.list("examination_candidates", tenantId, { eventId, status: "ACTIVE" })
    ).length;
    const nextVersion = current.version + 1;
    const updated: ExaminationRosterRecord = {
      ...current,
      status: "AMENDED",
      candidateCount: activeCount,
      version: nextVersion,
      updatedAt: occurredAt,
      history: [...current.history, { version: nextVersion, action, actorId, occurredAt, reason }],
    };
    const saved = await store.replace("examination_rosters", tenantId, id, current.version, {
      ...updated,
      _id: id,
    });
    if (saved) return fromDocument<ExaminationRosterRecord>(saved);
  }
  throw new ConflictError("candidate roster changed repeatedly; reload and try again");
}

export async function getExaminationRosterWorkspace(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationRosterDependencies = {},
) {
  requireRead(context);
  const input = value as {
    eventId?: unknown;
    includeHallTickets?: boolean;
    page?: unknown;
    pageSize?: unknown;
    search?: unknown;
    classId?: unknown;
    status?: unknown;
  };
  const eventId = typeof input?.eventId === "string" ? input.eventId.trim() : "";
  if (!eventId) throw new ValidationError([{ field: "eventId", message: "eventId is required" }]);
  const page = Math.max(1, Math.floor(Number(input.page) || 1));
  const pageSize = Math.min(100, Math.max(1, Math.floor(Number(input.pageSize) || 25)));
  const event = await getEvent(eventId, context, dependencies);
  const store = dependencies.store ?? planningStore();
  const rosterDocument = await store.get(
    "examination_rosters",
    tenant(context),
    rosterId(event.id),
  );
  const roster = rosterDocument ? fromDocument<ExaminationRosterRecord>(rosterDocument) : null;
  if (!roster)
    return {
      eventId: event.id,
      roster: null,
      candidates: { items: [], page, pageSize, total: 0, totalPages: 1 },
    };
  const search = typeof input.search === "string" ? input.search.trim() : "";
  const status =
    input.status === "WITHDRAWN" ? "WITHDRAWN" : input.status === "ACTIVE" ? "ACTIVE" : undefined;
  const filter: Record<string, unknown> = {
    eventId: event.id,
    ...(input.classId ? { classId: String(input.classId) } : {}),
    ...(status ? { status } : {}),
    ...(search
      ? {
          $or: ["studentName", "admissionNumber", "registrationNumber"].map((field) => ({
            [field]: { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" },
          })),
        }
      : {}),
  };
  if (input.includeHallTickets) filter.status = "ACTIVE";
  const result = await store.listPage("examination_candidates", tenant(context), filter, {
    sort: { classId: 1, sectionId: 1, rollNumber: 1, studentName: 1, _id: 1 },
    skip: (page - 1) * pageSize,
    limit: pageSize,
  });
  const candidates = result.items.map((row) => fromDocument<ExaminationCandidateRecord>(row));
  const allowPhotos =
    isAdmin(context) ||
    context.authContext?.user?.permissions.some((permission) =>
      ["academics.examination.manage", "academics.student.read"].includes(permission),
    );
  const items = input.includeHallTickets
    ? await ticketCandidates(
        store,
        event,
        candidates,
        allowPhotos ? (dependencies.portraits ?? loadPortraits) : undefined,
      )
    : candidates;
  return {
    eventId: event.id,
    roster,
    candidates: {
      items,
      page,
      pageSize,
      total: result.total,
      totalPages: Math.max(1, Math.ceil(result.total / pageSize)),
    },
  };
}

export async function freezeExaminationRoster(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationRosterDependencies = {},
) {
  requireManage(context);
  const input = value as { eventId?: unknown; expectedEventVersion?: unknown };
  const eventId = typeof input?.eventId === "string" ? input.eventId.trim() : "";
  const expectedEventVersion = Number(input?.expectedEventVersion);
  if (!eventId || !Number.isInteger(expectedEventVersion) || expectedEventVersion < 1)
    throw new ValidationError([
      { field: "input", message: "eventId and expectedEventVersion are required" },
    ]);
  const event = await getEvent(eventId, context, dependencies);
  if (event.version !== expectedEventVersion)
    throw new ConflictError("examination event changed; reload before freezing candidates");
  if (event.status !== "VALIDATED")
    throw new ConflictError("validate the examination timetable before freezing candidates");
  if (!event.examinationSchemeId)
    throw new ValidationError([
      { field: "examinationSchemeId", message: "select an active result scheme first" },
    ]);
  const store = dependencies.store ?? planningStore();
  const schemeDocument = await store.get(
    "examination_schemes",
    tenant(context),
    event.examinationSchemeId,
  );
  if (
    !schemeDocument ||
    schemeDocument.status !== "ACTIVE" ||
    schemeDocument.campusId !== event.campusId ||
    schemeDocument.academicYearId !== event.academicYearId ||
    (schemeDocument.programId && !event.programIds.includes(String(schemeDocument.programId)))
  )
    throw new ValidationError([
      {
        field: "examinationSchemeId",
        message: "an active result scheme matching this exam is required",
      },
    ]);
  const rosterKey = rosterId(event.id);
  const existingRoster = await store.get("examination_rosters", tenant(context), rosterKey);
  if (existingRoster) return fromDocument<ExaminationRosterRecord>(existingRoster);

  const now = (dependencies.now ?? (() => new Date()))();
  const actorId = actor(context);
  const shell: ExaminationRosterRecord = {
    id: rosterKey,
    tenantId: event.tenantId,
    eventId: event.id,
    campusId: event.campusId,
    academicYearId: event.academicYearId,
    status: "FROZEN",
    version: 1,
    candidateCount: 0,
    frozenBy: actorId,
    frozenAt: now.toISOString(),
    history: [{ version: 1, action: "FREEZE_STARTED", actorId, occurredAt: now.toISOString() }],
    updatedAt: now.toISOString(),
  };
  const students = await eligibleStudents(
    event,
    dependencies.students ?? (await studentRepository()),
  );
  if (!students.length)
    throw new ValidationError([
      {
        field: "eventId",
        message: "no active students are enrolled in the selected examination scope",
      },
    ]);

  // Candidate ids are deterministic. If the invocation fails mid-batch, a retry reuses the
  // already-written snapshots and fills only the missing candidate records.
  const chunks: StudentWithEnrollment[][] = [];
  for (let offset = 0; offset < students.length; offset += 100)
    chunks.push(students.slice(offset, offset + 100));
  for (const chunk of chunks) {
    const toInsert: PlanningDocument[] = [];
    for (const row of chunk) {
      const candidate = candidateSnapshot(event, shell, row, actorId, now, "FROZEN");
      const existing = await store.get("examination_candidates", tenant(context), candidate.id);
      if (!existing) toInsert.push({ ...candidate, _id: candidate.id });
    }
    if (toInsert.length)
      await store.insertMany("examination_candidates", tenant(context), toInsert);
  }

  const activeCandidates = await store.list("examination_candidates", tenant(context), {
    eventId: event.id,
    status: "ACTIVE",
  });
  shell.candidateCount = activeCandidates.length;
  shell.history = [
    {
      version: 1,
      action: "FROZEN",
      actorId,
      occurredAt: now.toISOString(),
      reason: `${shell.candidateCount} active enrolments were snapshotted`,
    },
  ];
  try {
    return fromDocument<ExaminationRosterRecord>(
      await store.insert("examination_rosters", tenant(context), { ...shell, _id: shell.id }),
    );
  } catch (error) {
    const recovered = await store.get("examination_rosters", tenant(context), rosterKey);
    if (recovered) return fromDocument<ExaminationRosterRecord>(recovered);
    throw error;
  }
}

export async function amendExaminationRoster(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationRosterDependencies = {},
) {
  requireManage(context);
  const input = value as {
    eventId?: unknown;
    candidateId?: unknown;
    studentId?: unknown;
    action?: unknown;
    expectedVersion?: unknown;
    reason?: unknown;
  };
  const eventId = typeof input?.eventId === "string" ? input.eventId.trim() : "";
  const action = input?.action === "ADD" || input?.action === "WITHDRAW" ? input.action : "";
  const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
  const expectedVersion = Number(input?.expectedVersion);
  if (!eventId || !action || !reason || !Number.isInteger(expectedVersion) || expectedVersion < 1)
    throw new ValidationError([
      {
        field: "input",
        message: "event, action, expected version and an audit reason are required",
      },
    ]);
  const event = await getEvent(eventId, context, dependencies);
  requireRosterAmendmentWindow(event);
  const store = dependencies.store ?? planningStore();
  const rosterDocument = await store.get(
    "examination_rosters",
    tenant(context),
    rosterId(event.id),
  );
  if (!rosterDocument) throw new ConflictError("freeze the candidate roster before amending it");
  const roster = fromDocument<ExaminationRosterRecord>(rosterDocument);
  if (roster.version !== expectedVersion)
    throw new ConflictError("candidate roster version is stale; reload and try again");
  const now = (dependencies.now ?? (() => new Date()))();
  const actorId = actor(context);

  if (action === "ADD") {
    const studentId = typeof input.studentId === "string" ? input.studentId.trim() : "";
    if (!studentId)
      throw new ValidationError([{ field: "studentId", message: "studentId is required" }]);
    const row = await (dependencies.students ?? (await studentRepository())).getById(
      tenant(context),
      studentId,
    );
    if (!row || row.student.status !== "ACTIVE" || row.enrollment.status !== "ACTIVE")
      throw new NotFoundError("an active student enrolment was not found");
    if (
      row.enrollment.campusId !== event.campusId ||
      row.enrollment.academicYearId !== event.academicYearId ||
      (event.classIds.length > 0 && !event.classIds.includes(row.enrollment.classId)) ||
      (event.programIds.length > 0 && !event.programIds.includes(row.enrollment.programId))
    )
      throw new ValidationError([
        { field: "studentId", message: "student is outside this examination scope" },
      ]);
    const id = candidateId(event.id, row.enrollment.id);
    const currentDocument = await store.get("examination_candidates", tenant(context), id);
    if (currentDocument) {
      const current = fromDocument<ExaminationCandidateRecord>(currentDocument);
      if (current.status === "ACTIVE")
        throw new ConflictError("student is already on this candidate roster");
      const restored: ExaminationCandidateRecord = {
        ...current,
        status: "ACTIVE",
        version: current.version + 1,
        updatedAt: now.toISOString(),
        history: [
          ...current.history,
          {
            version: current.version + 1,
            action: "ADDED",
            actorId,
            occurredAt: now.toISOString(),
            reason,
          },
        ],
      };
      const saved = await store.replace(
        "examination_candidates",
        tenant(context),
        id,
        current.version,
        { ...restored, _id: id },
      );
      if (!saved) throw new ConflictError("candidate changed while it was being restored");
    } else {
      const added = candidateSnapshot(event, roster, row, actorId, now, "ADDED", reason);
      await store.insert("examination_candidates", tenant(context), { ...added, _id: id });
    }
  } else {
    const id = typeof input.candidateId === "string" ? input.candidateId.trim() : "";
    if (!id)
      throw new ValidationError([{ field: "candidateId", message: "candidateId is required" }]);
    const candidateDocument = await store.get("examination_candidates", tenant(context), id);
    if (!candidateDocument) throw new NotFoundError("candidate was not found");
    const candidate = fromDocument<ExaminationCandidateRecord>(candidateDocument);
    if (candidate.eventId !== event.id)
      throw new NotFoundError("candidate was not found in this examination");
    if (candidate.status !== "ACTIVE") throw new ConflictError("candidate is already withdrawn");
    const updated: ExaminationCandidateRecord = {
      ...candidate,
      status: "WITHDRAWN",
      version: candidate.version + 1,
      updatedAt: now.toISOString(),
      history: [
        ...candidate.history,
        {
          version: candidate.version + 1,
          action: "WITHDRAWN",
          actorId,
          occurredAt: now.toISOString(),
          reason,
        },
      ],
    };
    const saved = await store.replace(
      "examination_candidates",
      tenant(context),
      id,
      candidate.version,
      { ...updated, _id: id },
    );
    if (!saved) throw new ConflictError("candidate changed while it was being withdrawn");
  }

  return persistRosterAmendment(
    store,
    tenant(context),
    event.id,
    action,
    actorId,
    reason,
    now.toISOString(),
  );
}
