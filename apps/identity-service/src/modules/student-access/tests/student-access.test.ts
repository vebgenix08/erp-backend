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
  getMyPortalContext,
  submitMyPractice,
  setMyPortalProfilePhoto,
  getMyPortalFeeLedger,
  getMyPortalSemesterAttendance,
  getMyPortalPaymentAvailability,
  getMyPortalReceiptPdf,
  createMyPortalRazorpayOrder,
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
      financeFunctionName: "finance",
      settingsFunctionName: "settings",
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

test("portal context returns linked children when the employee role is not assigned", async () => {
  const fixture = setup();
  await configureInstitutionAccess({ institutionCode: "TBL" }, context(), fixture.deps);
  const first = await provisionPortalAccount(
      { studentId: "student-1", accountType: "STUDENT" },
      context(),
      fixture.deps,
    ),
    second = await provisionPortalAccount(
      { studentId: "student-2", accountType: "STUDENT" },
      context(),
      fixture.deps,
    );
  const parent = await provisionPortalAccount(
    { studentId: "student-1", accountType: "PARENT", email: "parent@example.com" },
    context(),
    fixture.deps,
  );
  await provisionPortalAccount(
    { studentId: "student-2", accountType: "PARENT", email: "parent@example.com" },
    context(),
    fixture.deps,
  );
  await activatePortalAccountLogin(
    "tenant-test",
    `sub-${parent.account.loginId}`,
    fixture.repository,
  );
  const parentRecord = await fixture.repository.getAccount("tenant-test", parent.account.id);
  if (!parentRecord) throw new Error("parent portal account was not found");
  await fixture.repository.updateAccount({
    ...parentRecord,
    profilePhotoFileId: "file_parent_photo",
  });
  fixture.deps.settingsFunctionName = "settings";

  const requestedStudentIds: string[] = [];
  let institutionContextCalls = 0;
  const invoker: InternalServiceInvoker = {
    invoke: async <TPayload, TResult>(
      _name: string,
      request: { operation: string; payload: TPayload },
    ) => {
      const payload = request.payload as Record<string, string>;
      if (request.operation === "GET_STUDENT_PORTAL_CONTEXT") {
        requestedStudentIds.push(payload.studentId!);
        return {
          studentId: payload.studentId,
          fullName: `Student ${payload.studentId}`,
          campusId: "campus-1",
          academicYearId: "year-1",
          academicUnitId: "unit-school",
          attendance: {
            held: 0,
            attended: 0,
            absent: 0,
            percentage: null,
            bySubject: [],
            recentSessions: [],
          },
        } as TResult;
      }
      if (request.operation === "GET_INSTITUTION_CONTEXT") {
        institutionContextCalls += 1;
        return {
          campus: { name: "North Campus" },
          academicYear: { name: "2026–27" },
          academicUnits: [{ id: "unit-school", name: "School Education", type: "SCHOOL" }],
        } as TResult;
      }
      throw new Error(`Unexpected internal operation: ${request.operation}`);
    },
  };
  fixture.deps.invoker = invoker;

  const requestContext = context();
  requestContext.authContext!.user = {
    ...requestContext.authContext!.user!,
    id: `sub-${parent.account.loginId}`,
    role: undefined,
  };
  await assert.rejects(
    submitMyPractice({ studentId: "student-1" }, requestContext, fixture.deps),
    /only the linked student/i,
  );
  const result = await getMyPortalContext(requestContext, fixture.deps);

  assert.equal(result.accountType, "PARENT");
  assert.equal(result.loginId, parent.account.loginId);
  assert.equal(result.email, "parent@example.com");
  assert.equal(result.profilePhotoFileId, "file_parent_photo");
  assert.deepEqual(requestedStudentIds.sort(), ["student-1", "student-2"]);
  assert.deepEqual(result.students.map((student) => student.studentId).sort(), [
    "student-1",
    "student-2",
  ]);
  assert.ok(result.students.every((student) => student.campusName === "North Campus"));
  assert.ok(result.students.every((student) => student.academicUnitType === "SCHOOL"));
  assert.ok(result.students.every((student) => student.academicUnitName === "School Education"));
  assert.equal(institutionContextCalls, 1);
  assert.ok(!requestedStudentIds.includes("student-not-linked"));
  assert.ok(first.account && second.account);
});

test("portal context rejects a role that does not match the provisioned account type", async () => {
  const fixture = setup();
  await configureInstitutionAccess({ institutionCode: "TBL" }, context(), fixture.deps);
  const issued = await provisionPortalAccount(
    { studentId: "student-1", accountType: "STUDENT" },
    context(),
    fixture.deps,
  );
  await activatePortalAccountLogin(
    "tenant-test",
    `sub-${issued.account.loginId}`,
    fixture.repository,
  );
  const requestContext = context();
  requestContext.authContext!.user = {
    ...requestContext.authContext!.user!,
    id: `sub-${issued.account.loginId}`,
    role: "PARENT",
  };
  await assert.rejects(
    () => getMyPortalContext(requestContext, fixture.deps),
    /active student or parent/i,
  );
});

test("portal members can attach only an owned uploaded profile photo to their account", async () => {
  const fixture = setup();
  await configureInstitutionAccess({ institutionCode: "TBL" }, context(), fixture.deps);
  const issued = await provisionPortalAccount(
    { studentId: "student-1", accountType: "STUDENT" },
    context(),
    fixture.deps,
  );
  await activatePortalAccountLogin(
    "tenant-test",
    `sub-${issued.account.loginId}`,
    fixture.repository,
  );
  Object.assign(fixture.deps, { storageFunctionName: "storage-test" });
  const operations: string[] = [];
  fixture.deps.invoker = {
    invoke: async <TPayload, TResult>(
      _name: string,
      request: { operation: string; payload: TPayload },
    ) => {
      operations.push(request.operation);
      assert.deepEqual(request.payload, {
        tenantId: "tenant-test",
        fileId: "file_owned_photo",
        userId: `sub-${issued.account.loginId}`,
      });
      return true as TResult;
    },
  };
  const memberContext = context();
  memberContext.authContext!.user = {
    ...memberContext.authContext!.user!,
    id: `sub-${issued.account.loginId}`,
    role: "STUDENT",
  };

  const savedFileId = await setMyPortalProfilePhoto(
    "file_owned_photo",
    memberContext,
    fixture.deps,
  );
  assert.equal(savedFileId, "file_owned_photo");
  assert.equal(
    (await fixture.repository.getAccount("tenant-test", issued.account.id))?.profilePhotoFileId,
    "file_owned_photo",
  );
  assert.deepEqual(operations, ["VERIFY_PORTAL_PROFILE_PHOTO"]);

  const removedFileId = await setMyPortalProfilePhoto(null, memberContext, fixture.deps);
  assert.equal(removedFileId, null);
  assert.equal(
    (await fixture.repository.getAccount("tenant-test", issued.account.id))?.profilePhotoFileId,
    undefined,
  );
});

test("portal members cannot link another account's photo", async () => {
  const fixture = setup();
  await configureInstitutionAccess({ institutionCode: "TBL" }, context(), fixture.deps);
  const issued = await provisionPortalAccount(
    { studentId: "student-1", accountType: "PARENT" },
    context(),
    fixture.deps,
  );
  await activatePortalAccountLogin(
    "tenant-test",
    `sub-${issued.account.loginId}`,
    fixture.repository,
  );
  Object.assign(fixture.deps, { storageFunctionName: "storage-test" });
  fixture.deps.invoker = {
    invoke: async <_TPayload, TResult>() => false as TResult,
  };
  const memberContext = context();
  memberContext.authContext!.user = {
    ...memberContext.authContext!.user!,
    id: `sub-${issued.account.loginId}`,
    role: "PARENT",
  };

  await assert.rejects(
    () => setMyPortalProfilePhoto("file_someone_elses_photo", memberContext, fixture.deps),
    /uploaded by this account/i,
  );
  assert.equal(
    (await fixture.repository.getAccount("tenant-test", issued.account.id))?.profilePhotoFileId,
    undefined,
  );
});

test("portal fee ledger only invokes finance for a student linked to the authenticated account", async () => {
  const fixture = setup();
  await configureInstitutionAccess({ institutionCode: "TBL" }, context(), fixture.deps);
  const issued = await provisionPortalAccount(
    { studentId: "student-1", accountType: "STUDENT" },
    context(),
    fixture.deps,
  );
  await activatePortalAccountLogin(
    "tenant-test",
    `sub-${issued.account.loginId}`,
    fixture.repository,
  );
  const requestContext = context();
  requestContext.authContext!.user = {
    ...requestContext.authContext!.user!,
    id: `sub-${issued.account.loginId}`,
    role: "STUDENT",
  };
  const operations: string[] = [];
  fixture.deps.invoker = {
    invoke: async <TPayload, TResult>(
      _name: string,
      request: { operation: string; payload: TPayload },
    ) => {
      operations.push(request.operation);
      if (request.operation === "GET_STUDENT_ACCESS_CONTEXT")
        return {
          studentId: "student-1",
          campusId: "campus-1",
          academicYearId: "year-1",
        } as TResult;
      if (request.operation === "GET_INSTITUTION_CONTEXT")
        return { campus: { name: "North Campus" }, academicYear: { name: "2026–27" } } as TResult;
      if (request.operation === "GET_STUDENT_PORTAL_FEE_LEDGER") {
        const payload = request.payload as Record<string, string>;
        assert.equal(payload.academicYearId, "year-1");
        assert.equal(payload.academicYear, "2026–27");
        return { studentName: "Student student-1", balance: 0 } as TResult;
      }
      throw new Error(`Unexpected internal operation: ${request.operation}`);
    },
  };
  fixture.deps.financeFunctionName = "finance";
  fixture.deps.settingsFunctionName = "settings";

  await assert.rejects(
    () => getMyPortalFeeLedger("student-1", requestContext, fixture.deps, "unlinked-year"),
    /outside/,
  );
  await assert.rejects(
    () => getMyPortalSemesterAttendance("student-2", "term-1", requestContext, fixture.deps),
    /not linked/,
  );
  const ledger = await getMyPortalFeeLedger("student-1", requestContext, fixture.deps);
  assert.equal(ledger.studentName, "Student student-1");
  assert.ok(operations.includes("GET_STUDENT_PORTAL_FEE_LEDGER"));
  await assert.rejects(
    () => getMyPortalFeeLedger("student-2", requestContext, fixture.deps),
    /not linked/i,
  );
  assert.equal(
    operations.filter((operation) => operation === "GET_STUDENT_PORTAL_FEE_LEDGER").length,
    1,
  );
});

test("portal receipt and online-payment calls pass only linked student identities to finance", async () => {
  const fixture = setup();
  await configureInstitutionAccess({ institutionCode: "TBL" }, context(), fixture.deps);
  const issued = await provisionPortalAccount(
    { studentId: "student-1", accountType: "STUDENT" },
    context(),
    fixture.deps,
  );
  await activatePortalAccountLogin(
    "tenant-test",
    `sub-${issued.account.loginId}`,
    fixture.repository,
  );
  const requestContext = context();
  requestContext.authContext!.user = {
    ...requestContext.authContext!.user!,
    id: `sub-${issued.account.loginId}`,
    role: "STUDENT",
  };
  fixture.deps.financeFunctionName = "finance";
  const calls: Array<{ operation: string; payload: Record<string, unknown> }> = [];
  fixture.deps.invoker = {
    invoke: async <TPayload, TResult>(
      _name: string,
      request: { operation: string; payload: TPayload },
    ) => {
      const payload = request.payload as Record<string, unknown>;
      calls.push({ operation: request.operation, payload });
      if (request.operation === "GET_STUDENT_ACCESS_CONTEXT")
        return {
          studentId: "student-1",
          academicYearId: "year-1",
          campusId: "campus-1",
          portalYearActive: true,
        } as TResult;
      if (request.operation === "GET_PORTAL_RAZORPAY_AVAILABILITY")
        return { enabled: true } as TResult;
      if (request.operation === "GET_PORTAL_RECEIPT_PDF")
        return {
          fileName: "receipt.pdf",
          contentType: "application/pdf",
          base64: "JVBERi0=",
        } as TResult;
      if (request.operation === "CREATE_PORTAL_RAZORPAY_ORDER")
        return { gatewayOrderId: "gateway-order" } as TResult;
      throw new Error(`Unexpected internal operation: ${request.operation}`);
    },
  };

  assert.deepEqual(await getMyPortalPaymentAvailability(requestContext, fixture.deps), {
    enabled: true,
  });
  assert.equal(
    (await getMyPortalReceiptPdf("payment-1", requestContext, fixture.deps)).fileName,
    "receipt.pdf",
  );
  await assert.rejects(
    () =>
      createMyPortalRazorpayOrder(
        { studentId: "student-not-linked", allocations: [], idempotencyKey: "attempt-1" },
        requestContext,
        fixture.deps,
      ),
    /not linked/i,
  );
  assert.equal(
    calls.find((call) => call.operation === "GET_PORTAL_RECEIPT_PDF")?.payload
      .allowedStudentIds instanceof Array,
    true,
  );
  assert.deepEqual(
    calls.find((call) => call.operation === "GET_PORTAL_RECEIPT_PDF")?.payload.allowedStudentIds,
    ["student-1"],
  );
  assert.equal(
    calls.some((call) => call.operation === "CREATE_PORTAL_RAZORPAY_ORDER"),
    false,
  );
  await createMyPortalRazorpayOrder(
    { studentId: "student-1", academicYearId: "draft" },
    requestContext,
    fixture.deps,
  );
  assert.equal(
    calls.find((c) => c.operation === "CREATE_PORTAL_RAZORPAY_ORDER")?.payload.academicYearId,
    "year-1",
  );
});

test("student practice rejects another learner and derives tenant and author from the login", async () => {
  const fixture = setup();
  await configureInstitutionAccess({ institutionCode: "TBL" }, context(), fixture.deps);
  const issued = await provisionPortalAccount(
    { studentId: "student-1", accountType: "STUDENT" },
    context(),
    fixture.deps,
  );
  const subject = "sub-" + issued.account.loginId;
  await activatePortalAccountLogin("tenant-test", subject, fixture.repository);
  const ctx = context();
  ctx.authContext!.user = { ...ctx.authContext!.user!, id: subject, role: "STUDENT" };
  await assert.rejects(
    submitMyPractice({ studentId: "student-2" }, ctx, fixture.deps),
    /linked student/i,
  );
  const invoker: InternalServiceInvoker = {
    invoke: async <TPayload, TResult>(
      _name: string,
      request: { operation: string; payload: TPayload },
    ) => {
      assert.equal(request.operation, "SUBMIT_PRACTICE_RESPONSE");
      const payload = request.payload as Record<string, string>;
      assert.equal(payload.actorId, subject);
      assert.equal(payload.tenantId, "tenant-test");
      return { version: 1 } as TResult;
    },
  };
  const result = await submitMyPractice(
    { studentId: "student-1", tenantId: "other", actorId: "other" },
    ctx,
    { ...fixture.deps, invoker },
  );
  assert.equal(result.version, 1);
});

test("scoped class teachers can issue student credentials only while responsible for the current section", async () => {
  const fixture = setup((id) => ({ ...profile(id), classTeacherAccess: id === "student-1" }));
  const deps = {
    ...fixture.deps,
    classEmployee: async () => ({ id: "staff-1", status: "ACTIVE" }),
  };
  const ctx = context();
  const permission = "identity.student-access.manage-class";
  ctx.authContext!.user = {
    id: "teacher",
    role: "CLASS_TEACHER",
    source: "request",
    permissions: [permission],
    scopes: [
      {
        roleCode: "CLASS_TEACHER",
        roleId: "r",
        assignmentId: "a",
        permissions: [permission],
        scope: { scopeType: "SECTION", sectionIds: ["section-1"] },
      },
    ],
  };
  await configureInstitutionAccess({ institutionCode: "TBL" }, context(), deps);
  const issue = (studentId: string, accountType = "STUDENT") =>
    provisionPortalAccount({ studentId, accountType }, ctx, deps);
  await assert.rejects(issue("student-2"), /outside your assigned section/);
  await assert.rejects(issue("student-1", "PARENT"), /saved profile/);
  await assert.rejects(
    provisionPortalAccount(
      { studentId: "student-1", accountType: "STUDENT", email: "alternate@example.com" },
      ctx,
      deps,
    ),
    /saved profile/,
  );
  const res = await issue("student-1");
  const parent = await provisionPortalAccount(
    { studentId: "student-1", accountType: "PARENT" },
    context(),
    deps,
  );
  const view = await getStudentPortalAccess("student-1", ctx, deps);
  assert.equal(view.studentAccount?.loginId, res.account.loginId);
  assert.equal(view.parentAccount, null);
  await assert.rejects(resetPortalPassword(parent.account.id, ctx, deps), /student logins/);
  await resetPortalPassword(res.account.id, ctx, deps);
  ctx.authContext!.user!.scopes![0]!.scope.sectionIds = ["other"];
  await assert.rejects(
    resetPortalPassword(res.account.id, ctx, deps),
    /outside your assigned section/,
  );
  await assert.rejects(
    getStudentPortalAccess("student-1", ctx, deps),
    /outside your assigned section/,
  );
  assert.equal(fixture.resets.length, 1);
});
