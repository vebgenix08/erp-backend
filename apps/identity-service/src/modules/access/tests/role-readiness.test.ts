import assert from "node:assert/strict";
import test from "node:test";
import { assertRoleReadyForWorkspace } from "../role-readiness";

const role = { id: "role-1", code: "TEACHER", name: "Teacher" };
const binding = {
  id: "binding-1",
  tenantId: "tenant-1",
  roleId: "role-1",
  permission: "settings.dashboard.read",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

test("rejects staff roles whose workspaces are not implemented", () => {
  for (const code of ["LIBRARIAN", "TRANSPORT_MANAGER", "HOSTEL_WARDEN", "HR_MANAGER"]) {
    assert.throws(
      () =>
        assertRoleReadyForWorkspace({ ...role, code, name: code.replaceAll("_", " ") }, [binding]),
      /cannot be assigned yet because its workspace is not available/,
    );
  }
});

test("keeps configured and portal-managed role assignment rules explicit", () => {
  assert.throws(() => assertRoleReadyForWorkspace(role, []), /has no permissions configured/);
  assert.doesNotThrow(() =>
    assertRoleReadyForWorkspace(role, [{ ...binding, permission: "academics.attendance.read" }]),
  );
  assert.throws(
    () => assertRoleReadyForWorkspace({ ...role, code: "PARENT", name: "Parent" }, []),
    /provisioned from the linked student or parent account/,
  );
});
