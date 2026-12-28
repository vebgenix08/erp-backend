import type { Permission } from "@school-erp/auth";
import type { RequestContext } from "@school-erp/api";
import {
  toConfigurationView,
  toFeeHeadView,
  toMappingView,
  toScheduleView,
  toStructureView,
} from "../fee-configuration.mapper";
import { feeConfigurationPermissions } from "../fee-configuration.permissions";
import type { FeeConfigurationDependencies } from "../fee-configuration.shared";
import { actorId, permission, recoveries, repository, tenantId } from "../fee-configuration.shared";
import { retryFeeOrderRecoveriesForMapping } from "../../fee-order-recovery/fee-order-recovery.service";
import {
  validateFeeHead,
  validateFeeMapping,
  validateFeeSchedule,
  validateFeeStructure,
  validateScope,
} from "../fee-configuration.validator";
import {
  assertFinanceResourceAccess,
  assertFinanceTenantWide,
  resolveFinanceAccessScope,
} from "../../../finance-scope";

export async function listFeeConfiguration(
  input: unknown,
  context: RequestContext,
  deps?: FeeConfigurationDependencies,
) {
  permission(context, feeConfigurationPermissions.read as Permission);
  const access = resolveFinanceAccessScope(context, feeConfigurationPermissions.read as Permission);
  const scope = validateScope(input);
  assertFinanceResourceAccess(access, { campusId: scope.campusId });
  return toConfigurationView(await (await repository(deps)).snapshot(tenantId(context), scope));
}
export async function createFeeHead(
  input: unknown,
  context: RequestContext,
  deps?: FeeConfigurationDependencies,
) {
  permission(context, feeConfigurationPermissions.create as Permission);
  const access = resolveFinanceAccessScope(
    context,
    feeConfigurationPermissions.create as Permission,
  );
  assertFinanceTenantWide(access, "creating a tenant-wide fee head");
  return toFeeHeadView(
    await (
      await repository(deps)
    ).createFeeHead(tenantId(context), actorId(context), validateFeeHead(input)),
  );
}
export async function updateFeeHead(
  id: string,
  input: unknown,
  context: RequestContext,
  deps?: FeeConfigurationDependencies,
) {
  permission(context, feeConfigurationPermissions.update as Permission);
  const access = resolveFinanceAccessScope(
    context,
    feeConfigurationPermissions.update as Permission,
  );
  assertFinanceTenantWide(access, "updating a tenant-wide fee head");
  return toFeeHeadView(
    await (
      await repository(deps)
    ).updateFeeHead(tenantId(context), id.trim(), actorId(context), validateFeeHead(input)),
  );
}
export async function createFeeSchedule(
  input: unknown,
  context: RequestContext,
  deps?: FeeConfigurationDependencies,
) {
  permission(context, feeConfigurationPermissions.create as Permission);
  const access = resolveFinanceAccessScope(
    context,
    feeConfigurationPermissions.create as Permission,
  );
  const value = validateFeeSchedule(input);
  assertFinanceResourceAccess(access, { campusId: value.campusId });
  return toScheduleView(
    await (await repository(deps)).createSchedule(tenantId(context), actorId(context), value),
  );
}
export async function createFeeStructure(
  input: unknown,
  context: RequestContext,
  deps?: FeeConfigurationDependencies,
) {
  permission(context, feeConfigurationPermissions.create as Permission);
  const access = resolveFinanceAccessScope(
    context,
    feeConfigurationPermissions.create as Permission,
  );
  const value = validateFeeStructure(input);
  assertFinanceResourceAccess(access, { campusId: value.campusId });
  return toStructureView(
    await (await repository(deps)).createStructure(tenantId(context), actorId(context), value),
  );
}
export async function createFeeMapping(
  input: unknown,
  context: RequestContext,
  deps?: FeeConfigurationDependencies,
) {
  permission(context, feeConfigurationPermissions.create as Permission);
  const access = resolveFinanceAccessScope(
    context,
    feeConfigurationPermissions.create as Permission,
  );
  const value = validateFeeMapping(input);
  assertFinanceResourceAccess(access, {
    campusId: value.campusId,
    classId: value.target.classId,
    ...(value.target.programId ? { programId: value.target.programId } : {}),
    ...(value.target.sectionId ? { sectionId: value.target.sectionId } : {}),
  });
  const tenant = tenantId(context);
  const actor = actorId(context);
  const mapping = await (await repository(deps)).createMapping(tenant, actor, value);
  await retryFeeOrderRecoveriesForMapping(tenant, mapping, actor, {
    repository: await recoveries(deps),
    ...(deps?.generateFeeOrder ? { generate: deps.generateFeeOrder } : {}),
  });
  return toMappingView(mapping);
}
export async function setFeeConfigurationStatus(
  entity: "fee-head" | "schedule" | "structure" | "mapping",
  id: string,
  status: "ACTIVE" | "INACTIVE",
  context: RequestContext,
  deps?: FeeConfigurationDependencies,
) {
  permission(context, feeConfigurationPermissions.deactivate as Permission);
  const access = resolveFinanceAccessScope(
    context,
    feeConfigurationPermissions.deactivate as Permission,
  );
  const tenant = tenantId(context);
  const store = await repository(deps);
  if (entity === "fee-head") {
    assertFinanceTenantWide(access, "changing a tenant-wide fee head");
  } else {
    const record =
      entity === "schedule"
        ? await store.getSchedule(tenant, id)
        : entity === "structure"
          ? await store.getStructure(tenant, id)
          : await store.getMapping(tenant, id);
    if (!record) return { updated: false };
    const resource = { campusId: record.campusId };
    if ("target" in record)
      Object.assign(resource, {
        programId: record.target.programId,
        classId: record.target.classId,
        sectionId: record.target.sectionId,
      });
    assertFinanceResourceAccess(access, resource);
  }
  const actor = actorId(context);
  const updated = await store.setStatus(tenant, entity, id, status, actor);
  // Re-enabling a mapping must recover the same missed events as creating one.
  // A repeat activation is safe because resolved events leave the pending set.
  if (updated && status === "ACTIVE" && entity === "mapping") {
    const mapping = await store.getMapping(tenant, id);
    if (mapping?.status === "ACTIVE")
      await retryFeeOrderRecoveriesForMapping(tenant, mapping, actor, {
        repository: await recoveries(deps),
        ...(deps?.generateFeeOrder ? { generate: deps.generateFeeOrder } : {}),
      });
  }
  return { updated };
}
