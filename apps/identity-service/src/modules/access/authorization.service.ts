import { normalizePermissions } from "@school-erp/auth";
import type { AccessRepository } from "./access.repository";
import { accessRepository } from "./access.repository";
import type { ResolvedAuthorizationSnapshot } from "./access.model";
import type { RoleRepository } from "../roles/roles.repository";
import { roleRepository } from "../roles/roles.repository";
import type { UserRepository } from "../users/users.repository";
import { userRepository } from "../users/users.repository";
import {
  TENANT_CAPABILITY_CODES,
  tenantCapabilityAccessRepository,
  type TenantCapabilityAccessRepository,
} from "./tenant-capability-access.repository";
import { type TenantCapabilityAccess, type TenantCapabilityCode } from "@school-erp/types";

export interface AuthorizationResolverDependencies {
  accessRepository?: AccessRepository;
  roleRepository?: RoleRepository | Promise<RoleRepository>;
  userRepository?: UserRepository | Promise<UserRepository>;
  capabilityRepository?: TenantCapabilityAccessRepository;
}

const capabilityPermissionPrefixes: Partial<Record<TenantCapabilityCode, readonly string[]>> = {
  ADMISSIONS: ["admissions."],
  FINANCE: ["finance."],
};

function resolveCapabilityAccess(
  disabled: readonly TenantCapabilityCode[],
): TenantCapabilityAccess {
  const disabledSet = new Set(disabled);
  return Object.fromEntries(
    TENANT_CAPABILITY_CODES.map((code) => [code, !disabledSet.has(code)]),
  ) as TenantCapabilityAccess;
}

function permissionIsEnabled(permission: string, access: TenantCapabilityAccess) {
  return Object.entries(capabilityPermissionPrefixes).every(([capability, prefixes]) => {
    if (access[capability as TenantCapabilityCode]) return true;
    return !(prefixes ?? []).some((prefix) => permission.startsWith(prefix));
  });
}

export async function resolvePrincipalAuthorization(
  tenantId: string,
  principalId: string,
  dependencies: AuthorizationResolverDependencies = {},
): Promise<ResolvedAuthorizationSnapshot | null> {
  const users = await (dependencies.userRepository ?? userRepository());
  const user = await users.getByAuthUserId(tenantId, principalId);
  if (!user || user.status !== "ACTIVE") return null;

  const access = dependencies.accessRepository ?? accessRepository;
  const rolesRepository = await (dependencies.roleRepository ?? roleRepository());
  const [assignmentPage, roles, bindings, disabledCapabilities] = await Promise.all([
    access.listAssignmentPage(tenantId, {
      userId: user.id,
      isActive: true,
      page: 1,
      pageSize: 100,
    }),
    rolesRepository.list(tenantId),
    access.listRolePermissions(tenantId),
    (dependencies.capabilityRepository ?? tenantCapabilityAccessRepository).listDisabled(tenantId),
  ]);
  const roleMap = new Map(roles.filter((role) => role.isActive).map((role) => [role.id, role]));
  const assignments = assignmentPage.items.filter((assignment) => roleMap.has(assignment.roleId));
  const resolvedRoles = assignments.map((assignment) => roleMap.get(assignment.roleId)!);
  const roleIds = new Set(resolvedRoles.map((role) => role.id));

  const capabilities = resolveCapabilityAccess(disabledCapabilities);
  return {
    userId: user.id,
    principalId,
    ...(resolvedRoles[0]?.code ? { role: resolvedRoles[0].code } : {}),
    roles: resolvedRoles.map((role) => ({ id: role.id, code: role.code, name: role.name })),
    permissions: normalizePermissions(
      bindings
        .filter((binding) => roleIds.has(binding.roleId))
        .map((binding) => binding.permission),
    ).filter((permission) => permissionIsEnabled(permission, capabilities)),
    scopes: assignments.map((assignment) => ({
      assignmentId: assignment.id,
      roleId: assignment.roleId,
      roleCode: roleMap.get(assignment.roleId)!.code,
      scope: assignment.scope,
    })),
    capabilities,
  };
}
