import { BadRequestError, ConflictError } from "@school-erp/errors";
import { requireAuth, requirePermission } from "@school-erp/auth";
import type { Permission } from "@school-erp/auth";
import { requireTenantId } from "@school-erp/tenancy";
import {
  assertAdmissionResourceAccess,
  resolveAdmissionsAccessScope,
  type AdmissionsClassScopeReader,
} from "../../admissions-scope";
import type { StructuredLogger } from "@school-erp/logger";
import type { NumberingContext } from "@school-erp/numbering";
import { issueConfiguredNumber } from "@school-erp/service-client";
import { enquiryPermissions } from "./enquiry.permissions";
import { toEnquiryView } from "./enquiry.mapper";
import {
  enquiryRepository as defaultRepository,
  type EnquiryRepository,
} from "./enquiry.repository";
import {
  validateEnquiryCreateInput,
  validateEnquiryListFilter,
  validateEnquiryUpdateInput,
} from "./enquiry.validator";
import type { EnquiryListFilter, EnquiryServiceContext, EnquiryView } from "./enquiry.model";

export interface AdmissionsServiceDeps {
  repository?: EnquiryRepository | undefined;
  logger?: StructuredLogger | undefined;
  numberIssuer?: ((context: NumberingContext) => Promise<string>) | undefined;
  scopeReader?: AdmissionsClassScopeReader | undefined;
}

function resolveRepository(deps?: AdmissionsServiceDeps): EnquiryRepository {
  return deps?.repository ?? defaultRepository;
}

function resolveLogger(deps?: AdmissionsServiceDeps): StructuredLogger | undefined {
  return deps?.logger;
}

function getTenantId(context: EnquiryServiceContext): string {
  return requireTenantId(context.tenantContext);
}

function getActorId(context: EnquiryServiceContext): string {
  const auth = requireAuth(context.authContext);
  const userId = auth.user?.id?.trim();
  if (!userId) {
    throw new BadRequestError("authenticated user id is required");
  }
  return userId;
}

function assertPermission(context: EnquiryServiceContext, permission: string): void {
  requirePermission(context.authContext, permission);
}

async function accessScope(
  context: EnquiryServiceContext,
  permissionCode: Permission,
  currentTenantId: string,
  deps?: AdmissionsServiceDeps,
) {
  assertPermission(context, permissionCode);
  return resolveAdmissionsAccessScope(
    context.authContext,
    permissionCode,
    currentTenantId,
    "ENQUIRY",
    deps?.scopeReader,
  );
}

function log(
  deps: AdmissionsServiceDeps | undefined,
  message: string,
  context: EnquiryServiceContext,
): void {
  const logger = resolveLogger(deps);
  if (!logger) return;
  logger
    .withContext({
      requestId: context.requestId,
      tenantId: context.tenantContext.tenantId,
      userId: context.authContext.user?.id,
    })
    .info(message);
}

async function enquiryNumber(
  tenantId: string,
  id: string,
  academicYearId: string | undefined,
  deps: AdmissionsServiceDeps | undefined,
) {
  if (deps?.numberIssuer)
    return deps.numberIssuer({
      tenantId,
      stream: "ENQUIRY",
      idempotencyKey: id,
      ...(academicYearId ? { academicYearId } : {}),
    });
  if (!deps?.repository)
    return issueConfiguredNumber({
      tenantId,
      stream: "ENQUIRY",
      idempotencyKey: id,
      ...(academicYearId ? { academicYearId } : {}),
    });
  return `ENQ-${String(await deps.repository.nextEnquirySequence(tenantId)).padStart(4, "0")}`;
}

export async function createEnquiry(
  input: unknown,
  context: EnquiryServiceContext,
  deps?: AdmissionsServiceDeps,
): Promise<EnquiryView> {
  const repository = resolveRepository(deps);
  const tenantId = getTenantId(context);
  const payload = validateEnquiryCreateInput(input);
  const access = await accessScope(context, enquiryPermissions.create, tenantId, deps);
  assertAdmissionResourceAccess(access, payload);
  const id = `enquiry_${crypto.randomUUID()}`;
  const generatedNumber = await enquiryNumber(tenantId, id, payload.academicYearId, deps);
  const now = new Date();
  const createdBy = getActorId(context);
  const record = await repository.create(tenantId, {
    ...payload,
    id,
    enquiryNumber: generatedNumber,
    createdBy,
    status: "NEW",
    createdAt: now,
    updatedAt: now,
  });
  log(deps, `enquiry.created:${record.enquiryNumber}`, context);
  return toEnquiryView(record) as EnquiryView;
}

export async function getEnquiry(
  id: string,
  context: EnquiryServiceContext,
  deps?: AdmissionsServiceDeps,
): Promise<EnquiryView | null> {
  const repository = resolveRepository(deps);
  const tenantId = getTenantId(context);
  const access = await accessScope(context, enquiryPermissions.read, tenantId, deps);
  const enquiry = await repository.getById(tenantId, id);
  if (enquiry) assertAdmissionResourceAccess(access, enquiry);
  return toEnquiryView(enquiry);
}

export async function listEnquiries(
  context: EnquiryServiceContext,
  deps?: AdmissionsServiceDeps,
  filter?: EnquiryListFilter,
): Promise<EnquiryView[]> {
  const repository = resolveRepository(deps);
  const tenantId = getTenantId(context);
  const access = await accessScope(context, enquiryPermissions.read, tenantId, deps);
  const normalizedFilter = validateEnquiryListFilter(filter);
  const scopedFilter = access.tenantWide
    ? normalizedFilter
    : { ...normalizedFilter, scopeClauses: access.clauses };
  const enquiries = await repository.list(tenantId, scopedFilter);
  return enquiries.map((enquiry) => toEnquiryView(enquiry) as EnquiryView);
}

export async function listEnquiryPage(
  context: EnquiryServiceContext,
  deps?: AdmissionsServiceDeps,
  filter?: EnquiryListFilter,
) {
  const tenantId = getTenantId(context);
  const access = await accessScope(context, enquiryPermissions.read, tenantId, deps);
  const normalizedFilter = validateEnquiryListFilter(filter);
  const scopedFilter = access.tenantWide
    ? normalizedFilter
    : { ...normalizedFilter, scopeClauses: access.clauses };
  const page = await resolveRepository(deps).listPage(tenantId, scopedFilter);
  return { ...page, items: page.items.map((enquiry) => toEnquiryView(enquiry) as EnquiryView) };
}

export async function updateEnquiry(
  id: string,
  input: unknown,
  context: EnquiryServiceContext,
  deps?: AdmissionsServiceDeps,
): Promise<EnquiryView | null> {
  const repository = resolveRepository(deps);
  const tenantId = getTenantId(context);
  const access = await accessScope(context, enquiryPermissions.update, tenantId, deps);
  const existing = await repository.getById(tenantId, id);
  if (!existing) {
    return null;
  }
  assertAdmissionResourceAccess(access, existing);
  if (existing.status === "CLOSED") {
    throw new ConflictError("closed enquiries cannot be updated");
  }
  const payload = validateEnquiryUpdateInput(input);
  assertAdmissionResourceAccess(access, { ...existing, ...payload });
  const updated = await repository.update(tenantId, id, {
    ...payload,
    updatedAt: new Date(),
  });
  log(deps, `enquiry.updated:${existing.enquiryNumber}`, context);
  return toEnquiryView(updated);
}

export async function closeEnquiry(
  id: string,
  context: EnquiryServiceContext,
  deps?: AdmissionsServiceDeps,
): Promise<EnquiryView | null> {
  const repository = resolveRepository(deps);
  const tenantId = getTenantId(context);
  const access = await accessScope(context, enquiryPermissions.close, tenantId, deps);
  const existing = await repository.getById(tenantId, id);
  if (!existing) {
    return null;
  }
  assertAdmissionResourceAccess(access, existing);
  if (existing.status === "CLOSED") {
    return toEnquiryView(existing);
  }
  const now = new Date();
  const closed = await repository.close(tenantId, id, {
    status: "CLOSED",
    closedAt: now,
    updatedAt: now,
  });
  log(deps, `enquiry.closed:${existing.enquiryNumber}`, context);
  return toEnquiryView(closed);
}
