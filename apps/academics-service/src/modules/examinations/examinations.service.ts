import { examinationLetterhead } from "./exam-documents";
import { paperComponentNames } from "./paper-components";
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
import { examinationRepository, type ExaminationRepository } from "./examinations.repository";
import type {
  ExaminationEventAction,
  ExaminationEventHistoryRecord,
  ExaminationEventRecord,
  ExaminationEventStatus,
  ExaminationEventValidationIssue,
  ExaminationEventWorkspace,
} from "./examinations.model";
import {
  validateExaminationEventAction,
  validateExaminationEventPage,
  validateSaveExaminationEvent,
} from "./examinations.validator";
import { paperCandidateIds } from "./examination-candidate-scope";
import { loadExaminationPaperScopeLabels } from "./examination-paper-scope";
import { institutionDate } from "./examinations-date";

export interface ExaminationDependencies {
  repository?: ExaminationRepository;
  store?: PlanningStore;
  references?: PlanningReferenceReader;
  now?: () => Date;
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

function campusAllowed(context: RequestContext, campusId: string) {
  const user = context.authContext?.user;
  if (!user) return false;
  if (["TENANT_ADMIN", "ADMIN"].includes(user.role ?? "")) return true;
  return (user.scopes ?? []).some(
    ({ scope }) => scope.scopeType === "TENANT" || scope.campusIds?.includes(campusId),
  );
}

function requireRead(context: RequestContext) {
  const user = context.authContext?.user;
  if (
    !user ||
    (!["TENANT_ADMIN", "ADMIN"].includes(user.role ?? "") &&
      !user.permissions.some((permission) =>
        ["academics.examination.read", "academics.examination.manage"].includes(permission),
      ))
  )
    throw new ForbiddenError("permission academics.examination.read is required");
}

function requireManage(context: RequestContext) {
  const user = context.authContext?.user;
  if (
    !user ||
    (!["TENANT_ADMIN", "ADMIN"].includes(user.role ?? "") &&
      !user.permissions.includes("academics.examination.manage"))
  )
    throw new ForbiddenError("permission academics.examination.manage is required");
}

function history(
  event: ExaminationEventRecord,
  context: RequestContext,
  action: string,
  now: Date,
  status?: { from: ExaminationEventStatus; to: ExaminationEventStatus },
  reason?: string,
): ExaminationEventHistoryRecord {
  return {
    version: event.version + 1,
    action,
    ...(status ? { fromStatus: status.from, toStatus: status.to } : {}),
    ...(reason ? { reason } : {}),
    actorId: actor(context),
    occurredAt: now.toISOString(),
  };
}

async function validateReferences(
  tenantId: string,
  campusId: string,
  academicYearId: string,
  programIds: string[],
  classIds: string[],
  papers: ExaminationEventRecord["papers"],
  store: PlanningStore,
  references: PlanningReferenceReader,
) {
  const [campuses, years, programs, classes, offerings] = await Promise.all([
    references.listCampuses(tenantId),
    references.listAcademicYears(tenantId),
    store.list("academics_programs", tenantId),
    store.list("academics_classes", tenantId),
    store.list("subject_offerings", tenantId),
  ]);
  const campus = campuses.find((item) => item.id === campusId);
  if (!campus) throw new NotFoundError("selected campus was not found");
  const year = years.find((item) => item.id === academicYearId);
  if (!year) throw new NotFoundError("selected academic year was not found");
  const scopedPrograms = programs.filter(
    (item) => item.campusId === campusId && item.status !== "INACTIVE",
  );
  const programIdsInScope = new Set(scopedPrograms.map((item) => item.id));
  for (const programId of programIds) {
    if (!programIdsInScope.has(programId))
      throw new ValidationError([
        { field: "programIds", message: "all selected programmes must belong to this campus" },
      ]);
  }
  const scopedClasses = classes.filter(
    (item) =>
      item.campusId === campusId &&
      (!item.academicYearId || item.academicYearId === academicYearId) &&
      (programIds.length === 0 || !item.programId || programIds.includes(String(item.programId))),
  );
  const classIdsInScope = new Set(scopedClasses.map((item) => item.id));
  for (const classId of classIds) {
    if (!classIdsInScope.has(classId))
      throw new ValidationError([
        { field: "classIds", message: "all selected classes must belong to this campus and year" },
      ]);
  }
  for (const paper of papers) {
    const offering = offerings.find((item) => item.id === paper.subjectOfferingId);
    if (!offering || offering.campusId !== campusId || offering.academicYearId !== academicYearId)
      throw new ValidationError([
        {
          field: "papers",
          message: "each paper must use an offering from the selected campus and year",
        },
      ]);
    const classId = typeof offering.classId === "string" ? offering.classId : undefined;
    const programId = typeof offering.programId === "string" ? offering.programId : undefined;
    if (classId && classIds.length && !classIds.includes(classId))
      throw new ValidationError([
        { field: "papers", message: "paper offerings must match the event class scope" },
      ]);
    if (programId && programIds.length && !programIds.includes(programId))
      throw new ValidationError([
        { field: "papers", message: "paper offerings must match the event programme" },
      ]);
  }
}

function scheduleIssues(
  event: ExaminationEventRecord,
  offeringRows: Array<Record<string, unknown>> = [],
  schemeRows: Array<Record<string, unknown>> = [],
): ExaminationEventValidationIssue[] {
  const issues: ExaminationEventValidationIssue[] = [];
  const scheme = event.examinationSchemeId
    ? schemeRows.find((item) => item.id === event.examinationSchemeId)
    : undefined;
  if (!scheme || scheme.status !== "ACTIVE")
    issues.push({
      code: "EXAMINATION_SCHEME_REQUIRED",
      message: "Select an active examination scheme before validating or publishing this event.",
    });
  else if (
    scheme.campusId !== event.campusId ||
    scheme.academicYearId !== event.academicYearId ||
    (scheme.programId && !event.programIds.includes(String(scheme.programId)))
  )
    issues.push({
      code: "EXAMINATION_SCHEME_SCOPE",
      message:
        "The selected examination scheme does not match this event's campus, year or programme.",
    });
  else {
    const components = Array.isArray(scheme.components)
      ? (scheme.components as Array<Record<string, unknown>>)
      : [];
    const componentIds = new Set(components.map((component) => String(component.id)));
    for (const paper of event.papers) {
      if (!paper.schemeComponentId || !componentIds.has(paper.schemeComponentId))
        issues.push({
          code: "EXAMINATION_COMPONENT_REQUIRED",
          message: "Map this paper to a component in the selected result scheme.",
          paperId: paper.id,
        });
    }
    for (const offeringId of new Set(event.papers.map((paper) => paper.subjectOfferingId))) {
      const group = event.papers.filter((paper) => paper.subjectOfferingId === offeringId);
      for (const component of components) {
        if (
          component.mandatory === false ||
          group.some((p) => p.schemeComponentId === component.id && p.maximumMarks > 0)
        )
          continue;
        const position = event.papers.indexOf(group[0]!) + 1;
        issues.push({
          code: "REQUIRED_RESULT_COMPONENT_UNSCHEDULED",
          message:
            "Paper " +
            position +
            ": add " +
            String(component.name || component.code || "the required component") +
            " for the same subject and group.",
          paperId: group[0]!.id,
        });
      }
    }
  }
  if (event.papers.length === 0)
    issues.push({
      code: "NO_PAPERS",
      message: "Add at least one subject paper before validating.",
    });
  const usedOfferings = new Set<string>();
  for (const paper of event.papers) {
    const key = JSON.stringify([paper.subjectOfferingId, paper.schemeComponentId]);
    if (usedOfferings.has(key))
      issues.push({
        code: "DUPLICATE_OFFERING",
        message: "This subject and component are already scheduled together.",
        paperId: paper.id,
      });
    usedOfferings.add(key);
  }
  const offeringById = new Map(offeringRows.map((item) => [String(item.id), item]));
  const minute = (time: string) => {
    const [hours, minutes] = time.split(":").map(Number);
    return hours! * 60 + minutes!;
  };
  for (const paper of event.papers) {
    const start = minute(paper.startTime);
    if (start + paper.durationMinutes > 24 * 60)
      issues.push({
        code: "SESSION_CROSSES_DAY",
        message: "A paper cannot continue past midnight.",
        paperId: paper.id,
      });
    const offering = offeringById.get(paper.subjectOfferingId);
    for (const other of event.papers) {
      if (other.id <= paper.id || other.examDate !== paper.examDate) continue;
      const otherOffering = offeringById.get(other.subjectOfferingId);
      if (!offering || !otherOffering || String(offering.classId) !== String(otherOffering.classId))
        continue;
      const paperSection = typeof offering.sectionId === "string" ? offering.sectionId : undefined;
      const otherSection =
        typeof otherOffering.sectionId === "string" ? otherOffering.sectionId : undefined;
      if (paperSection && otherSection && paperSection !== otherSection) continue;
      const otherStart = minute(other.startTime);
      if (
        start < otherStart + other.durationMinutes &&
        otherStart < start + paper.durationMinutes
      ) {
        issues.push({
          code: "PAPER_TIME_CONFLICT",
          message: "Two papers for the same class or section overlap.",
          paperId: paper.id,
        });
      }
    }
  }
  return issues;
}

function nextStatus(
  status: ExaminationEventStatus,
  action: ExaminationEventAction,
): ExaminationEventStatus | undefined {
  const transitions: Record<
    ExaminationEventAction,
    Partial<Record<ExaminationEventStatus, ExaminationEventStatus>>
  > = {
    PLAN: { DRAFT: "PLANNED" },
    VALIDATE: { PLANNED: "VALIDATED" },
    PUBLISH: { VALIDATED: "PUBLISHED" },
    START: { PUBLISHED: "IN_PROGRESS" },
    COMPLETE_CONDUCT: { IN_PROGRESS: "EVALUATION_PENDING" },
    CANCEL: {
      DRAFT: "CANCELLED",
      PLANNED: "CANCELLED",
      VALIDATED: "CANCELLED",
      PUBLISHED: "CANCELLED",
    },
  };
  return transitions[action][status];
}

async function requireCompleteExaminationAttendance(
  event: ExaminationEventRecord,
  tenantId: string,
  store: PlanningStore,
) {
  if (!event.papers.length)
    throw new ConflictError(
      "an examination needs at least one scheduled paper before conduct can be completed",
    );
  const roster = await store.get("examination_rosters", tenantId, `exam_roster_${event.id}`);
  if (!roster || !["FROZEN", "AMENDED"].includes(String(roster.status)))
    throw new ConflictError("freeze the candidate roster before completing exam attendance");
  const expectedCandidateCount = Number(roster.candidateCount);
  const pageSize = 500;
  const firstCandidates = await store.listPage(
    "examination_candidates",
    tenantId,
    { eventId: event.id, status: "ACTIVE" },
    { skip: 0, limit: pageSize, sort: { classId: 1, rollNumber: 1, admissionNumber: 1 } },
  );
  if (firstCandidates.total < 1 || firstCandidates.total !== expectedCandidateCount)
    throw new ConflictError(
      "candidate roster changed; reload the roster before completing attendance",
    );
  for (const paper of event.papers) {
    const scopedCandidates = await paperCandidateIds(store, tenantId, event.id, paper, {
      campusId: event.campusId,
      academicYearId: event.academicYearId,
    });
    if (scopedCandidates.candidateCount < 1)
      throw new ConflictError(
        `${paper.subjectName ?? "this paper"} has no active candidates in its subject offering`,
      );
    for (let offset = 0; offset < scopedCandidates.candidateIds.length; offset += pageSize) {
      const candidateIds = scopedCandidates.candidateIds.slice(offset, offset + pageSize);
      const recorded = await store.listPage(
        "examination_attendance",
        tenantId,
        {
          eventId: event.id,
          paperId: paper.id,
          candidateId: { $in: candidateIds },
        },
        { skip: 0, limit: candidateIds.length, sort: { candidateId: 1 } },
      );
      if (recorded.total !== candidateIds.length)
        throw new ConflictError(
          `record attendance for every eligible candidate in ${paper.subjectName ?? "this paper"} before completing exam conduct`,
        );
    }
  }
}

export async function listExaminationEventPage(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationDependencies = {},
) {
  requireRead(context);
  const tenantId = tenant(context);
  const filter = validateExaminationEventPage(value);
  const user = context.authContext!.user!;
  const tenantWide =
    ["TENANT_ADMIN", "ADMIN"].includes(user.role ?? "") ||
    (user.scopes ?? []).some(({ scope }) => scope.scopeType === "TENANT");
  if (filter.campusId && !campusAllowed(context, filter.campusId))
    throw new ForbiddenError("examination events are outside the user's campus scope");
  const campusIds = tenantWide
    ? undefined
    : [...new Set((user.scopes ?? []).flatMap(({ scope }) => scope.campusIds ?? []))];
  if (!tenantWide && campusIds?.length === 0)
    throw new ForbiddenError("no campus scope is assigned to this account");
  let sectionOfferingIds: string[] | undefined;
  if (filter.sectionId) {
    if (!filter.classId)
      throw new ValidationError([
        { field: "classId", message: "classId is required when filtering by sectionId" },
      ]);
    const store = dependencies.store ?? planningStore();
    const section = await store.get("academics_sections", tenantId, filter.sectionId);
    if (
      !section ||
      section.classId !== filter.classId ||
      (filter.campusId && section.campusId !== filter.campusId) ||
      !campusAllowed(context, String(section.campusId ?? ""))
    )
      throw new ValidationError([
        { field: "sectionId", message: "sectionId must belong to the selected class and campus" },
      ]);
    const offerings = await store.list("subject_offerings", tenantId, {
      ...(filter.campusId ? { campusId: filter.campusId } : {}),
      ...(filter.academicYearId ? { academicYearId: filter.academicYearId } : {}),
    });
    sectionOfferingIds = offerings
      .filter(
        (offering) =>
          offering.sectionId === section.id ||
          (!offering.sectionId && offering.classId === filter.classId),
      )
      .map((offering) => offering.id);
    if (!sectionOfferingIds.length)
      return {
        items: [],
        page: filter.page,
        pageSize: filter.pageSize,
        total: 0,
        totalPages: 1,
      };
  }
  const page = await (dependencies.repository ?? examinationRepository()).listPage(tenantId, {
    ...filter,
    ...(sectionOfferingIds ? { sectionOfferingIds } : {}),
    ...(!filter.campusId && campusIds ? { campusIds } : {}),
  });
  return {
    ...page,
    items: page.items.map((event) => ({ ...event, papers: [], paperCount: event.papers.length })),
  };
}

export async function getExaminationEventWorkspace(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationDependencies = {},
): Promise<ExaminationEventWorkspace> {
  requireRead(context);
  const input = value as { id?: unknown; includeLetterhead?: boolean };
  const id = typeof input?.id === "string" ? input.id.trim() : "";
  if (!id) throw new ValidationError([{ field: "id", message: "id is required" }]);
  const event = await (dependencies.repository ?? examinationRepository()).get(tenant(context), id);
  if (!event) throw new NotFoundError("examination event was not found");
  if (!campusAllowed(context, event.campusId))
    throw new ForbiddenError("examination event is outside the user's campus scope");
  const store = dependencies.store ?? planningStore();
  const [offerings, schemes, curriculumSubjects, catalogue] = await Promise.all([
    store.list("subject_offerings", event.tenantId),
    store.list("examination_schemes", event.tenantId),
    store.list("curriculum_subjects", event.tenantId),
    store.list("subject_catalogue", event.tenantId),
  ]);
  const scopeLabels = await loadExaminationPaperScopeLabels(
    store,
    event.tenantId,
    event.papers.map((paper) => paper.subjectOfferingId),
    { offerings, curriculumSubjects, catalogue },
  );
  const documentPrograms = [
    ...new Set([
      ...event.programIds,
      ...Array.from(scopeLabels.values())
        .map((scope) => scope.programId)
        .filter((id): id is string => !!id),
    ]),
  ];
  const componentName = paperComponentNames(schemes, event.campusId, event.academicYearId);
  const eventWithSubjectNames = {
    ...(input.includeLetterhead
      ? { letterhead: await examinationLetterhead(event, store, documentPrograms) }
      : {}),
    ...event,
    papers: event.papers.map((paper) => {
      const name = componentName(event.examinationSchemeId, paper.schemeComponentId);
      return {
        ...paper,
        ...(name ? { componentName: name } : {}),
        subjectName: scopeLabels.get(paper.subjectOfferingId)?.subjectName ?? "Subject",
        ...scopeLabels.get(paper.subjectOfferingId),
      };
    }),
  };
  return {
    event: { ...eventWithSubjectNames, paperCount: event.papers.length },
    issues: scheduleIssues(event, offerings, schemes),
    canManage:
      ["TENANT_ADMIN", "ADMIN"].includes(context.authContext?.user?.role ?? "") ||
      Boolean(context.authContext?.user?.permissions.includes("academics.examination.manage")),
  };
}

export async function saveExaminationEvent(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationDependencies = {},
) {
  requireManage(context);
  const input = validateSaveExaminationEvent(value);
  if (!campusAllowed(context, input.campusId))
    throw new ForbiddenError("examination event is outside the user's campus scope");
  const tenantId = tenant(context);
  const repository = dependencies.repository ?? examinationRepository();
  const existing = input.id ? await repository.get(tenantId, input.id) : null;
  if (input.id && !existing) throw new NotFoundError("examination event was not found");
  if (existing && existing.status !== "DRAFT" && existing.status !== "PLANNED")
    throw new ConflictError("only draft or planned examination events can be edited");
  if (existing && existing.campusId !== input.campusId)
    throw new ValidationError([
      { field: "campusId", message: "campus cannot be changed after creation" },
    ]);
  if (existing && input.expectedVersion !== existing.version)
    throw new ConflictError("examination event version is stale; reload and try again");
  if (existing && input.expectedVersion === undefined)
    throw new ValidationError([
      { field: "expectedVersion", message: "expectedVersion is required when editing" },
    ]);

  const store = dependencies.store ?? planningStore();
  const references = dependencies.references ?? planningReferenceReader();
  let papers = input.papers;
  if (input.examinationSchemeId) {
    const scheme = await store.get("examination_schemes", tenantId, input.examinationSchemeId);
    if (scheme) {
      const components = Array.isArray(scheme.components)
        ? (scheme.components as Array<Record<string, unknown>>)
        : [];
      const componentIds = new Set(components.map((component) => String(component.id)));
      papers = input.papers.map((paper) => {
        if (paper.schemeComponentId && !componentIds.has(paper.schemeComponentId))
          throw new ValidationError([
            {
              field: "papers.schemeComponentId",
              message: "selected result component is not part of this examination scheme",
            },
          ]);
        if (!paper.schemeComponentId && components.length === 1) {
          const componentId = String(components[0]?.id ?? "");
          return componentId ? { ...paper, schemeComponentId: componentId } : paper;
        }
        return paper;
      });
    }
  }
  await validateReferences(
    tenantId,
    input.campusId,
    input.academicYearId,
    input.programIds,
    input.classIds,
    papers,
    store,
    references,
  );
  const nameKey = input.name.normalize("NFKC").trim().toLocaleLowerCase();
  const duplicate = (
    await store.list("examination_events", tenantId, {
      campusId: input.campusId,
      academicYearId: input.academicYearId,
      nameKey,
    })
  ).find((item) => item.id !== existing?.id);
  if (duplicate)
    throw new ConflictError(
      "an examination with this name already exists for this campus and year",
    );

  const now = (dependencies.now ?? (() => new Date()))();
  const id = existing?.id ?? `exam_${crypto.randomUUID()}`;
  const next: ExaminationEventRecord = {
    id,
    tenantId,
    campusId: input.campusId,
    academicYearId: input.academicYearId,
    programIds: input.programIds,
    classIds: input.classIds,
    name: input.name,
    nameKey,
    eventType: input.eventType,
    mode: input.mode,
    ...(input.examinationSchemeId ? { examinationSchemeId: input.examinationSchemeId } : {}),
    startDate: input.startDate,
    endDate: input.endDate,
    ...(input.attendanceFrom && input.attendanceTo
      ? { attendanceFrom: input.attendanceFrom, attendanceTo: input.attendanceTo }
      : {}),
    papers,
    status: existing?.status ?? "DRAFT",
    version: (existing?.version ?? 0) + 1,
    history: existing?.history ?? [],
    createdBy: existing?.createdBy ?? actor(context),
    createdAt: existing?.createdAt ?? now.toISOString(),
    updatedBy: actor(context),
    updatedAt: now.toISOString(),
  };
  next.history = [
    ...next.history,
    history(existing ?? { ...next, version: 0 }, context, existing ? "UPDATED" : "CREATED", now),
  ];
  const saved = await repository.save(next, existing?.version);
  return { ...saved, paperCount: saved.papers.length };
}

export async function deleteExaminationEvent(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationDependencies = {},
) {
  requireManage(context);
  const input = value as { id?: unknown; expectedVersion?: unknown };
  const id = typeof input?.id === "string" ? input.id.trim() : "";
  const expectedVersion = Number(input?.expectedVersion);
  if (!id || !Number.isInteger(expectedVersion) || expectedVersion < 1)
    throw new ValidationError([{ field: "id", message: "id and expectedVersion are required" }]);
  const repository = dependencies.repository ?? examinationRepository();
  const event = await repository.get(tenant(context), id);
  if (!event) return false;
  if (!campusAllowed(context, event.campusId))
    throw new ForbiddenError("examination event is outside the user's campus scope");
  if (event.status !== "DRAFT")
    throw new ConflictError("only a draft examination event can be deleted");
  return repository.delete(tenant(context), id, expectedVersion);
}

async function requireCurrentSeating(
  event: ExaminationEventRecord,
  roster: PlanningDocument,
  tenantId: string,
  store: PlanningStore,
) {
  if (!event.papers.length)
    throw new ConflictError("add examination papers before publishing or starting the event");
  if (event.mode !== "ON_CAMPUS") {
    // Remote and external sittings still need an eligible roster for every paper.
    const total = await store.listPage(
      "examination_candidates",
      tenantId,
      { eventId: event.id, status: "ACTIVE" },
      { skip: 0, limit: 1, sort: { id: 1 } },
    );
    if (total.total !== Number(roster.candidateCount))
      throw new ConflictError("candidate roster changed; reload it before continuing");
    for (const paper of event.papers) {
      const eligible = await paperCandidateIds(store, tenantId, event.id, paper, {
        campusId: event.campusId,
        academicYearId: event.academicYearId,
      });
      if (!eligible.candidateCount)
        throw new ConflictError("Each paper must have at least one eligible candidate.");
    }
    return;
  }
  const plans = await Promise.all(
    event.papers.map((paper) =>
      store.get("examination_logistics", tenantId, `exam_logistics_${event.id}_${paper.id}`),
    ),
  );
  const rosterVersion = Number(roster.version);
  const [activeCandidates, scopedCandidates] = await Promise.all([
    store.listPage(
      "examination_candidates",
      tenantId,
      { eventId: event.id, status: "ACTIVE" },
      { skip: 0, limit: 1, sort: { id: 1 } },
    ),
    Promise.all(
      event.papers.map((paper) =>
        paperCandidateIds(store, tenantId, event.id, paper, {
          campusId: event.campusId,
          academicYearId: event.academicYearId,
        }),
      ),
    ),
  ]);
  const seatingReady =
    activeCandidates.total === Number(roster.candidateCount) &&
    plans.every(
      (plan, index) =>
        plan &&
        typeof plan.seatingGeneration === "string" &&
        Number(plan.rosterVersion) === rosterVersion &&
        Number(plan.candidateCount) === scopedCandidates[index]?.candidateCount &&
        Array.isArray(plan.roomIds) &&
        JSON.stringify(plan.roomIds) === JSON.stringify(plan.seatingRoomIds),
    );
  if (!seatingReady)
    throw new ConflictError(
      "assign rooms and generate a current seating plan for every paper before publishing or starting the examination",
    );
}

export async function transitionExaminationEvent(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationDependencies = {},
) {
  requireManage(context);
  const input = validateExaminationEventAction(value);
  const tenantId = tenant(context);
  const repository = dependencies.repository ?? examinationRepository();
  const event = await repository.get(tenantId, input.id);
  if (!event) throw new NotFoundError("examination event was not found");
  if (!campusAllowed(context, event.campusId))
    throw new ForbiddenError("examination event is outside the user's campus scope");
  if (event.version !== input.expectedVersion)
    throw new ConflictError("examination event version is stale; reload and try again");
  const target = nextStatus(event.status, input.action);
  if (!target)
    throw new ConflictError(
      `cannot ${input.action.toLowerCase()} an event in ${event.status} state`,
    );
  if (input.action === "CANCEL" && !input.reason)
    throw new ValidationError([{ field: "reason", message: "a cancellation reason is required" }]);
  // A previously validated schedule can be incomplete after a scheme change.
  // Recheck it before releasing the timetable and again before taking attendance.
  if (["PLAN", "VALIDATE", "PUBLISH", "START"].includes(input.action)) {
    const store = dependencies.store ?? planningStore();
    const [offerings, scheme] = await Promise.all([
      store.list("subject_offerings", tenantId, {
        _id: { $in: [...new Set(event.papers.map((paper) => paper.subjectOfferingId))] },
      }),
      event.examinationSchemeId
        ? store.get("examination_schemes", tenantId, event.examinationSchemeId)
        : null,
    ]);
    const issues = scheduleIssues(event, offerings, scheme ? [scheme] : []);
    if (issues.length)
      throw new ValidationError(
        issues.map((issue) => ({ field: "papers", message: issue.message })),
      );
  }
  if (input.action === "PUBLISH") {
    const store = dependencies.store ?? planningStore();
    const roster = await store.get("examination_rosters", tenantId, `exam_roster_${event.id}`);
    if (
      !roster ||
      !["FROZEN", "AMENDED"].includes(String(roster.status)) ||
      Number(roster.candidateCount) < 1
    )
      throw new ConflictError(
        "freeze a non-empty candidate roster before publishing the examination timetable",
      );
    await requireCurrentSeating(event, roster, tenantId, store);
  }
  if (input.action === "START") {
    const store = dependencies.store ?? planningStore();
    const roster = await store.get("examination_rosters", tenantId, `exam_roster_${event.id}`);
    if (
      !roster ||
      !["FROZEN", "AMENDED"].includes(String(roster.status)) ||
      Number(roster.candidateCount) < 1
    )
      throw new ConflictError(
        "a non-empty frozen candidate roster is required to start the examination",
      );
    await requireCurrentSeating(event, roster, tenantId, store);
    const now = institutionDate((dependencies.now ?? (() => new Date()))());
    if (now < event.startDate || now > event.endDate)
      throw new ConflictError(
        "the examination event can start only within its scheduled date range",
      );
  }
  if (input.action === "COMPLETE_CONDUCT") {
    await requireCompleteExaminationAttendance(
      event,
      tenantId,
      dependencies.store ?? planningStore(),
    );
  }
  const now = (dependencies.now ?? (() => new Date()))();
  const updated: ExaminationEventRecord = {
    ...event,
    status: target,
    version: event.version + 1,
    updatedBy: actor(context),
    updatedAt: now.toISOString(),
    history: [
      ...event.history,
      history(event, context, input.action, now, { from: event.status, to: target }, input.reason),
    ],
  };
  const saved = await repository.save(updated, event.version);
  return { ...saved, paperCount: saved.papers.length };
}
