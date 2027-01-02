import { normalizePermissions, type Permission } from "@school-erp/auth";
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

// Prefixes intentionally overlap when a module depends on more than one
// entitlement. A permission stays available only while every matching
// capability is enabled (for example, attendance needs Academics,
// Student Management, and Attendance).
const capabilityPermissionPrefixes: Partial<Record<TenantCapabilityCode, readonly string[]>> = {
  STAFF_MANAGEMENT: [
    "identity.employee.",
    "identity.user.",
    "identity.users.",
    "identity.invites.",
    "identity.cognito-sync.",
    "comms.invites.",
    "academics.teaching-assignment.",
    "academics.faculty-planning.",
    "academics.timetable.",
  ],
  ACADEMICS: [
    "academics.",
    "settings.academic-units.",
    "settings.academicyears.",
    "admissions.",
    "finance.",
  ],
  STUDENT_MANAGEMENT: [
    "academics.student.",
    "academics.enrollment.",
    "academics.campus-transfer.",
    "academics.student-document.",
    "academics.student-note.",
    "academics.mentoring.",
    "academics.student-subject-choice.",
    "academics.teacher-content.",
    "academics.attendance.",
    "academics.assessment.",
    "academics.examination.",
    "academics.marks.",
    "admissions.",
    "finance.",
    "identity.student-access.",
  ],
  ADMISSIONS: ["admissions."],
  FINANCE: ["finance."],
  ATTENDANCE: ["academics.attendance."],
  TIMETABLE: ["academics.timetable.", "academics.faculty-planning."],
  EXAMS_RESULTS: ["academics.assessment.", "academics.examination.", "academics.marks."],
  COMMUNICATIONS: ["academics.daily-update.", "settings.notifications."],
  LEAVE: ["leave."],
  REPORTING: ["reporting."],
  PARENT_STUDENT_PORTAL: ["identity.student-access."],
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
  const [assignmentPage, roles, disabledCapabilities] = await Promise.all([
    access.listAssignmentPage(tenantId, {
      userId: user.id,
      isActive: true,
      page: 1,
      pageSize: 100,
    }),
    rolesRepository.list(tenantId),
    (dependencies.capabilityRepository ?? tenantCapabilityAccessRepository).listDisabled(tenantId),
  ]);
  const roleMap = new Map(roles.filter((role) => role.isActive).map((role) => [role.id, role]));
  const assignments = assignmentPage.items.filter((assignment) => roleMap.has(assignment.roleId));
  const resolvedRoles = assignments.map((assignment) => roleMap.get(assignment.roleId)!);
  const roleIds = new Set(resolvedRoles.map((role) => role.id));

  const capabilities = resolveCapabilityAccess(disabledCapabilities);
  const portalRoleIds = new Set(
    capabilities.PARENT_STUDENT_PORTAL
      ? []
      : assignments
          .filter((assignment) => {
            const roleCode = roleMap.get(assignment.roleId)?.code.trim().toUpperCase();
            return roleCode === "PARENT" || roleCode === "STUDENT";
          })
          .map((assignment) => assignment.roleId),
  );
  // Resolve only effective roles. Keep fresh reads so revocations apply on the next request.
  const effectiveIds = [...roleIds].filter((id) => !portalRoleIds.has(id));
  const bindings = effectiveIds.length
    ? await access.listRolePermissions(tenantId, effectiveIds)
    : [];
  const permissionsByRoleId = new Map<string, Permission[]>();
  for (const roleId of roleIds) {
    permissionsByRoleId.set(
      roleId,
      normalizePermissions(
        bindings
          .filter((binding) => binding.roleId === roleId && !portalRoleIds.has(roleId))
          .map((binding) => binding.permission),
      ).filter((permission) => permissionIsEnabled(permission, capabilities)),
    );
  }
  return {
    userId: user.id,
    principalId,
    ...(resolvedRoles[0]?.code ? { role: resolvedRoles[0].code } : {}),
    roles: resolvedRoles.map((role) => ({ id: role.id, code: role.code, name: role.name })),
    permissions: normalizePermissions([...permissionsByRoleId.values()].flat()),
    scopes: assignments.map((assignment) => ({
      assignmentId: assignment.id,
      roleId: assignment.roleId,
      roleCode: roleMap.get(assignment.roleId)!.code,
      scope: assignment.scope,
      permissions: permissionsByRoleId.get(assignment.roleId) ?? [],
    })),
    capabilities,
  };
}
