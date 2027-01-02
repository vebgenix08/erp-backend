import test from "node:test";
import assert from "node:assert/strict";
import { createTenantContext } from "@school-erp/tenancy";
import { InMemoryIdentityAuditRepository } from "../identity-audit.repository";
import { InMemoryAccessRepository } from "../access.repository";
import { assignUserRole, saveRolePermissions } from "../access.service";
import { InMemoryRoleRepository } from "../../roles/roles.repository";
import { resolvePrincipalAuthorization } from "../authorization.service";
import type { UserRepository } from "../../users/users.repository";
test("role assignments are tenant isolated and scoped", async () => {
  const r = new InMemoryAccessRepository();
  await r.assignRole("tenant_1", "user_1", "role_1", {
    scopeType: "CAMPUS",
    campusIds: ["campus_1"],
  });
  assert.equal((await r.listAssignments("tenant_1")).length, 1);
  assert.equal((await r.listAssignments("tenant_2")).length, 0);
});
test("role permissions replace the previous binding set", async () => {
  const r = new InMemoryAccessRepository();
  await r.setRolePermissions("tenant_1", "role_1", ["identity.user.read"]);
  const v = await r.setRolePermissions("tenant_1", "role_1", [
    "identity.user.read",
    "identity.user.invite",
  ]);
  assert.equal(v.length, 2);
  assert.equal((await r.listRolePermissions("tenant_1")).length, 2);
});
test("assignment paging filters only the visible user set and keeps history", async () => {
  const r = new InMemoryAccessRepository();
  await r.assignRole("tenant_1", "user_1", "role_1", { scopeType: "TENANT" });
  await r.assignRole("tenant_1", "user_2", "role_1", {
    scopeType: "CAMPUS",
    campusIds: ["campus_2"],
  });
  await r.assignRole("tenant_1", "user_3", "role_2", { scopeType: "TENANT" });
  const visible = await r.listAssignmentPage("tenant_1", {
    userIds: ["user_1", "user_3"],
    page: 1,
    pageSize: 10,
  });
  assert.equal(visible.total, 2);
  assert.deepEqual(
    new Set(visible.items.map((item) => item.userId)),
    new Set(["user_1", "user_3"]),
  );
  const revoked = await r.revokeAssignment(
    "tenant_1",
    visible.items.find((item) => item.userId === "user_1")!.id,
  );
  assert.equal(revoked?.isActive, false);
  assert.equal((await r.listAssignmentPage("tenant_1", { userId: "user_1" })).total, 1);
});

test("permission changes reject missing roles and keep Tenant Admin access immutable", async () => {
  const tenantId = "tenant_1";
  const roles = new InMemoryRoleRepository();
  const access = new InMemoryAccessRepository();
  const audit = new InMemoryIdentityAuditRepository();
  const tenantAdmin = await roles.create(tenantId, {
    code: "TENANT_ADMIN",
    name: "Tenant Admin",
    isSystemRole: true,
  });
  const accountant = await roles.create(tenantId, {
    code: "ACCOUNTANT",
    name: "Accountant",
    isSystemRole: true,
  });
  const student = await roles.create(tenantId, {
    code: "STUDENT",
    name: "Student",
    isSystemRole: true,
  });
  const parent = await roles.create(tenantId, {
    code: "PARENT",
    name: "Parent",
    isSystemRole: true,
  });
  const unconfiguredRole = await roles.create(tenantId, {
    code: "UNCONFIGURED",
    name: "Unconfigured Role",
  });
  await access.assignRole(tenantId, "accountant-user", accountant.id, { scopeType: "TENANT" });
  const context = {
    requestId: "request_1",
    path: "/access/role-permissions",
    method: "PUT" as const,
    headers: {},
    query: {},
    body: {},
    params: {},
    authContext: {
      source: "headers" as const,
      authenticatedAt: new Date(),
      user: {
        id: "admin-user",
        permissions: ["identity.permissions.assign" as const, "identity.role.assign" as const],
        source: "headers" as const,
      },
    },
    tenantContext: createTenantContext({ tenantId, source: "request" }),
  };
  const dependencies = {
    repository: access,
    roleRepository: roles,
    auditRepository: audit,
  };

  await assert.rejects(
    saveRolePermissions(
      { roleId: "missing-role", permissions: ["finance.payment.read"] },
      context,
      dependencies,
    ),
    /role not found/,
  );
  await assert.rejects(
    saveRolePermissions(
      { roleId: tenantAdmin.id, permissions: ["identity.permissions.assign"] },
      context,
      dependencies,
    ),
    /Tenant Admin permissions are managed automatically/,
  );
  await assert.rejects(
    saveRolePermissions(
      { roleId: student.id, permissions: ["academics.student.read"] },
      context,
      dependencies,
    ),
    /Student and Parent portal access is managed through linked portal accounts/,
  );
  await assert.rejects(
    saveRolePermissions(
      { roleId: parent.id, permissions: ["academics.student.read"] },
      context,
      dependencies,
    ),
    /Student and Parent portal access is managed through linked portal accounts/,
  );
  assert.equal((await access.listRolePermissions(tenantId)).length, 0);

  await saveRolePermissions(
    { roleId: accountant.id, permissions: ["finance.payment.read"] },
    context,
    dependencies,
  );
  assert.deepEqual(
    (await access.listRolePermissions(tenantId)).map((binding) => binding.permission),
    ["finance.payment.read"],
  );
  assert.equal(audit.records.length, 1);

  await assert.rejects(
    assignUserRole(
      { userId: "new-user", roleId: unconfiguredRole.id, scope: { scopeType: "TENANT" } },
      context,
      dependencies,
    ),
    /no permissions configured/i,
  );
  const assignment = await assignUserRole(
    { userId: "new-user", roleId: accountant.id, scope: { scopeType: "TENANT" } },
    context,
    dependencies,
  );
  assert.equal(assignment.userId, "new-user");
  await assignUserRole(
    { userId: "tenant-admin-user", roleId: tenantAdmin.id, scope: { scopeType: "TENANT" } },
    context,
    dependencies,
  );
  assert.ok(
    (await access.listRolePermissions(tenantId)).some(
      (binding) => binding.roleId === tenantAdmin.id,
    ),
  );
  await assert.rejects(
    assignUserRole(
      { userId: "new-student", roleId: student.id, scope: { scopeType: "TENANT" } },
      context,
      dependencies,
    ),
    /linked student or parent account/i,
  );

  const now = new Date();
  const users = {
    getByAuthUserId: async (requestedTenantId: string, principalId: string) =>
      requestedTenantId === tenantId && principalId === "accountant-principal"
        ? {
            id: "accountant-user",
            tenantId,
            authUserId: principalId,
            email: "accountant@example.com",
            name: "Accountant",
            status: "ACTIVE" as const,
            createdAt: now,
            updatedAt: now,
          }
        : null,
  } as unknown as UserRepository;
  const readBindings = access.listRolePermissions.bind(access);
  const scopes: (readonly string[] | undefined)[] = [];
  access.listRolePermissions = async (tenant, roleIds) => {
    scopes.push(roleIds);
    return readBindings(tenant, roleIds);
  };
  const session = await resolvePrincipalAuthorization(tenantId, "accountant-principal", {
    accessRepository: access,
    roleRepository: roles,
    userRepository: users,
  });
  assert.deepEqual(session?.permissions, ["finance.payment.read"]);
  assert.deepEqual(scopes, [[accountant.id]]);
  assert.deepEqual(await readBindings(tenantId, []), []);
  assert.deepEqual(await readBindings("other-tenant", [accountant.id]), []);
  await access.setRolePermissions(tenantId, accountant.id, []);
  const revoked = await resolvePrincipalAuthorization(tenantId, "accountant-principal", {
    accessRepository: access,
    roleRepository: roles,
    userRepository: users,
  });
  assert.deepEqual(revoked?.permissions, []);
});
