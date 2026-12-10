import type { RequestContext } from "@school-erp/api";
import { requireAuth, requirePermission } from "@school-erp/auth";
import { ConflictError, NotFoundError } from "@school-erp/errors";
import { requireTenantId } from "@school-erp/tenancy";
import { listRoles } from "../roles/roles.service";
import { roleRepository, type RoleRepository } from "../roles/roles.repository";
import {
  createUser,
  getUserByAuthUserId,
  getUserByEmail,
  updateUser,
} from "../users/users.service";
import type { UserRepository } from "../users/users.repository";
import { PERMISSION_CATALOG } from "./access.model";
import { accessPermissions } from "./access.permissions";
import { accessRepository, type AccessRepository } from "./access.repository";
import { validatePermissions, validateScope } from "./access.validator";
import { identityAuditRepository, type IdentityAuditRepository } from "./identity-audit.repository";
import { recommendedSystemRolePermissions } from "./system-role-permission-profiles";
import { assertRoleReadyForWorkspace } from "./role-readiness";

function tenant(context: RequestContext) {
  requireAuth(context.authContext);
  return requireTenantId(context.tenantContext);
}
async function audit(
  context: RequestContext,
  repository: IdentityAuditRepository | Promise<IdentityAuditRepository> | undefined,
  action: string,
  entityType: string,
  entityId: string,
  details?: Record<string, unknown>,
) {
  const auth = requireAuth(context.authContext);
  await (
    await (repository ?? identityAuditRepository())
  ).append({
    id: `identity_audit_${crypto.randomUUID()}`,
    tenantId: tenant(context),
    actorId: auth.user!.id,
    action,
    entityType,
    entityId,
    ...(details ? { details } : {}),
    createdAt: new Date(),
  });
}

export async function bootstrapCurrentTenantAdmin(
  context: RequestContext,
  deps: {
    accessRepository?: AccessRepository;
    roleRepository?: RoleRepository | Promise<RoleRepository>;
    userRepository?: UserRepository | Promise<UserRepository>;
  } = {},
) {
  const auth = requireAuth(context.authContext);
  const authUser = auth.user!;
  if (authUser.role !== "TENANT_ADMIN") return null;
  const email = authUser.email?.trim();
  if (!email) return null;
  const userDeps = deps.userRepository ? { repository: deps.userRepository } : undefined;
  const roleDeps = deps.roleRepository ? { repository: deps.roleRepository } : undefined;
  let user = await getUserByAuthUserId(context.tenantContext, authUser.id, userDeps);
  if (!user) {
    try {
      user = await createUser(
        context.tenantContext,
        {
          authUserId: authUser.id,
          email,
          name: email.split("@")[0] ?? "Tenant Admin",
          status: "ACTIVE",
        },
        userDeps,
      );
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      const existing = await getUserByEmail(context.tenantContext, email, userDeps);
      if (existing?.status === "ACTIVE") {
        user = await updateUser(
          context.tenantContext,
          existing.id,
          { authUserId: authUser.id },
          userDeps,
        );
      }
    }
  }
  if (!user) return null;
  const role = (await listRoles(context.tenantContext, roleDeps)).find(
    (item) => item?.code === "TENANT_ADMIN",
  );
  if (role) {
    const repository = deps.accessRepository ?? accessRepository;
    try {
      await repository.assignRole(tenant(context), user.id, role.id, { scopeType: "TENANT" });
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
    }
    const expected = PERMISSION_CATALOG.map((permission) => permission.code).sort();
    const stored = (await repository.listRolePermissions(tenant(context)))
      .filter((binding) => binding.roleId === role.id)
      .map((binding) => binding.permission)
      .sort();
    if (
      expected.length !== stored.length ||
      expected.some((permission, index) => permission !== stored[index])
    ) {
      await repository.setRolePermissions(tenant(context), role.id, expected);
    }
  }
  return user;
}

export async function getAccessSnapshot(
  context: RequestContext,
  deps: { repository?: AccessRepository } = {},
) {
  requirePermission(context.authContext, accessPermissions.read);
  const repository = deps.repository ?? accessRepository;
  const tenantId = tenant(context);
  return {
    permissions: PERMISSION_CATALOG,
    assignments: [],
    rolePermissions: await repository.listRolePermissions(tenantId),
    recommendedRolePermissions: recommendedSystemRolePermissions(
      PERMISSION_CATALOG.map((permission) => permission.code),
    ),
  };
}
export async function getAssignmentPage(
  filter: import("./access.model").AssignmentPageFilter,
  context: RequestContext,
  deps: { repository?: AccessRepository } = {},
) {
  requirePermission(context.authContext, accessPermissions.read);
  return (deps.repository ?? accessRepository).listAssignmentPage(tenant(context), filter);
}
export async function assignUserRole(
  input: unknown,
  context: RequestContext,
  deps: {
    repository?: AccessRepository;
    roleRepository?: RoleRepository | Promise<RoleRepository>;
    auditRepository?: IdentityAuditRepository | Promise<IdentityAuditRepository>;
  } = {},
) {
  requirePermission(context.authContext, accessPermissions.assignRole);
  const value = input as Record<string, unknown>;
  const userId = String(value?.userId ?? "").trim(),
    roleId = String(value?.roleId ?? "").trim();
  if (!userId || !roleId) throw new Error("userId and roleId are required");
  const roles = await listRoles(
    context.tenantContext,
    deps.roleRepository ? { repository: deps.roleRepository } : undefined,
  );
  const role = roles.find((item) => item?.id === roleId);
  if (!role || !role.isActive) throw new NotFoundError("active role not found");
  const repository = deps.repository ?? accessRepository;
  const tenantId = tenant(context);
  if (role.code === "TENANT_ADMIN") {
    const expectedPermissions = PERMISSION_CATALOG.map((permission) => permission.code).sort();
    const savedPermissions = (await repository.listRolePermissions(tenantId))
      .filter((binding) => binding.roleId === role.id)
      .map((binding) => binding.permission)
      .sort();
    if (
      expectedPermissions.length !== savedPermissions.length ||
      expectedPermissions.some((permission, index) => permission !== savedPermissions[index])
    ) {
      await repository.setRolePermissions(tenantId, role.id, expectedPermissions);
    }
  }
  assertRoleReadyForWorkspace(role, await repository.listRolePermissions(tenantId));
  const scope = validateScope(value.scope),
    result = await repository.assignRole(tenantId, userId, roleId, scope);
  await audit(context, deps.auditRepository, "ROLE_ASSIGNED", "USER_ROLE_ASSIGNMENT", result.id, {
    userId,
    roleId,
    scope,
  });
  return result;
}
export async function revokeUserRole(
  id: string,
  context: RequestContext,
  deps: {
    repository?: AccessRepository;
    auditRepository?: IdentityAuditRepository | Promise<IdentityAuditRepository>;
  } = {},
) {
  requirePermission(context.authContext, accessPermissions.assignRole);
  const result = await (deps.repository ?? accessRepository).revokeAssignment(tenant(context), id);
  if (result)
    await audit(
      context,
      deps.auditRepository,
      "ROLE_ASSIGNMENT_REVOKED",
      "USER_ROLE_ASSIGNMENT",
      result.id,
      { userId: result.userId, roleId: result.roleId, scope: result.scope },
    );
  return result;
}
export async function saveRolePermissions(
  input: unknown,
  context: RequestContext,
  deps: {
    repository?: AccessRepository;
    roleRepository?: RoleRepository | Promise<RoleRepository>;
    auditRepository?: IdentityAuditRepository | Promise<IdentityAuditRepository>;
  } = {},
) {
  requirePermission(context.authContext, accessPermissions.assignPermission);
  const value = input as Record<string, unknown>;
  const roleId = String(value?.roleId ?? "").trim();
  if (!roleId) throw new Error("roleId is required");
  const tenantId = tenant(context);
  const roles = await (deps.roleRepository ?? roleRepository());
  const role = await roles.getById(tenantId, roleId);
  if (!role) throw new NotFoundError("role not found");
  if (role.code === "TENANT_ADMIN") {
    throw new ConflictError(
      "Tenant Admin permissions are managed automatically and cannot be changed",
    );
  }
  if (role.code === "STUDENT" || role.code === "PARENT") {
    throw new ConflictError(
      "Student and Parent portal access is managed through linked portal accounts, not role permissions",
    );
  }
  const permissions = validatePermissions(value.permissions),
    result = await (deps.repository ?? accessRepository).setRolePermissions(
      tenantId,
      roleId,
      permissions,
    );
  await audit(context, deps.auditRepository, "ROLE_PERMISSIONS_REPLACED", "ROLE", roleId, {
    permissions,
  });
  return result;
}
