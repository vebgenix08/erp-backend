import type { RequestContext } from "@school-erp/api";
import {
  getPermissionScopes,
  requireAuth,
  requirePermission,
  type Permission,
} from "@school-erp/auth";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@school-erp/errors";
import type { NumberingContext } from "@school-erp/numbering";
import { issueConfiguredNumber } from "@school-erp/service-client";
import { requireTenantId } from "@school-erp/tenancy";
import { accessRepository, type AccessRepository } from "../access/access.repository";
import { accessPermissions } from "../access/access.permissions";
import { assertRoleReadyForWorkspace } from "../access/role-readiness";
import type { AccessScope } from "../access/access.model";
import { listRoles } from "../roles/roles.service";
import type { RoleRepository } from "../roles/roles.repository";
import { userRepository, type UserRepository } from "../users/users.repository";
import {
  employeeInviteAttemptRepository,
  type EmployeeInviteAttemptRepository,
} from "./employee-invite-attempts.repository";
import {
  employeeDeliveryEventRepository,
  type EmployeeDeliveryEventRepository,
} from "./employee-delivery-events.repository";
import { toEmployeeView } from "./employees.mapper";
import type { EmployeeListFilter, EmployeeRecord, StaffIdentityGateway } from "./employees.model";
import { employeePermissions } from "./employees.permissions";
import { employeeRepository, type EmployeeRepository } from "./employees.repository";
import {
  validateEmployeeCreate,
  validateEmployeeFilter,
  validateEmployeeUpdate,
} from "./employees.validator";

export interface EmployeeServiceDeps {
  repository?: EmployeeRepository;
  accessRepository?: AccessRepository;
  roleRepository?: RoleRepository | Promise<RoleRepository>;
  userRepository?: UserRepository | Promise<UserRepository>;
  inviteAttemptRepository?: EmployeeInviteAttemptRepository;
  identityGateway?: StaffIdentityGateway;
  now?: () => Date;
  inviteRetryLimit?: number;
  inviteRetryCooldownMs?: number;
  numberIssuer?: (context: NumberingContext) => Promise<string>;
  deliveryEventRepository?:
    | EmployeeDeliveryEventRepository
    | Promise<EmployeeDeliveryEventRepository>;
}

type RoleView = NonNullable<Awaited<ReturnType<typeof listRoles>>[number]>;
type IdentityResult = {
  username: string;
  subject?: string | undefined;
  tenantId?: string | undefined;
  roleCode?: string | undefined;
  status?: string | undefined;
};

function tenant(context: RequestContext) {
  requireAuth(context.authContext);
  return requireTenantId(context.tenantContext);
}

function actor(context: RequestContext) {
  return requireAuth(context.authContext).user!.id;
}

function assertEmployeeCampusScope(
  context: RequestContext,
  permissionCode: Permission,
  campusIds: string[],
  requestedScopeType?: "TENANT" | "CAMPUS",
) {
  const assignments = getPermissionScopes(context.authContext?.user, permissionCode);
  if (!assignments.length)
    throw new ForbiddenError(`permission ${permissionCode} is not granted by an assigned role`);
  if (assignments.some((assignment) => assignment.scope.scopeType === "TENANT")) return;
  if (requestedScopeType === "TENANT")
    throw new ForbiddenError("tenant-wide employee access requires tenant scope");
  const accessibleCampusIds = new Set(
    assignments
      .filter((assignment) => assignment.scope.scopeType === "CAMPUS")
      .flatMap((assignment) => assignment.scope.campusIds ?? []),
  );
  if (!campusIds.length || campusIds.some((campusId) => !accessibleCampusIds.has(campusId)))
    throw new ForbiddenError("employee record is outside the user's campus scope");
}

function makeEmployeeId() {
  return `employee_${crypto.randomUUID()}`;
}

async function resolveRoles(
  context: RequestContext,
  roleIds: string[],
  deps: EmployeeServiceDeps,
): Promise<RoleView[]> {
  const roles = await listRoles(
    context.tenantContext,
    deps.roleRepository ? { repository: deps.roleRepository } : undefined,
  );
  const selected = roleIds
    .map((roleId) => roles.find((role) => role?.id === roleId))
    .filter((role): role is RoleView => Boolean(role));
  if (selected.length !== roleIds.length) {
    throw new ValidationError([{ field: "roleIds", message: "one or more roles are invalid" }]);
  }
  if (selected.some((role) => !role.isActive)) {
    throw new ValidationError([{ field: "roleIds", message: "inactive roles cannot be assigned" }]);
  }
  if (selected.some((role) => role.code === "STUDENT" || role.code === "PARENT")) {
    throw new ValidationError([
      {
        field: "roleIds",
        message: "Student and Parent logins must be created from linked portal accounts",
      },
    ]);
  }
  const bindings = await (deps.accessRepository ?? accessRepository).listRolePermissions(
    requireTenantId(context.tenantContext),
  );
  for (const role of selected) assertRoleReadyForWorkspace(role, bindings);
  return selected;
}

function assignmentScope(employee: EmployeeRecord): AccessScope {
  return employee.pendingScopeType === "TENANT"
    ? { scopeType: "TENANT" }
    : { scopeType: "CAMPUS", campusIds: employee.campusIds };
}

async function recordInviteAttempt(
  deps: EmployeeServiceDeps,
  employee: EmployeeRecord,
  status: "SENT" | "FAILED",
  createdBy: string,
  createdAt: Date,
  error?: string,
) {
  if (!employee.email) return;
  await (deps.inviteAttemptRepository ?? employeeInviteAttemptRepository).append({
    id: `employee_invite_${crypto.randomUUID()}`,
    tenantId: employee.tenantId,
    employeeId: employee.id,
    email: employee.email,
    attemptNumber: employee.inviteAttempts + 1,
    status,
    provider: "COGNITO",
    ...(error ? { error } : {}),
    createdBy,
    createdAt,
  });
}

async function reconcileErpIdentity(
  employee: EmployeeRecord,
  identity: IdentityResult,
  roles: RoleView[],
  deps: EmployeeServiceDeps,
) {
  if (!employee.email) throw new ConflictError("employee login email is missing");
  const roleBindings = await (deps.accessRepository ?? accessRepository).listRolePermissions(
    employee.tenantId,
  );
  for (const role of roles) assertRoleReadyForWorkspace(role, roleBindings);
  const users = await (deps.userRepository ?? userRepository());
  const assignments = deps.accessRepository ?? accessRepository;
  let user = await users.getByEmail(employee.tenantId, employee.email);
  const reconciledStatus = identity.status === "CONFIRMED" ? "ACTIVE" : "INVITED";
  if (!user) {
    user = await users.create(employee.tenantId, {
      authUserId: identity.subject ?? identity.username,
      email: employee.email,
      name: employee.fullName,
      status: reconciledStatus,
    });
  } else if (!user.authUserId || user.status !== reconciledStatus) {
    user = await users.update(employee.tenantId, user.id, {
      authUserId: identity.subject ?? identity.username,
      status: reconciledStatus,
    });
  }
  if (!user) throw new Error("ERP identity reconciliation failed");

  const existingAssignments = await assignments.listAssignments(employee.tenantId);
  const activeRoleIds = new Set(
    existingAssignments
      .filter((item) => item.userId === user!.id && item.isActive)
      .map((item) => item.roleId),
  );
  for (const role of roles) {
    if (!activeRoleIds.has(role.id)) {
      await assignments.assignRole(employee.tenantId, user.id, role.id, assignmentScope(employee));
    }
  }
  return user;
}

async function completeInviteProvisioning(
  employee: EmployeeRecord,
  identity: IdentityResult,
  roles: RoleView[],
  now: Date,
  context: RequestContext,
  deps: EmployeeServiceDeps,
) {
  const user = await reconcileErpIdentity(employee, identity, roles, deps);
  const updated = await (deps.repository ?? employeeRepository).update(
    employee.tenantId,
    employee.id,
    {
      userId: user.id,
      cognitoUsername: identity.username,
      loginStatus: user.status === "ACTIVE" ? "ACTIVE" : "INVITED",
      inviteAttempts: employee.inviteAttempts + 1,
      lastInviteAttemptAt: now,
      invitedAt: now,
      inviteError: undefined,
      updatedBy: actor(context),
    },
  );
  if (!updated) throw new NotFoundError("employee not found during invite reconciliation");
  return updated;
}

function scopedEmployeeFilter(context: RequestContext, filter?: EmployeeListFilter) {
  const normalized = validateEmployeeFilter(filter);
  const scopes = getPermissionScopes(
    context.authContext?.user,
    employeePermissions.read as Permission,
  );
  if (scopes.some((a) => a.scope.scopeType === "TENANT")) return normalized;
  return {
    ...normalized,
    permittedCampusIds: [
      ...new Set(
        scopes
          .filter((a) => a.scope.scopeType === "CAMPUS")
          .flatMap((a) => a.scope.campusIds ?? []),
      ),
    ],
  };
}
export async function listEmployees(
  context: RequestContext,
  deps: EmployeeServiceDeps = {},
  filter?: EmployeeListFilter,
) {
  requirePermission(context.authContext, employeePermissions.read);
  const normalizedFilter = scopedEmployeeFilter(context, filter);
  assertEmployeeCampusScope(
    context,
    employeePermissions.read as Permission,
    normalizedFilter.campusId ? [normalizedFilter.campusId] : [],
  );
  return (
    await (deps.repository ?? employeeRepository).list(tenant(context), normalizedFilter)
  ).map(toEmployeeView);
}
export async function listEmployeePage(
  context: RequestContext,
  deps: EmployeeServiceDeps = {},
  filter?: EmployeeListFilter,
) {
  requirePermission(context.authContext, employeePermissions.read);
  const normalizedFilter = scopedEmployeeFilter(context, filter);
  assertEmployeeCampusScope(
    context,
    employeePermissions.read as Permission,
    normalizedFilter.campusId ? [normalizedFilter.campusId] : [],
  );
  const page = await (deps.repository ?? employeeRepository).listPage(
    tenant(context),
    normalizedFilter,
  );
  return { ...page, items: page.items.map(toEmployeeView) };
}

export async function getEmployee(
  employeeId: string,
  context: RequestContext,
  deps: EmployeeServiceDeps = {},
) {
  requirePermission(context.authContext, employeePermissions.read);
  const value = await (deps.repository ?? employeeRepository).get(tenant(context), employeeId);
  if (!value) throw new NotFoundError("employee not found");
  assertEmployeeCampusScope(context, employeePermissions.read as Permission, value.campusIds);
  return toEmployeeView(value);
}

export async function resolveEmployeeByPrincipal(
  tenantId: string,
  principalId: string,
  deps: EmployeeServiceDeps = {},
) {
  const normalizedTenantId = tenantId.trim();
  const normalizedPrincipalId = principalId.trim();
  if (!normalizedTenantId || !normalizedPrincipalId) return null;

  const employees = deps.repository ?? employeeRepository;
  const direct = await employees.findByPrincipal(normalizedTenantId, normalizedPrincipalId);
  if (direct) return direct;

  const users = await (deps.userRepository ?? userRepository());
  const user = await users.getByAuthUserId(normalizedTenantId, normalizedPrincipalId);
  return user ? employees.findByPrincipal(normalizedTenantId, user.id) : null;
}

export async function resolvePrincipalDisplayName(
  tenantId: string,
  principalId: string,
  deps: EmployeeServiceDeps = {},
) {
  const normalizedTenantId = tenantId.trim();
  const normalizedPrincipalId = principalId.trim();
  if (!normalizedTenantId || !normalizedPrincipalId) return null;

  const employees = deps.repository ?? employeeRepository;
  const directEmployee = await employees.findByPrincipal(normalizedTenantId, normalizedPrincipalId);
  if (directEmployee?.fullName.trim()) return directEmployee.fullName.trim();

  const users = await (deps.userRepository ?? userRepository());
  const user = await users.getByAuthUserId(normalizedTenantId, normalizedPrincipalId);
  if (!user) return null;

  const employee = await employees.findByPrincipal(normalizedTenantId, user.id);
  if (employee?.fullName.trim()) return employee.fullName.trim();
  return user?.name.trim() || user?.email || user?.loginId || null;
}

export async function listEmployeeInviteAttempts(
  employeeId: string,
  context: RequestContext,
  deps: EmployeeServiceDeps = {},
) {
  requirePermission(context.authContext, employeePermissions.read);
  const tenantId = tenant(context);
  const employee = await (deps.repository ?? employeeRepository).get(tenantId, employeeId);
  if (!employee) throw new NotFoundError("employee not found");
  assertEmployeeCampusScope(context, employeePermissions.read as Permission, employee.campusIds);
  return (
    await (deps.inviteAttemptRepository ?? employeeInviteAttemptRepository).list(
      tenantId,
      employeeId,
    )
  ).map((value) => ({
    ...value,
    createdAt: value.createdAt.toISOString(),
  }));
}
export async function listEmployeeInviteDeliveryEvents(
  employeeId: string,
  context: RequestContext,
  deps: EmployeeServiceDeps = {},
) {
  requirePermission(context.authContext, employeePermissions.read);
  const tenantId = tenant(context),
    employee = await (deps.repository ?? employeeRepository).get(tenantId, employeeId);
  if (!employee) throw new NotFoundError("employee not found");
  assertEmployeeCampusScope(context, employeePermissions.read as Permission, employee.campusIds);
  if (!employee.email) return [];
  const repository = await (deps.deliveryEventRepository ?? employeeDeliveryEventRepository());
  return (await repository.listByRecipient(tenantId, employee.email, 50)).map((item) => ({
    id: item.id,
    messageId: item.messageId,
    eventType: item.eventType,
    occurredAt: item.occurredAt.toISOString(),
    recipients: item.recipients,
  }));
}

export async function createEmployee(
  input: unknown,
  context: RequestContext,
  deps: EmployeeServiceDeps = {},
) {
  requirePermission(context.authContext, employeePermissions.create);
  const payload = validateEmployeeCreate(input);
  const repository = deps.repository ?? employeeRepository;
  const tenantId = tenant(context);
  assertEmployeeCampusScope(
    context,
    employeePermissions.create as Permission,
    payload.campusIds,
    payload.scopeType,
  );
  const now = (deps.now ?? (() => new Date()))();
  if (payload.email && (await repository.findByEmail(tenantId, payload.email))) {
    throw new ConflictError("employee email already exists");
  }

  let selectedRoles: RoleView[] = [];
  if (payload.loginEnabled) {
    requirePermission(context.authContext, employeePermissions.invite);
    requirePermission(context.authContext, accessPermissions.assignRole);
    if (!deps.identityGateway) throw new Error("staff identity gateway is required");
    selectedRoles = await resolveRoles(context, payload.roleIds, deps);
  }

  const id = makeEmployeeId();
  const employeeCode = deps.numberIssuer
    ? await deps.numberIssuer({ tenantId, stream: "EMPLOYEE", idempotencyKey: id })
    : deps.repository
      ? await repository.nextCode(tenantId)
      : await issueConfiguredNumber({ tenantId, stream: "EMPLOYEE", idempotencyKey: id });
  const record: EmployeeRecord = {
    id,
    tenantId,
    employeeCode,
    fullName: payload.fullName,
    ...(payload.email ? { email: payload.email.toLowerCase() } : {}),
    ...(payload.phone ? { phone: payload.phone } : {}),
    staffCategory: payload.staffCategory,
    staffType: payload.staffType,
    employmentType: payload.employmentType,
    ...(payload.designation ? { designation: payload.designation } : {}),
    ...(payload.department ? { department: payload.department } : {}),
    primaryCampusId: payload.primaryCampusId,
    campusIds: payload.campusIds,
    joiningDate: payload.joiningDate,
    ...(payload.dateOfBirth ? { dateOfBirth: payload.dateOfBirth } : {}),
    status: "ACTIVE",
    loginStatus: "NONE",
    inviteAttempts: 0,
    ...(payload.loginEnabled
      ? { pendingRoleIds: payload.roleIds, pendingScopeType: payload.scopeType }
      : {}),
    ...(payload.externalHrCode ? { externalHrCode: payload.externalHrCode } : {}),
    ...(payload.profilePhotoFileId ? { profilePhotoFileId: payload.profilePhotoFileId } : {}),
    ...(payload.templateId ? { templateId: payload.templateId } : {}),
    ...(payload.templateVersion ? { templateVersion: payload.templateVersion } : {}),
    ...(payload.customFields ? { customFields: payload.customFields } : {}),
    createdBy: actor(context),
    updatedBy: actor(context),
    createdAt: now,
    updatedAt: now,
  };
  let saved = await repository.create(record);
  if (!payload.loginEnabled) return toEmployeeView(saved);

  let deliveryRecorded = false;
  try {
    const identity = await deps.identityGateway!.invite({
      email: payload.email!,
      fullName: payload.fullName,
      tenantId,
      roleCode: selectedRoles[0]!.code,
    });
    await recordInviteAttempt(deps, saved, "SENT", actor(context), now);
    deliveryRecorded = true;
    saved = await completeInviteProvisioning(saved, identity, selectedRoles, now, context, deps);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invite failed";
    if (!deliveryRecorded)
      await recordInviteAttempt(deps, saved, "FAILED", actor(context), now, message);
    saved = (await repository.update(tenantId, saved.id, {
      loginStatus: "FAILED",
      inviteAttempts: 1,
      lastInviteAttemptAt: now,
      inviteError: message,
      updatedBy: actor(context),
    }))!;
  }
  return toEmployeeView(saved);
}

export async function resendEmployeeInvite(
  employeeId: string,
  context: RequestContext,
  deps: EmployeeServiceDeps = {},
) {
  requirePermission(context.authContext, employeePermissions.invite);
  requirePermission(context.authContext, accessPermissions.assignRole);
  const repository = deps.repository ?? employeeRepository;
  const tenantId = tenant(context);
  const employee = await repository.get(tenantId, employeeId);
  if (!employee) throw new NotFoundError("employee not found");
  assertEmployeeCampusScope(context, employeePermissions.invite as Permission, employee.campusIds);
  if (!employee.email || !["INVITED", "FAILED"].includes(employee.loginStatus)) {
    throw new ConflictError("employee invite cannot be resent");
  }
  if (!deps.identityGateway) throw new Error("staff identity gateway is required");
  const roles = await resolveRoles(context, employee.pendingRoleIds ?? [], deps);
  if (!roles.length) throw new ConflictError("employee invite has no pending role assignment");
  let knownIdentity: IdentityResult | undefined;
  try {
    knownIdentity = await deps.identityGateway.get(employee.email);
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "UserNotFoundException") throw error;
  }
  if (knownIdentity?.status === "CONFIRMED") {
    const identity = knownIdentity;
    if (identity.tenantId && identity.tenantId !== tenantId) {
      throw new ConflictError("email is already assigned to another tenant");
    }
    if (identity.roleCode && identity.roleCode !== roles[0]!.code) {
      throw new ConflictError("existing login role does not match the employee role");
    }
    const now = (deps.now ?? (() => new Date()))();
    await recordInviteAttempt(deps, employee, "SENT", actor(context), now);
    return toEmployeeView(
      await completeInviteProvisioning(employee, identity, roles, now, context, deps),
    );
  }
  if (employee.inviteAttempts >= (deps.inviteRetryLimit ?? 5)) {
    throw new ConflictError("employee invite retry limit reached");
  }
  const now = (deps.now ?? (() => new Date()))();
  if (
    employee.lastInviteAttemptAt &&
    now.getTime() - employee.lastInviteAttemptAt.getTime() < (deps.inviteRetryCooldownMs ?? 60_000)
  ) {
    throw new ConflictError("wait before resending the employee invite");
  }

  try {
    let identity: IdentityResult;
    if (knownIdentity) {
      identity = knownIdentity;
      if (identity.tenantId && identity.tenantId !== tenantId) {
        throw new ConflictError("email is already assigned to another tenant");
      }
      if (identity.roleCode && identity.roleCode !== roles[0]!.code) {
        throw new ConflictError("existing login role does not match the employee role");
      }
      if (identity.status !== "CONFIRMED") await deps.identityGateway.resend(employee.email);
    } else {
      identity = await deps.identityGateway.invite({
        email: employee.email,
        fullName: employee.fullName,
        tenantId,
        roleCode: roles[0]!.code,
      });
    }
    await recordInviteAttempt(deps, employee, "SENT", actor(context), now);
    return toEmployeeView(
      await completeInviteProvisioning(employee, identity, roles, now, context, deps),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invite failed";
    await recordInviteAttempt(deps, employee, "FAILED", actor(context), now, message);
    return toEmployeeView(
      (await repository.update(tenantId, employee.id, {
        loginStatus: "FAILED",
        inviteAttempts: employee.inviteAttempts + 1,
        lastInviteAttemptAt: now,
        inviteError: message,
        updatedBy: actor(context),
      }))!,
    );
  }
}

export async function updateEmployee(
  employeeId: string,
  input: unknown,
  context: RequestContext,
  deps: EmployeeServiceDeps = {},
) {
  const tenantId = tenant(context);
  const repository = deps.repository ?? employeeRepository;
  const current = await repository.get(tenantId, employeeId);
  if (!current) throw new NotFoundError("employee not found");
  const update = validateEmployeeUpdate(input);
  const permissionSet = new Set(
    (context.authContext?.user?.permissions ?? []) as readonly string[],
  );
  if (!permissionSet.has(employeePermissions.update)) {
    const principalEmployee = await resolveEmployeeByPrincipal(tenantId, actor(context), {
      repository,
      ...(deps.userRepository ? { userRepository: deps.userRepository } : {}),
    });
    const fields = Object.keys(update);
    const isOwnProfilePhotoUpdate =
      principalEmployee?.id === current.id &&
      fields.length === 1 &&
      fields[0] === "profilePhotoFileId" &&
      Boolean(update.profilePhotoFileId);
    if (!isOwnProfilePhotoUpdate) {
      requirePermission(context.authContext, employeePermissions.update);
    }
  } else {
    assertEmployeeCampusScope(context, employeePermissions.update as Permission, current.campusIds);
  }
  const nextCategory = update.staffCategory ?? current.staffCategory;
  const nextType = update.staffType ?? current.staffType;
  const teachingTypes = new Set([
    "PRINCIPAL",
    "VICE_PRINCIPAL",
    "DEAN",
    "HOD",
    "ACADEMIC_COORDINATOR",
    "TEACHER",
    "LECTURER",
    "LAB_FACULTY",
    "OTHER",
  ]);
  const nonTeachingTypes = new Set(["ADMIN_STAFF", "SUPPORT_STAFF", "OTHER"]);
  if (
    (nextCategory === "TEACHING" && !teachingTypes.has(nextType)) ||
    (nextCategory === "NON_TEACHING" && !nonTeachingTypes.has(nextType))
  ) {
    throw new ValidationError([
      { field: "staffType", message: "staff type is not valid for the selected staff category" },
    ]);
  }
  const campusIds = update.campusIds ?? current.campusIds;
  const primaryCampusId = update.primaryCampusId ?? current.primaryCampusId;
  if (permissionSet.has(employeePermissions.update))
    assertEmployeeCampusScope(context, employeePermissions.update as Permission, campusIds);
  if (!campusIds.includes(primaryCampusId)) {
    throw new ValidationError([
      { field: "primaryCampusId", message: "primary campus must be included in campus access" },
    ]);
  }
  const result = await repository.update(tenantId, employeeId, {
    ...update,
    updatedBy: actor(context),
  });
  if (!result) throw new NotFoundError("employee not found");
  if (current.userId && update.campusIds) {
    const assignments = deps.accessRepository ?? accessRepository;
    const activeCampusAssignments = (await assignments.listAssignments(tenantId)).filter(
      (item) =>
        item.userId === current.userId && item.isActive && item.scope.scopeType === "CAMPUS",
    );
    for (const assignment of activeCampusAssignments) {
      await assignments.updateAssignmentScope(tenantId, assignment.id, {
        scopeType: "CAMPUS",
        campusIds,
      });
    }
  }
  if (current.userId && update.fullName) {
    await (
      await (deps.userRepository ?? userRepository())
    ).update(tenantId, current.userId, { name: update.fullName });
  }
  return toEmployeeView(result);
}

export async function deactivateEmployee(
  employeeId: string,
  context: RequestContext,
  deps: EmployeeServiceDeps = {},
) {
  requirePermission(context.authContext, employeePermissions.update);
  const repository = deps.repository ?? employeeRepository;
  const tenantId = tenant(context);
  const employee = await repository.get(tenantId, employeeId);
  if (!employee) throw new NotFoundError("employee not found");
  assertEmployeeCampusScope(context, employeePermissions.update as Permission, employee.campusIds);
  if (employee.status === "ENDED")
    throw new ConflictError("ended employment cannot be deactivated");
  if (employee.status === "INACTIVE") return toEmployeeView(employee);
  if (employee.email && employee.loginStatus !== "NONE") {
    requirePermission(context.authContext, employeePermissions.disableLogin);
    assertEmployeeCampusScope(
      context,
      employeePermissions.disableLogin as Permission,
      employee.campusIds,
    );
    if (!deps.identityGateway)
      throw new Error("staff identity gateway is required to disable employee login");
    await deps.identityGateway.disable(employee.email);
  }
  if (employee.userId)
    await (
      await (deps.userRepository ?? userRepository())
    ).update(tenantId, employee.userId, { status: "INACTIVE" });
  const updated = await repository.update(tenantId, employee.id, {
    status: "INACTIVE",
    loginStatus: employee.loginStatus === "NONE" ? "NONE" : "DISABLED",
    updatedBy: actor(context),
  });
  if (!updated) throw new NotFoundError("employee not found");
  return toEmployeeView(updated);
}

export async function reactivateEmployee(
  employeeId: string,
  context: RequestContext,
  deps: EmployeeServiceDeps = {},
) {
  requirePermission(context.authContext, employeePermissions.update);
  const repository = deps.repository ?? employeeRepository;
  const tenantId = tenant(context);
  const employee = await repository.get(tenantId, employeeId);
  if (!employee) throw new NotFoundError("employee not found");
  assertEmployeeCampusScope(context, employeePermissions.update as Permission, employee.campusIds);
  if (employee.status === "ENDED")
    throw new ConflictError("ended employment cannot be reactivated");
  if (employee.status === "ACTIVE") return toEmployeeView(employee);
  if (employee.email && employee.loginStatus === "DISABLED") {
    requirePermission(context.authContext, employeePermissions.disableLogin);
    assertEmployeeCampusScope(
      context,
      employeePermissions.disableLogin as Permission,
      employee.campusIds,
    );
    if (!deps.identityGateway?.enable)
      throw new Error("staff identity gateway is required to enable employee login");
    await deps.identityGateway.enable(employee.email);
  }
  if (employee.userId)
    await (
      await (deps.userRepository ?? userRepository())
    ).update(tenantId, employee.userId, { status: "ACTIVE" });
  const updated = await repository.update(tenantId, employee.id, {
    status: "ACTIVE",
    loginStatus: employee.loginStatus === "DISABLED" ? "ACTIVE" : employee.loginStatus,
    updatedBy: actor(context),
  });
  if (!updated) throw new NotFoundError("employee not found");
  return toEmployeeView(updated);
}

export async function activateEmployeeLogin(
  tenantId: string,
  email: string,
  subject: string,
  deps: EmployeeServiceDeps = {},
) {
  const repository = deps.repository ?? employeeRepository;
  const employee = await repository.findByEmail(tenantId, email);
  if (
    !employee ||
    employee.status !== "ACTIVE" ||
    employee.loginStatus !== "INVITED" ||
    !employee.userId ||
    !subject
  )
    return employee ? toEmployeeView(employee) : null;
  const users = await (deps.userRepository ?? userRepository());
  // A concurrent login can already have activated the same linked user.
  const linked =
    (await users.activateInvite(tenantId, employee.userId, subject)) ??
    (await users.getByAuthUserId(tenantId, subject));
  if (linked?.id !== employee.userId || linked.status !== "ACTIVE") return null;
  const updated = await repository.activateInvite(tenantId, employee.id, linked.id);
  return updated ? toEmployeeView(updated) : null;
}
