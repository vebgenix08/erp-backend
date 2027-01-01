import test from "node:test";
import assert from "node:assert/strict";
import type { RequestContext } from "@school-erp/api";
import { InMemoryAccessRepository } from "../../access/access.repository";
import { getSessionUseCase } from "../../session/use-cases";
import { createSessionContext } from "../../session/tests/fixtures";
import { InMemoryRoleRepository } from "../../roles/roles.repository";
import { createRole, listRoles } from "../../roles/roles.service";
import { InMemoryUserRepository, type UserRepository } from "../../users/users.repository";
import { InMemoryEmployeeInviteAttemptRepository } from "../employee-invite-attempts.repository";
import type { StaffIdentityGateway } from "../employees.model";
import { InMemoryEmployeeRepository } from "../employees.repository";
import {
  activateEmployeeLogin,
  createEmployee,
  deactivateEmployee,
  getEmployee,
  listEmployeePage,
  listEmployees,
  reactivateEmployee,
  resendEmployeeInvite,
  resolveEmployeeByPrincipal,
  resolvePrincipalDisplayName,
  updateEmployee,
} from "../employees.service";

function context(): RequestContext {
  return {
    requestId: "req",
    path: "graphql",
    method: "POST",
    headers: {},
    query: {},
    body: {},
    params: {},
    tenantContext: { tenantId: "employee-test-tenant", source: "request", resolvedAt: new Date() },
    authContext: {
      source: "request",
      authenticatedAt: new Date(),
      user: {
        id: "admin",
        email: "admin@example.com",
        role: "TENANT_ADMIN",
        source: "request",
        permissions: [
          "identity.employee.read",
          "identity.employee.create",
          "identity.employee.update",
          "identity.employee.invite",
          "identity.role.assign",
        ],
        scopes: [
          {
            assignmentId: "tenant-admin-assignment",
            roleId: "tenant-admin-role",
            roleCode: "TENANT_ADMIN",
            scope: { scopeType: "TENANT" },
            permissions: [
              "identity.employee.read",
              "identity.employee.create",
              "identity.employee.update",
              "identity.employee.invite",
              "identity.role.assign",
            ],
          },
        ],
      },
    },
  } as RequestContext;
}
function contextWithDisableLogin(): RequestContext {
  const value = context();
  const user = value.authContext!.user!;
  const permission = "identity.employee.disablelogin" as const;
  const scopedPermission = "identity.employee.disableLogin" as const;
  user.permissions = [...(user.permissions ?? []), permission];
  user.scopes = (user.scopes ?? []).map((scope) => ({
    ...scope,
    permissions: [...(scope.permissions ?? []), scopedPermission],
  }));
  return value;
}
function contextWithDisableLoginForAnotherCampus(): RequestContext {
  const value = context();
  const user = value.authContext!.user!;
  const updatePermission = "identity.employee.update" as const;
  const disableLoginPermission = "identity.employee.disablelogin" as const;
  const scopedDisableLoginPermission = "identity.employee.disableLogin" as const;
  user.permissions = [...(user.permissions ?? []), disableLoginPermission];
  user.scopes = [
    {
      assignmentId: "tenant-update-assignment",
      roleId: "tenant-admin-role",
      roleCode: "TENANT_ADMIN",
      scope: { scopeType: "TENANT" },
      permissions: [updatePermission],
    },
    {
      assignmentId: "other-campus-disable-login-assignment",
      roleId: "campus-admin-role",
      roleCode: "CAMPUS_ADMIN",
      scope: { scopeType: "CAMPUS", campusIds: ["campus-east"] },
      permissions: [scopedDisableLoginPermission],
    },
  ];
  return value;
}
const base = {
  fullName: "Ananya Rao",
  email: "ananya.rao@example.com",
  staffCategory: "TEACHING",
  staffType: "TEACHER",
  employmentType: "FULL_TIME",
  primaryCampusId: "campus-main",
  campusIds: ["campus-main"],
  joiningDate: "2026-07-21",
  loginEnabled: false,
  roleIds: [],
  scopeType: "CAMPUS",
};

async function configureRole(access: InMemoryAccessRepository, roleId: string) {
  await access.setRolePermissions("employee-test-tenant", roleId, ["academics.student.read"]);
}

test("employee can be created without ERP login", async () => {
  const repository = new InMemoryEmployeeRepository();
  const result = await createEmployee(base, context(), { repository });
  assert.equal(result.employeeCode, "EMP-000001");
  assert.equal(result.loginStatus, "NONE");
  assert.equal((await listEmployees(context(), { repository })).length, 1);
});

test("HR staff operations stay within campuses granted to the HR role", async () => {
  const repository = new InMemoryEmployeeRepository();
  const scopedContext = context();
  const user = scopedContext.authContext!.user!;
  user.role = "HR_MANAGER";
  user.permissions = [
    "identity.employee.read",
    "identity.employee.create",
    "identity.employee.update",
  ];
  user.scopes = [
    {
      assignmentId: "hr-campus-assignment",
      roleId: "hr-role",
      roleCode: "HR_MANAGER",
      scope: { scopeType: "CAMPUS", campusIds: ["campus-main"] },
      permissions: user.permissions,
    },
  ];

  const created = await createEmployee(base, scopedContext, { repository });
  const shared = await createEmployee(
    {
      ...base,
      fullName: "Aarav Prasad",
      email: "aprasad@example.org",
      primaryCampusId: "campus-east",
      campusIds: ["campus-main", "campus-east"],
    },
    context(),
    { repository },
  );
  await assert.rejects(getEmployee(shared.id, scopedContext, { repository }), /outside/);
  assert.equal(
    (await listEmployees(context(), { repository }, { campusId: "campus-main" })).length,
    2,
  );
  assert.equal(
    (await listEmployees(scopedContext, { repository }, { campusId: "campus-main" })).length,
    1,
  );
  const page = await listEmployeePage(scopedContext, { repository }, { campusId: "campus-main" });
  assert.equal(page.total, 1);
  assert.equal(page.summary.total, 1);
  assert.equal(page.items[0]?.id, created.id);
  assert.equal((await getEmployee(created.id, scopedContext, { repository })).id, created.id);
  await assert.rejects(
    listEmployeePage(scopedContext, { repository }),
    /outside the user's campus scope/,
  );
  await assert.rejects(
    createEmployee(
      { ...base, primaryCampusId: "campus-east", campusIds: ["campus-east"] },
      scopedContext,
      { repository },
    ),
    /outside the user's campus scope/,
  );
  await assert.rejects(
    updateEmployee(
      created.id,
      { campusIds: ["campus-east"], primaryCampusId: "campus-east" },
      scopedContext,
      {
        repository,
      },
    ),
    /outside the user's campus scope/,
  );
});

test("staff invite stops before persistence or Cognito when the role has no permissions", async () => {
  const repository = new InMemoryEmployeeRepository();
  const accessRepository = new InMemoryAccessRepository();
  const roleRepository = new InMemoryRoleRepository();
  const role = await createRole(
    context().tenantContext,
    { code: "UNCONFIGURED_STAFF", name: "Unconfigured Staff" },
    { repository: roleRepository },
  );
  let inviteCalls = 0;
  const gateway: StaffIdentityGateway = {
    invite: async () => {
      inviteCalls += 1;
      return { username: "unconfigured@example.com" };
    },
    resend: async () => {},
    get: async () => ({ username: "unconfigured@example.com" }),
    disable: async () => {},
  };

  await assert.rejects(
    createEmployee({ ...base, loginEnabled: true, roleIds: [role!.id] }, context(), {
      repository,
      accessRepository,
      roleRepository,
      identityGateway: gateway,
    }),
    /no permissions configured/i,
  );
  assert.equal(inviteCalls, 0);
  assert.equal((await repository.list("employee-test-tenant")).length, 0);
});

test("staff invite requires explicit role-assignment access", async () => {
  const repository = new InMemoryEmployeeRepository();
  const accessRepository = new InMemoryAccessRepository();
  const roleRepository = new InMemoryRoleRepository();
  const role = (await listRoles(context().tenantContext, { repository: roleRepository })).find(
    (item) => item?.code === "LIBRARIAN",
  )!;
  await configureRole(accessRepository, role.id);
  let inviteCalls = 0;
  const gateway: StaffIdentityGateway = {
    invite: async () => {
      inviteCalls += 1;
      return { username: "librarian@example.com" };
    },
    resend: async () => {},
    get: async () => ({ username: "librarian@example.com" }),
    disable: async () => {},
  };
  const limitedContext = context();
  const limitedAuth = limitedContext.authContext!;
  const limitedUser = limitedAuth.user!;
  limitedUser.permissions = limitedUser.permissions.filter(
    (permission) => permission !== "identity.role.assign",
  );

  await assert.rejects(
    createEmployee({ ...base, loginEnabled: true, roleIds: [role.id] }, limitedContext, {
      repository,
      identityGateway: gateway,
      accessRepository,
      roleRepository,
    }),
    /identity\.role\.assign/,
  );
  assert.equal(inviteCalls, 0);
  assert.equal((await repository.list("employee-test-tenant")).length, 0);
});

test("staff invite creates a login for a configured service role", async () => {
  const repository = new InMemoryEmployeeRepository();
  const accessRepository = new InMemoryAccessRepository();
  const roleRepository = new InMemoryRoleRepository();
  const users = new InMemoryUserRepository();
  const inviteAttempts = new InMemoryEmployeeInviteAttemptRepository();
  const role = (await listRoles(context().tenantContext, { repository: roleRepository })).find(
    (item) => item?.code === "LIBRARIAN",
  )!;
  await configureRole(accessRepository, role.id);
  let inviteCalls = 0;
  const gateway: StaffIdentityGateway = {
    invite: async () => {
      inviteCalls += 1;
      return { username: "librarian@example.com" };
    },
    resend: async () => {},
    get: async () => ({ username: "librarian@example.com" }),
    disable: async () => {},
  };

  const employee = await createEmployee(
    { ...base, loginEnabled: true, roleIds: [role.id] },
    context(),
    {
      repository,
      identityGateway: gateway,
      accessRepository,
      roleRepository,
      userRepository: users,
      inviteAttemptRepository: inviteAttempts,
    },
  );
  assert.equal(inviteCalls, 1);
  assert.equal(employee.loginStatus, "INVITED");
  assert.equal((await repository.list("employee-test-tenant")).length, 1);
  assert.equal((await users.getByEmail("employee-test-tenant", base.email))?.status, "INVITED");
  assert.equal((await accessRepository.listAssignments("employee-test-tenant")).length, 1);
});

test("the first invite session resolves campus access after activation and never reactivates suspended staff", async () => {
  const tenantId = "employee-test-tenant";
  const subject = "admissions-subject";
  const repository = new InMemoryEmployeeRepository();
  const accessRepository = new InMemoryAccessRepository();
  const roleRepository = new InMemoryRoleRepository();
  const users = new InMemoryUserRepository();
  const role = (await listRoles(context().tenantContext, { repository: roleRepository })).find(
    (r) => r?.code === "ADMISSION_OFFICER",
  )!;
  await accessRepository.setRolePermissions(tenantId, role.id, ["admissions.application.read"]);
  const deps = {
    repository,
    accessRepository,
    roleRepository,
    userRepository: users,
    inviteAttemptRepository: new InMemoryEmployeeInviteAttemptRepository(),
    identityGateway: {
      invite: async () => ({ username: base.email, subject }),
      get: async () => ({ username: base.email, subject }),
      resend: async () => {},
      disable: async () => {},
    },
  };
  const employee = await createEmployee(
    { ...base, loginEnabled: true, roleIds: [role.id] },
    context(),
    deps,
  );
  const id = employee.userId!;
  await activateEmployeeLogin(tenantId, base.email, "different-subject", deps);
  assert.equal((await users.getById(tenantId, id))?.status, "INVITED");
  await users.update(tenantId, id, { status: "SUSPENDED" });
  await activateEmployeeLogin(tenantId, base.email, subject, deps);
  assert.equal((await users.getById(tenantId, id))?.status, "SUSPENDED");
  assert.equal((await repository.get(tenantId, employee.id))?.loginStatus, "INVITED");
  await users.update(tenantId, id, { status: "INVITED" });
  const request = createSessionContext();
  Object.assign(request.authContext!.user!, {
    id: subject,
    role: role.code,
    email: base.email,
    permissions: [],
  });
  Object.assign(request.authContext!.tenant!, { tenantId });
  const result = await getSessionUseCase(request, {
    accessRepository,
    roleRepository,
    userRepository: users,
    employeeResolver: async () => null,
    portalLoginActivator: async () => null,
    employeeLoginActivator: async (tenant, email, sub) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return activateEmployeeLogin(tenant, email, sub, deps);
    },
  });
  assert.equal((await repository.get(tenantId, employee.id))?.loginStatus, "ACTIVE");
  assert.equal(result.user.role, role.code);
  assert.deepEqual(result.user.permissions, ["admissions.application.read"]);
  assert.deepEqual(result.user.scopes[0]?.scope.campusIds, ["campus-main"]);
});

test("employee batch lookup selects only requested records from the tenant", async () => {
  const repository = new InMemoryEmployeeRepository();
  const employee = await createEmployee(base, context(), { repository });
  assert.deepEqual(
    (await repository.getMany("employee-test-tenant", [employee.id, "missing"])).map(
      (item) => item.id,
    ),
    [employee.id],
  );
  assert.deepEqual(await repository.getMany("another-tenant", [employee.id]), []);
  assert.deepEqual(await repository.getMany("employee-test-tenant", []), []);
});

test("employee resolves from a Cognito principal through its ERP user", async () => {
  const repository = new InMemoryEmployeeRepository();
  const users = new InMemoryUserRepository();
  const created = await createEmployee(base, context(), { repository });
  const user = await users.create("employee-test-tenant", {
    authUserId: "cognito-subject-one",
    email: base.email,
    name: base.fullName,
    status: "ACTIVE",
  });
  await repository.update("employee-test-tenant", created.id, { userId: user.id });

  const resolved = await resolveEmployeeByPrincipal("employee-test-tenant", "cognito-subject-one", {
    repository,
    userRepository: users,
  });

  assert.equal(resolved?.id, created.id);
});

test("principal display name resolves staff names and user names without employee records", async () => {
  const repository = new InMemoryEmployeeRepository();
  const users = new InMemoryUserRepository();
  const employee = await createEmployee(base, context(), { repository });
  const employeeUser = await users.create("employee-test-tenant", {
    authUserId: "employee-principal",
    name: "ERP account name",
    status: "ACTIVE",
  });
  await repository.update("employee-test-tenant", employee.id, { userId: employeeUser.id });

  const standaloneUser = await users.create("employee-test-tenant", {
    authUserId: "finance-principal",
    name: "Finance Cashier",
    email: "cashier@example.com",
    status: "ACTIVE",
  });

  assert.equal(
    await resolvePrincipalDisplayName("employee-test-tenant", "employee-principal", {
      repository,
      userRepository: users,
    }),
    employee.fullName,
  );
  assert.equal(
    await resolvePrincipalDisplayName("employee-test-tenant", "finance-principal", {
      repository,
      userRepository: users,
    }),
    standaloneUser.name,
  );
});

test("employee profile and employment details can be updated", async () => {
  const repository = new InMemoryEmployeeRepository();
  const created = await createEmployee(base, context(), { repository });
  const updated = await updateEmployee(
    created.id,
    {
      fullName: "Ananya R. Rao",
      phone: "+91 98765 43210",
      employmentType: "PART_TIME",
      designation: "Senior Mathematics Teacher",
      department: "Mathematics",
      primaryCampusId: "campus-east",
      campusIds: ["campus-main", "campus-east"],
      joiningDate: "2026-06-15T00:00:00.000Z",
      profilePhotoFileId: "file_employee_portrait",
    },
    context(),
    { repository },
  );
  assert.equal(updated.fullName, "Ananya R. Rao");
  assert.equal(updated.employmentType, "PART_TIME");
  assert.equal(updated.primaryCampusId, "campus-east");
  assert.deepEqual(updated.campusIds, ["campus-main", "campus-east"]);
  assert.equal(updated.joiningDate, "2026-06-15T00:00:00.000Z");
  assert.equal(updated.profilePhotoFileId, "file_employee_portrait");
});

test("employee can update only their own profile photo without employee update permission", async () => {
  const repository = new InMemoryEmployeeRepository();
  const users = new InMemoryUserRepository();
  const created = await createEmployee(base, context(), { repository });
  const user = await users.create("employee-test-tenant", {
    authUserId: "teacher-cognito-sub",
    email: base.email,
    name: base.fullName,
    status: "ACTIVE",
  });
  await repository.update("employee-test-tenant", created.id, { userId: user.id });
  const staffContext = context();
  staffContext.authContext!.user!.id = "teacher-cognito-sub";
  staffContext.authContext!.user!.role = "TEACHER";
  staffContext.authContext!.user!.permissions = [];

  const updated = await updateEmployee(
    created.id,
    { profilePhotoFileId: "file_own_portrait" },
    staffContext,
    { repository, userRepository: users },
  );
  assert.equal(updated.profilePhotoFileId, "file_own_portrait");

  await assert.rejects(
    updateEmployee(created.id, { fullName: "Unauthorized Rename" }, staffContext, {
      repository,
      userRepository: users,
    }),
    /permission/i,
  );
});

test("employee directory applies filters and pagination in the repository", async () => {
  const repository = new InMemoryEmployeeRepository();
  for (let index = 0; index < 5; index += 1)
    await createEmployee(
      {
        ...base,
        email: `teacher${index}@example.com`,
        fullName: `Teacher ${String(index + 1).padStart(2, "0")}`,
      },
      context(),
      { repository },
    );
  const page = await listEmployeePage(
    context(),
    { repository },
    {
      campusId: "campus-main",
      status: "ACTIVE",
      page: 2,
      pageSize: 2,
      sortBy: "fullName",
      sortDirection: "ASC",
    },
  );
  assert.equal(page.total, 5);
  assert.equal(page.totalPages, 3);
  assert.equal(page.items[0]?.fullName, "Teacher 03");
  assert.equal(page.summary.teaching, 5);
});

test("employee without a login can be deactivated and reactivated with employee update access", async () => {
  const repository = new InMemoryEmployeeRepository();
  const created = await createEmployee(base, context(), { repository });
  const inactive = await deactivateEmployee(created.id, context(), { repository });
  assert.equal(inactive.status, "INACTIVE");
  assert.equal(inactive.loginStatus, "NONE");
  const active = await reactivateEmployee(created.id, context(), { repository });
  assert.equal(active.status, "ACTIVE");
  assert.equal(active.loginStatus, "NONE");
});

test("employee login cannot be disabled without the dedicated disable-login permission", async () => {
  const repository = new InMemoryEmployeeRepository();
  const created = await createEmployee(base, context(), { repository });
  await repository.update("employee-test-tenant", created.id, {
    loginStatus: "ACTIVE",
    email: "ananya.rao@example.com",
  });
  let disabled = false;
  const gateway: StaffIdentityGateway = {
    invite: async () => ({ username: "staff" }),
    resend: async () => {},
    get: async () => ({ username: "staff" }),
    disable: async () => {
      disabled = true;
    },
    enable: async () => {},
  };
  await assert.rejects(
    deactivateEmployee(created.id, context(), { repository, identityGateway: gateway }),
    { name: "ForbiddenError" },
  );
  const persisted = await repository.get("employee-test-tenant", created.id);
  assert.equal(persisted?.status, "ACTIVE");
  assert.equal(persisted?.loginStatus, "ACTIVE");
  assert.equal(disabled, false);
});

test("disabled employee login cannot be restored without the dedicated disable-login permission", async () => {
  const repository = new InMemoryEmployeeRepository();
  const created = await createEmployee(base, context(), { repository });
  await repository.update("employee-test-tenant", created.id, {
    status: "INACTIVE",
    loginStatus: "DISABLED",
    email: "ananya.rao@example.com",
  });
  let enabled = false;
  const gateway: StaffIdentityGateway = {
    invite: async () => ({ username: "staff" }),
    resend: async () => {},
    get: async () => ({ username: "staff" }),
    disable: async () => {},
    enable: async () => {
      enabled = true;
    },
  };
  await assert.rejects(
    reactivateEmployee(created.id, context(), { repository, identityGateway: gateway }),
    { name: "ForbiddenError" },
  );
  const persisted = await repository.get("employee-test-tenant", created.id);
  assert.equal(persisted?.status, "INACTIVE");
  assert.equal(persisted?.loginStatus, "DISABLED");
  assert.equal(enabled, false);
});

test("employee login cannot be disabled outside the disable-login permission campus scope", async () => {
  const repository = new InMemoryEmployeeRepository();
  const created = await createEmployee(base, context(), { repository });
  await repository.update("employee-test-tenant", created.id, {
    loginStatus: "ACTIVE",
    email: "ananya.rao@example.com",
  });
  let disabled = false;
  const gateway: StaffIdentityGateway = {
    invite: async () => ({ username: "staff" }),
    resend: async () => {},
    get: async () => ({ username: "staff" }),
    disable: async () => {
      disabled = true;
    },
    enable: async () => {},
  };
  await assert.rejects(
    deactivateEmployee(created.id, contextWithDisableLoginForAnotherCampus(), {
      repository,
      identityGateway: gateway,
    }),
    /outside the user's campus scope/,
  );
  const persisted = await repository.get("employee-test-tenant", created.id);
  assert.equal(persisted?.status, "ACTIVE");
  assert.equal(persisted?.loginStatus, "ACTIVE");
  assert.equal(disabled, false);
});

test("employee can be deactivated and reactivated with Cognito login state", async () => {
  const repository = new InMemoryEmployeeRepository();
  const created = await createEmployee(base, context(), { repository });
  await repository.update("employee-test-tenant", created.id, {
    loginStatus: "ACTIVE",
    email: "ananya.rao@example.com",
  });
  let disabled = false,
    enabled = false;
  const gateway: StaffIdentityGateway = {
    invite: async () => ({ username: "staff" }),
    resend: async () => {},
    get: async () => ({ username: "staff" }),
    disable: async () => {
      disabled = true;
    },
    enable: async () => {
      enabled = true;
    },
  };
  const permissionedContext = contextWithDisableLogin();
  const inactive = await deactivateEmployee(created.id, permissionedContext, {
    repository,
    identityGateway: gateway,
  });
  assert.equal(inactive.status, "INACTIVE");
  assert.equal(inactive.loginStatus, "DISABLED");
  assert.equal(disabled, true);
  const active = await reactivateEmployee(created.id, permissionedContext, {
    repository,
    identityGateway: gateway,
  });
  assert.equal(active.status, "ACTIVE");
  assert.equal(active.loginStatus, "ACTIVE");
  assert.equal(enabled, true);
});
test("employee update rejects a primary campus outside campus access", async () => {
  const repository = new InMemoryEmployeeRepository();
  const created = await createEmployee(base, context(), { repository });
  await assert.rejects(
    updateEmployee(
      created.id,
      { primaryCampusId: "campus-east", campusIds: ["campus-main"] },
      context(),
      { repository },
    ),
    { name: "ValidationError" },
  );
});

test("employee campus changes synchronize active campus-scoped role assignments", async () => {
  const repository = new InMemoryEmployeeRepository();
  const accessRepository = new InMemoryAccessRepository();
  const created = await createEmployee(base, context(), { repository });
  await repository.update("employee-test-tenant", created.id, { userId: "erp-user-1" });
  await accessRepository.assignRole("employee-test-tenant", "erp-user-1", "teacher-role", {
    scopeType: "CAMPUS",
    campusIds: ["campus-main"],
  });
  await updateEmployee(
    created.id,
    { primaryCampusId: "campus-east", campusIds: ["campus-main", "campus-east"] },
    context(),
    { repository, accessRepository },
  );
  const assignment = (await accessRepository.listAssignments("employee-test-tenant"))[0]!;
  assert.deepEqual(assignment.scope.campusIds, ["campus-main", "campus-east"]);
});

test("invite failure preserves employee for recovery", async () => {
  const repository = new InMemoryEmployeeRepository();
  const accessRepository = new InMemoryAccessRepository();
  const role = await createRole(context().tenantContext, { code: "TEACHER", name: "Teacher" });
  await configureRole(accessRepository, role!.id);
  const gateway: StaffIdentityGateway = {
    invite: async () => {
      throw new Error("provider unavailable");
    },
    resend: async () => {},
    get: async () => ({ username: "user" }),
    disable: async () => {},
  };
  const result = await createEmployee(
    { ...base, loginEnabled: true, roleIds: [role!.id] },
    context(),
    { repository, identityGateway: gateway, accessRepository },
  );
  assert.equal(result.loginStatus, "FAILED");
  assert.equal((await listEmployees(context(), { repository })).length, 1);
});

test("failed staff invite can be resent", async () => {
  const repository = new InMemoryEmployeeRepository();
  const accessRepository = new InMemoryAccessRepository();
  const role = (await listRoles(context().tenantContext)).find(
    (item) => item?.code === "ACCOUNTANT",
  );
  await configureRole(accessRepository, role!.id);
  let fail = true;
  const gateway: StaffIdentityGateway = {
    invite: async () => {
      if (fail) throw new Error("temporary");
      return { username: "user" };
    },
    resend: async () => {
      fail = false;
    },
    get: async () => ({ username: "user" }),
    disable: async () => {},
  };
  const failed = await createEmployee(
    {
      ...base,
      email: "finance@example.com",
      staffCategory: "NON_TEACHING",
      staffType: "ADMIN_STAFF",
      loginEnabled: true,
      roleIds: [role!.id],
    },
    context(),
    { repository, identityGateway: gateway, accessRepository },
  );
  const resent = await resendEmployeeInvite(failed.id, context(), {
    repository,
    identityGateway: gateway,
    accessRepository,
    inviteRetryCooldownMs: 0,
  });
  assert.equal(resent.loginStatus, "INVITED");
  assert.equal(resent.inviteAttempts, 2);
});

test("resend refuses a Cognito identity owned by another tenant", async () => {
  const repository = new InMemoryEmployeeRepository();
  const accessRepository = new InMemoryAccessRepository();
  const role = (await listRoles(context().tenantContext)).find((item) => item?.code === "TEACHER")!;
  await configureRole(accessRepository, role.id);
  const gateway: StaffIdentityGateway = {
    invite: async () => {
      throw new Error("User account already exists");
    },
    get: async () => ({
      username: "shared@example.com",
      tenantId: "another-tenant",
      roleCode: "TEACHER",
    }),
    resend: async () => {
      throw new Error("resend must not be called");
    },
    disable: async () => {},
  };
  const failed = await createEmployee(
    { ...base, email: "shared@example.com", loginEnabled: true, roleIds: [role.id] },
    context(),
    { repository, identityGateway: gateway, accessRepository },
  );

  const retried = await resendEmployeeInvite(failed.id, context(), {
    repository,
    identityGateway: gateway,
    accessRepository,
    inviteRetryCooldownMs: 0,
  });

  assert.equal(retried.loginStatus, "FAILED");
  assert.match(retried.inviteError ?? "", /another tenant/i);
});

test("retry reconciles Cognito success after ERP identity write failure", async () => {
  const repository = new InMemoryEmployeeRepository();
  const accessRepository = new InMemoryAccessRepository();
  const inviteAttemptRepository = new InMemoryEmployeeInviteAttemptRepository();
  const realUsers = new InMemoryUserRepository();
  let failCreate = true;
  const users: UserRepository = {
    list: (...args) => realUsers.list(...args),
    listPage: (...args) => realUsers.listPage(...args),
    getById: (...args) => realUsers.getById(...args),
    getByEmail: (...args) => realUsers.getByEmail(...args),
    getByLoginId: (...args) => realUsers.getByLoginId(...args),
    getByAuthUserId: (...args) => realUsers.getByAuthUserId(...args),
    activateInvite: (...args) => realUsers.activateInvite(...args),
    create: async (...args) => {
      if (failCreate) {
        failCreate = false;
        throw new Error("temporary database write failure");
      }
      return realUsers.create(...args);
    },
    update: (...args) => realUsers.update(...args),
    delete: (...args) => realUsers.delete(...args),
  };
  const role = (await listRoles(context().tenantContext)).find((item) => item?.code === "TEACHER")!;
  await configureRole(accessRepository, role.id);
  const gateway: StaffIdentityGateway = {
    invite: async () => ({ username: "cognito-teacher", subject: "cognito-subject" }),
    get: async () => ({ username: "cognito-teacher", subject: "cognito-subject" }),
    resend: async () => {},
    disable: async () => {},
  };
  const failed = await createEmployee(
    { ...base, loginEnabled: true, roleIds: [role.id] },
    context(),
    {
      repository,
      accessRepository,
      inviteAttemptRepository,
      identityGateway: gateway,
      userRepository: users,
    },
  );
  assert.equal(failed.loginStatus, "FAILED");

  const recovered = await resendEmployeeInvite(failed.id, context(), {
    repository,
    accessRepository,
    inviteAttemptRepository,
    identityGateway: gateway,
    userRepository: users,
    inviteRetryCooldownMs: 0,
  });
  assert.equal(recovered.loginStatus, "INVITED");
  assert.ok(recovered.userId);
  assert.equal((await realUsers.list("employee-test-tenant")).length, 1);
  assert.equal((await accessRepository.listAssignments("employee-test-tenant")).length, 1);
  assert.equal((await inviteAttemptRepository.list("employee-test-tenant", failed.id)).length, 2);
});

test("retry reconciles an already confirmed Cognito user without resending an invite", async () => {
  const repository = new InMemoryEmployeeRepository();
  const accessRepository = new InMemoryAccessRepository();
  const users = new InMemoryUserRepository();
  const role = (await listRoles(context().tenantContext)).find((item) => item?.code === "TEACHER")!;
  await configureRole(accessRepository, role.id);
  let resendCalls = 0;
  const gateway: StaffIdentityGateway = {
    invite: async () => {
      throw new Error("ERP identity write did not complete");
    },
    get: async () => ({
      username: "confirmed-teacher@example.com",
      subject: "confirmed-cognito-subject",
      tenantId: "employee-test-tenant",
      roleCode: "TEACHER",
      status: "CONFIRMED",
    }),
    resend: async () => {
      resendCalls += 1;
    },
    disable: async () => {},
  };
  const failed = await createEmployee(
    {
      ...base,
      email: "confirmed-teacher@example.com",
      loginEnabled: true,
      roleIds: [role.id],
    },
    context(),
    { repository, identityGateway: gateway, accessRepository, userRepository: users },
  );
  await repository.update("employee-test-tenant", failed.id, {
    inviteAttempts: 5,
    lastInviteAttemptAt: new Date(),
  });

  const recovered = await resendEmployeeInvite(failed.id, context(), {
    repository,
    identityGateway: gateway,
    accessRepository,
    userRepository: users,
    inviteRetryCooldownMs: 0,
  });

  assert.equal(resendCalls, 0);
  assert.equal(recovered.loginStatus, "ACTIVE");
  assert.ok(recovered.userId);
  assert.equal((await users.list("employee-test-tenant"))[0]?.status, "ACTIVE");
});
