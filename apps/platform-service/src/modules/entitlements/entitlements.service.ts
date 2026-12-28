import type { RequestContext } from "@school-erp/api";
import { requirePlatformPermission } from "../../middleware";
import { platformPermissions } from "../../permissions";
import type { TenantEntitlementRepository } from "./entitlements.repository";
import { createTenantEntitlementRepository } from "./entitlements.repository";
import { validateTenantEntitlementInput } from "./entitlements.validator";
import { ConflictError, ValidationError } from "@school-erp/errors";
import {
  getTenantCapabilityDefinition,
  isTenantCapabilityCode,
} from "../capability-catalog/capability-catalog.service";
export interface EntitlementDeps {
  repository?: TenantEntitlementRepository | Promise<TenantEntitlementRepository>;
}
let tenantEntitlementRepository: Promise<TenantEntitlementRepository> | undefined;

function repositoryFor(deps: EntitlementDeps) {
  return deps.repository ?? (tenantEntitlementRepository ??= createTenantEntitlementRepository());
}

// An explicit grant is required. The grant revision prevents an old phone or
// automation from being revived if the same tenant is granted access again.
export async function getWhatsAppGrant(tenantId: string, deps: EntitlementDeps = {}) {
  if (!tenantId.trim())
    throw new ValidationError([{ field: "tenantId", message: "tenantId is required" }]);
  const records = await (await repositoryFor(deps)).list(tenantId);
  const grant = records.find((r) => r.featureCode === "WHATSAPP" && r.tenantId === tenantId);
  if (
    grant?.status !== "ENABLED" ||
    records.some((r) => r.featureCode === "COMMUNICATIONS" && r.status === "DISABLED")
  )
    return { version: null };
  return { version: grant.updatedAt.toISOString() };
}

export async function listDisabledTenantCapabilities(tenantId: string, deps: EntitlementDeps = {}) {
  if (!tenantId.trim()) {
    throw new ValidationError([{ field: "tenantId", message: "tenantId is required" }]);
  }
  const repository = await repositoryFor(deps);
  return (await repository.list(tenantId.trim()))
    .filter((record) => record.status === "DISABLED" && isTenantCapabilityCode(record.featureCode))
    .map((record) => record.featureCode)
    .sort();
}
const view = (record: Awaited<ReturnType<TenantEntitlementRepository["upsert"]>>) => ({
  ...record,
  createdAt: record.createdAt.toISOString(),
  updatedAt: record.updatedAt.toISOString(),
});
export async function listTenantEntitlements(
  tenantId: string | undefined,
  context: RequestContext,
  deps: EntitlementDeps = {},
) {
  requirePlatformPermission(context, platformPermissions.entitlements.read);
  const repository = await repositoryFor(deps);
  return (await repository.list(tenantId))
    .filter((record) => isTenantCapabilityCode(record.featureCode))
    .map(view);
}
export async function setTenantEntitlement(
  input: unknown,
  context: RequestContext,
  deps: EntitlementDeps = {},
) {
  requirePlatformPermission(context, platformPermissions.entitlements.manage);
  const repository = await repositoryFor(deps);
  const payload = validateTenantEntitlementInput(input);
  const current = await repository.list(payload.tenantId);
  const enabled = new Set(
    current.filter((record) => record.status === "ENABLED").map((record) => record.featureCode),
  );

  if (payload.featureCode === "WHATSAPP") {
    const previous = current.find((r) => r.featureCode === "WHATSAPP");
    if (previous?.status === payload.status) return view(previous);
    // Core modules without an override are enabled in the existing platform.
    if (!current.some((r) => r.featureCode === "COMMUNICATIONS")) enabled.add("COMMUNICATIONS");
  }
  if (payload.status === "ENABLED") {
    const missing = getTenantCapabilityDefinition(payload.featureCode).dependencies.filter(
      (dependency) => !enabled.has(dependency),
    );
    if (missing.length) {
      throw new ConflictError(`enable required capabilities first: ${missing.join(", ")}`);
    }
  } else {
    const dependents = current
      .filter((record) => record.status === "ENABLED" && record.featureCode !== payload.featureCode)
      .filter((record) => isTenantCapabilityCode(record.featureCode))
      .filter((record) =>
        getTenantCapabilityDefinition(record.featureCode).dependencies.includes(
          payload.featureCode,
        ),
      )
      .map((record) => record.featureCode);
    if (dependents.length) {
      throw new ConflictError(`disable dependent capabilities first: ${dependents.join(", ")}`);
    }
  }

  return view(await repository.upsert(payload));
}
