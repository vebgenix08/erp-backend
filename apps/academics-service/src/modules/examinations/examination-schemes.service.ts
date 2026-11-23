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
import type {
  ExaminationSchemeHistoryEntry,
  ExaminationSchemeRecord,
  ExaminationSchemeStatus,
} from "./examination-schemes.model";
import {
  validateExaminationSchemePage,
  validateSaveExaminationScheme,
} from "./examination-schemes.validator";

export interface ExaminationSchemeDependencies {
  store?: PlanningStore;
  references?: PlanningReferenceReader;
  now?: () => Date;
}

const fromDocument = (document: PlanningDocument) => {
  const { _id: _ignored, ...record } = document;
  return structuredClone({
    ...record,
    absentTreatment: record.absentTreatment ?? "WITHHOLD",
    exemptTreatment: record.exemptTreatment ?? "WITHHOLD",
    resultAggregation:
      record.resultAggregation ??
      (record.scoringModel === "CREDITS" ? "CREDIT_WEIGHTED" : "EQUAL_SUBJECT"),
  }) as unknown as ExaminationSchemeRecord;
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

function admin(context: RequestContext) {
  return ["TENANT_ADMIN", "ADMIN"].includes(context.authContext?.user?.role ?? "");
}

function campusAllowed(context: RequestContext, campusId: string) {
  if (admin(context)) return true;
  return (context.authContext?.user?.scopes ?? []).some(
    ({ scope }) => scope.scopeType === "TENANT" || scope.campusIds?.includes(campusId),
  );
}

function requireRead(context: RequestContext) {
  const user = context.authContext?.user;
  if (
    !user ||
    (!admin(context) &&
      !user.permissions.some((permission) =>
        ["academics.examination.read", "academics.examination.manage"].includes(permission),
      ))
  )
    throw new ForbiddenError("permission academics.examination.read is required");
}

function requireManage(context: RequestContext) {
  const user = context.authContext?.user;
  if (!user || (!admin(context) && !user.permissions.includes("academics.examination.manage")))
    throw new ForbiddenError("permission academics.examination.manage is required");
}

function addHistory(
  record: ExaminationSchemeRecord,
  actorId: string,
  action: string,
  now: Date,
  reason?: string,
): ExaminationSchemeHistoryEntry[] {
  return [
    ...record.history,
    {
      version: record.version,
      action,
      actorId,
      occurredAt: now.toISOString(),
      ...(reason ? { reason } : {}),
    },
  ];
}

export async function listExaminationSchemePage(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationSchemeDependencies = {},
) {
  requireRead(context);
  const filter = validateExaminationSchemePage(value);
  const user = context.authContext!.user!;
  const tenantWide =
    admin(context) || (user.scopes ?? []).some(({ scope }) => scope.scopeType === "TENANT");
  if (filter.campusId && !campusAllowed(context, filter.campusId))
    throw new ForbiddenError("examination schemes are outside the user's campus scope");
  const campusIds = tenantWide
    ? undefined
    : [...new Set((user.scopes ?? []).flatMap(({ scope }) => scope.campusIds ?? []))];
  if (!tenantWide && campusIds?.length === 0)
    throw new ForbiddenError("no campus scope is assigned to this account");
  const query: Record<string, unknown> = {
    ...(filter.campusId ? { campusId: filter.campusId } : {}),
    ...(!tenantWide && campusIds?.length
      ? { $or: campusIds.map((campusId) => ({ campusId })) }
      : {}),
    ...(filter.academicYearId ? { academicYearId: filter.academicYearId } : {}),
    ...(filter.programId ? { programId: filter.programId } : {}),
    ...(filter.status ? { status: filter.status } : {}),
    ...(filter.search
      ? { name: { $regex: filter.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } }
      : {}),
  };
  const result = await (dependencies.store ?? planningStore()).listPage(
    "examination_schemes",
    tenant(context),
    query,
    {
      sort: { nameKey: 1, updatedAt: -1, _id: 1 },
      skip: (filter.page - 1) * filter.pageSize,
      limit: filter.pageSize,
    },
  );
  return {
    items: result.items.map(fromDocument),
    page: filter.page,
    pageSize: filter.pageSize,
    total: result.total,
    totalPages: Math.max(1, Math.ceil(result.total / filter.pageSize)),
  };
}

export async function saveExaminationScheme(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationSchemeDependencies = {},
) {
  requireManage(context);
  const input = validateSaveExaminationScheme(value);
  if (!campusAllowed(context, input.campusId))
    throw new ForbiddenError("examination scheme is outside the user's campus scope");
  const tenantId = tenant(context);
  const store = dependencies.store ?? planningStore();
  const current = input.id ? await store.get("examination_schemes", tenantId, input.id) : null;
  if (input.id && !current) throw new NotFoundError("examination scheme was not found");
  const existing = current ? fromDocument(current) : null;
  if (existing && existing.status !== "DRAFT")
    throw new ConflictError(
      "only draft examination schemes can be edited; create a new version for an active scheme",
    );
  if (existing && input.expectedVersion !== existing.version)
    throw new ConflictError("examination scheme version is stale; reload and try again");
  if (existing && input.expectedVersion === undefined)
    throw new ValidationError([
      { field: "expectedVersion", message: "expectedVersion is required when editing" },
    ]);
  if (
    existing &&
    (existing.campusId !== input.campusId || existing.academicYearId !== input.academicYearId)
  )
    throw new ValidationError([
      { field: "campusId", message: "campus and academic year cannot change after creation" },
    ]);

  const references = dependencies.references ?? planningReferenceReader();
  const [campuses, years, programs] = await Promise.all([
    references.listCampuses(tenantId),
    references.listAcademicYears(tenantId),
    store.list("academics_programs", tenantId),
  ]);
  if (!campuses.some((row) => row.id === input.campusId))
    throw new NotFoundError("selected campus was not found");
  if (!years.some((row) => row.id === input.academicYearId))
    throw new NotFoundError("selected academic year was not found");
  if (input.programId) {
    const program = programs.find(
      (row) =>
        row.id === input.programId && row.campusId === input.campusId && row.status !== "INACTIVE",
    );
    if (!program)
      throw new ValidationError([
        { field: "programId", message: "programme must be active in the selected campus" },
      ]);
    if (input.academicUnitId && program.academicUnitId !== input.academicUnitId)
      throw new ValidationError([
        { field: "academicUnitId", message: "academic unit does not match the selected programme" },
      ]);
  }

  const nameKey = input.name.normalize("NFKC").trim().toLocaleLowerCase();
  const duplicate = (
    await store.list("examination_schemes", tenantId, {
      campusId: input.campusId,
      academicYearId: input.academicYearId,
      nameKey,
    })
  ).find((row) => row.id !== existing?.id);
  if (duplicate)
    throw new ConflictError(
      "an examination scheme with this name already exists for this campus and year",
    );

  const now = (dependencies.now ?? (() => new Date()))();
  const version = (existing?.version ?? 0) + 1;
  const record: ExaminationSchemeRecord = {
    id: existing?.id ?? `exam_scheme_${crypto.randomUUID()}`,
    tenantId,
    campusId: input.campusId,
    academicYearId: input.academicYearId,
    ...(input.academicUnitId ? { academicUnitId: input.academicUnitId } : {}),
    ...(input.programId ? { programId: input.programId } : {}),
    name: input.name,
    nameKey,
    scoringModel: input.scoringModel,
    resultAggregation: input.resultAggregation,
    passRule: input.passRule,
    overallPassPercentage: input.overallPassPercentage,
    decimalPlaces: input.decimalPlaces,
    roundingMode: input.roundingMode,
    components: input.components,
    gradeBands: input.gradeBands,
    approvalRoles: input.approvalRoles,
    moderationRequired: input.moderationRequired,
    absentTreatment: input.absentTreatment,
    exemptTreatment: input.exemptTreatment,
    status: "DRAFT",
    version,
    history: existing?.history ?? [],
    createdBy: existing?.createdBy ?? actor(context),
    createdAt: existing?.createdAt ?? now.toISOString(),
    updatedBy: actor(context),
    updatedAt: now.toISOString(),
  };
  record.history = addHistory(record, actor(context), existing ? "UPDATED" : "CREATED", now);
  const document: PlanningDocument = { ...record, _id: record.id };
  if (!existing) return fromDocument(await store.insert("examination_schemes", tenantId, document));
  const saved = await store.replace(
    "examination_schemes",
    tenantId,
    record.id,
    existing.version,
    document,
  );
  if (!saved) throw new ConflictError("examination scheme changed while it was being saved");
  return fromDocument(saved);
}

export async function transitionExaminationScheme(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationSchemeDependencies = {},
) {
  requireManage(context);
  const input = value as {
    id?: unknown;
    action?: unknown;
    expectedVersion?: unknown;
    reason?: unknown;
  };
  const id = typeof input?.id === "string" ? input.id.trim() : "";
  const action = String(input?.action ?? "");
  const expectedVersion = Number(input?.expectedVersion);
  const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
  if (
    !id ||
    !["ACTIVATE", "DEACTIVATE"].includes(String(action)) ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  )
    throw new ValidationError([
      { field: "input", message: "scheme id, valid action and version are required" },
    ]);
  if (action === "DEACTIVATE" && !reason)
    throw new ValidationError([
      { field: "reason", message: "a reason is required to deactivate an examination scheme" },
    ]);
  const store = dependencies.store ?? planningStore();
  const document = await store.get("examination_schemes", tenant(context), id);
  if (!document) throw new NotFoundError("examination scheme was not found");
  const scheme = fromDocument(document);
  if (!campusAllowed(context, scheme.campusId))
    throw new ForbiddenError("examination scheme is outside the user's campus scope");
  if (scheme.version !== expectedVersion)
    throw new ConflictError("examination scheme version is stale; reload and try again");
  if (action === "ACTIVATE" && scheme.status !== "DRAFT")
    throw new ConflictError("only a draft scheme can be activated");
  if (action === "DEACTIVATE" && scheme.status !== "ACTIVE")
    throw new ConflictError("only an active scheme can be deactivated");
  const target: ExaminationSchemeStatus = action === "ACTIVATE" ? "ACTIVE" : "INACTIVE";
  const now = (dependencies.now ?? (() => new Date()))();
  const updated: ExaminationSchemeRecord = {
    ...scheme,
    status: target,
    version: scheme.version + 1,
    updatedBy: actor(context),
    updatedAt: now.toISOString(),
    history: addHistory(
      { ...scheme, version: scheme.version + 1 },
      actor(context),
      action,
      now,
      reason || undefined,
    ),
  };
  const saved = await store.replace(
    "examination_schemes",
    scheme.tenantId,
    scheme.id,
    scheme.version,
    { ...updated, _id: updated.id },
  );
  if (!saved) throw new ConflictError("examination scheme changed while it was being updated");
  return fromDocument(saved);
}
