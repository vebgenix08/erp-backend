import assert from "node:assert/strict";
import test from "node:test";
import type { RequestContext } from "@school-erp/api";
import type { AuthRoleAssignment } from "@school-erp/auth";
import { ForbiddenError } from "@school-erp/errors";
import { assertFinanceResourceAccess, resolveFinanceAccessScope } from "../../../finance-scope";

function context(scopes: AuthRoleAssignment[]): RequestContext {
  return {
    requestId: "scope_test",
    method: "POST",
    path: "/finance",
    headers: {},
    query: {},
    body: {},
    params: {},
    tenantContext: { tenantId: "tenant_one", source: "jwt-claims", resolvedAt: new Date() },
    authContext: {
      source: "jwt-claims",
      authenticatedAt: new Date(),
      user: {
        id: "staff_one",
        permissions: ["finance.payment.read"],
        scopes,
        source: "jwt-claims",
      },
    },
  };
}

function roleScope(scope: AuthRoleAssignment["scope"]): AuthRoleAssignment {
  return {
    assignmentId: "assignment_one",
    roleId: "role_one",
    roleCode: "TEST",
    scope,
    permissions: ["finance.payment.read"],
  };
}

test("finance scope fails closed when the permission has no assigned scope", () => {
  assert.throws(
    () => resolveFinanceAccessScope(context([]), "finance.payment.read"),
    ForbiddenError,
  );
});

test("finance permission scope keeps separate campus/class grants separate", () => {
  const access = resolveFinanceAccessScope(
    context([
      roleScope({ scopeType: "CLASS", campusIds: ["campus_one"], classIds: ["class_one"] }),
      roleScope({ scopeType: "CLASS", campusIds: ["campus_two"], classIds: ["class_two"] }),
    ]),
    "finance.payment.read",
  );
  assert.equal(access.allows({ campusId: "campus_one", classId: "class_one" }), true);
  assert.equal(access.allows({ campusId: "campus_two", classId: "class_two" }), true);
  assert.equal(access.allows({ campusId: "campus_one", classId: "class_two" }), false);
});

test("finance section scope requires both the allowed campus and section", () => {
  const access = resolveFinanceAccessScope(
    context([
      roleScope({ scopeType: "SECTION", campusIds: ["campus_one"], sectionIds: ["section_a"] }),
    ]),
    "finance.payment.read",
  );
  assert.doesNotThrow(() =>
    assertFinanceResourceAccess(access, { campusId: "campus_one", sectionId: "section_a" }),
  );
  assert.throws(
    () =>
      assertFinanceResourceAccess(access, {
        campusId: "campus_two",
        sectionId: "section_a",
      }),
    ForbiddenError,
  );
  assert.throws(
    () =>
      assertFinanceResourceAccess(access, {
        campusId: "campus_one",
        sectionId: "section_b",
      }),
    ForbiddenError,
  );
});

test("program scope remains valid when the assignment does not include campus IDs", () => {
  const access = resolveFinanceAccessScope(
    context([roleScope({ scopeType: "PROGRAM", programIds: ["program_one"] })]),
    "finance.payment.read",
  );
  assert.doesNotThrow(() =>
    assertFinanceResourceAccess(access, { campusId: "campus_one", programId: "program_one" }),
  );
  assert.throws(
    () =>
      assertFinanceResourceAccess(access, { campusId: "campus_one", programId: "program_two" }),
    ForbiddenError,
  );
});
