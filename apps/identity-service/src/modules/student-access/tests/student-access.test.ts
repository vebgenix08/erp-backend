import test from "node:test";
import assert from "node:assert/strict";
import type { RequestContext } from "@school-erp/api";
import type { InternalServiceInvoker } from "@school-erp/service-client";
import { InMemoryAccessRepository } from "../../access/access.repository";
import { InMemoryIdentityAuditRepository } from "../../access/identity-audit.repository";
import { InMemoryRoleRepository } from "../../roles/roles.repository";
import { InMemoryUserRepository } from "../../users/users.repository";
import type { PortalIdentityGateway, StudentAccessContext } from "../student-access.model";
import { InMemoryStudentAccessRepository } from "../student-access.repository";
import {
  configureInstitutionAccess,
  activatePortalAccountLogin,
  getStudentPortalAccess,
  provisionPortalAccount,
  resetPortalPassword,
} from "../student-access.service";

function context(): RequestContext {
  return {
    requestId: "req",
    path: "graphql",
    method: "POST",
    headers: {},
    query: {},
    body: {},
    params: {},
    tenantContext: { tenantId: "tenant-test", source: "request", resolvedAt: new Date() },
    authContext: {
      source: "request",
      authenticatedAt: new Date(),
      user: {
        id: "admin",
        role: "TENANT_ADMIN",
        source: "request",
        permissions: [
          "identity.student-access.read",
          "identity.student-access.manage",
          "identity.student-access.reset-password",
        ],
      },
    },
  } as RequestContext;
}
function profile(
  studentId = "student-1",
  sectionId: string | null = "section-1",
): StudentAccessContext {
  return {
    studentId,
    name: `Student ${studentId}`,
    admissionNumber: "ADM-1",
    registrationNumber: "REG-1",
    campusId: "campus-1",
    academicYearId: "year-1",
    classId: "class-1",
    ...(sectionId ? { sectionId } : {}),
    guardian: { name: "Meera Parent", phone: "9999999999", relation: "Mother" },
  };
}
function setup(resolveStudent: (studentId: string) => StudentAccessContext = (id) => profile(id)) {
  const repository = new InMemoryStudentAccessRepository(),
    users = new InMemoryUserRepository(),
    roles = new InMemoryRoleRepository(),
    access = new InMemoryAccessRepository(),
    audit = new InMemoryIdentityAuditRepository();
  const created: string[] = [],
    resets: string[] = [],
    deleted: string[] = [];
  const identityGateway: PortalIdentityGateway = {
    create: async (input) => {
      created.push(input.username);
      return { username: input.username, subject: `sub-${input.username}` };
    },
    setTemporaryPassword: async (username) => {
      resets.push(username);
    },
    disable: async () => {},
    enable: async () => {},
    delete: async (username) => {
      deleted.push(username);
    },
  };
  const invoker: InternalServiceInvoker = {
    invoke: async <TPayload, TResult>(_name: string, request: { payload: TPayload }) =>
      resolveStudent(String((request.payload as { studentId: string }).studentId)) as TResult,
  };
  return {
    deps: {
      repository,
      users,
      roles,
      access,
      audit,
      identityGateway,
      invoker,
      academicsFunctionName: "academics",
    },
    repository,
    users,
    created,
    resets,
    deleted,
  };
}

test("student access requires a confirmed section", async () => {
  const fixture = setup((id) => profile(id, null));
  await configureInstitutionAccess({ institutionCode: "TBL" }, context(), fixture.deps);
  await assert.rejects(
    () =>
      provisionPortalAccount(
        { studentId: "student-1", accountType: "STUDENT" },
        context(),
        fixture.deps,
      ),
    /class and section/i,
  );
  assert.equal(fixture.created.length, 0);
});

test("student login works without email and password reset is auditable", async () => {
  const fixture = setup();
  await configureInstitutionAccess({ institutionCode: "TBL" }, context(), fixture.deps);
  const issued = await provisionPortalAccount(
    { studentId: "student-1", accountType: "STUDENT" },
    context(),
    fixture.deps,
  );
  assert.match(issued.account.loginId, /^TBL-S\d{5}$/);
  assert.equal(issued.account.email, undefined);
  assert.equal(typeof issued.temporaryPassword, "string");
  assert.equal(issued.temporaryPassword?.length, 16);
  const storedUser = await fixture.users.getByLoginId("tenant-test", issued.account.loginId);
  assert.equal(storedUser?.principalType, "STUDENT");
  const reset = await resetPortalPassword(issued.account.id, context(), fixture.deps);
  assert.notEqual(reset.temporaryPassword, issued.temporaryPassword);
  assert.deepEqual(fixture.resets, [issued.account.loginId]);
});

test("first successful portal session marks an invited account active", async () => {
  const fixture = setup();
  await configureInstitutionAccess({ institutionCode: "TBL" }, context(), fixture.deps);
  const issued = await provisionPortalAccount(
    { studentId: "student-1", accountType: "STUDENT" },
    context(),
    fixture.deps,
  );
  const activated = await activatePortalAccountLogin(
    "tenant-test",
    `sub-${issued.account.loginId}`,
    fixture.repository,
  );
  assert.equal(activated?.status, "ACTIVE");
  assert.equal(
    (await fixture.repository.getAccount("tenant-test", issued.account.id))?.status,
    "ACTIVE",
  );
});

test("an existing parent account links a second student without creating another Cognito user", async () => {
  const fixture = setup();
  await configureInstitutionAccess({ institutionCode: "TBL" }, context(), fixture.deps);
  const first = await provisionPortalAccount(
    { studentId: "student-1", accountType: "PARENT", email: "parent@example.com" },
    context(),
    fixture.deps,
  );
  const second = await provisionPortalAccount(
    { studentId: "student-2", accountType: "PARENT", email: "PARENT@example.com" },
    context(),
    fixture.deps,
  );
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.temporaryPassword, null);
  assert.deepEqual(second.account.studentIds.sort(), ["student-1", "student-2"]);
  assert.equal(fixture.created.length, 1);
  const access = await getStudentPortalAccess("student-2", context(), fixture.deps);
  assert.equal(access.parentAccount?.id, first.account.id);
});
