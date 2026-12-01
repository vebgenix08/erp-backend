import test from "node:test";
import assert from "node:assert/strict";
import type { RequestContext } from "@school-erp/api";
import {
  requiredWorkspaceOperationPermission,
  requireWorkspaceOperationPermission,
} from "../workspace-operation-permissions";

function context(permissions: string[]): RequestContext {
  return {
    requestId: "request-authorization",
    path: "graphql:teacherWorkloadWorkspace",
    method: "POST",
    headers: {},
    query: {},
    body: {},
    params: {},
    tenantContext: {
      tenantId: "tenant-one",
      source: "jwt-claims",
      resolvedAt: new Date(),
    },
    authContext: {
      source: "jwt-claims",
      authenticatedAt: new Date(),
      user: {
        id: "teacher-one",
        role: "TEACHER",
        permissions: permissions as never,
        source: "jwt-claims",
      },
    },
  } as RequestContext;
}

test("teacher workspace operations reject an empty permission matrix", () => {
  assert.throws(
    () => requireWorkspaceOperationPermission("teacherWorkloadWorkspace", context([])),
    /missing permission: academics\.teacher-workload\.read/i,
  );
});

test("teacher workspace operations accept the configured permission", () => {
  assert.doesNotThrow(() =>
    requireWorkspaceOperationPermission(
      "teacherWorkloadWorkspace",
      context(["academics.teacher-workload.read"]),
    ),
  );
});

test("read and write operations use separate permissions", () => {
  assert.equal(
    requiredWorkspaceOperationPermission("teacherAttendanceWorkspace"),
    "academics.attendance.read",
  );
  assert.equal(
    requiredWorkspaceOperationPermission("saveTeacherAttendance"),
    "academics.attendance.mark",
  );
  assert.equal(
    requiredWorkspaceOperationPermission("createTeacherAttendanceSession"),
    "academics.attendance.mark",
  );
  assert.throws(
    () =>
      requireWorkspaceOperationPermission(
        "saveTeacherAttendance",
        context(["academics.attendance.read"]),
      ),
    /missing permission: academics\.attendance\.mark/i,
  );
});

test("operations outside the workspace gate keep their service-level authorization", () => {
  assert.equal(requiredWorkspaceOperationPermission("academicPrograms"), undefined);
  assert.doesNotThrow(() => requireWorkspaceOperationPermission("academicPrograms", context([])));
});
