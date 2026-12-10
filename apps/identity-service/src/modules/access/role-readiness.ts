import { ConflictError } from "@school-erp/errors";
import type { RolePermissionBinding } from "./access.model";
import type { RoleRecord } from "../roles/roles.model";

const PORTAL_ROLE_CODES = new Set(["STUDENT", "PARENT"]);

/**
 * Portal roles are provisioned through linked student/parent accounts. Tenant Admin
 * is initialized with the full permission catalog by the tenant-admin bootstrap flow.
 */
export function roleRequiresConfiguredPermissions(role: Pick<RoleRecord, "code">) {
  return role.code !== "TENANT_ADMIN" && !PORTAL_ROLE_CODES.has(role.code);
}

export function assertRoleReadyForWorkspace(
  role: Pick<RoleRecord, "id" | "code" | "name">,
  bindings: readonly RolePermissionBinding[],
) {
  if (PORTAL_ROLE_CODES.has(role.code)) {
    throw new ConflictError(
      `${role.name} access is provisioned from the linked student or parent account`,
    );
  }
  if (
    roleRequiresConfiguredPermissions(role) &&
    !bindings.some((binding) => binding.roleId === role.id)
  ) {
    throw new ConflictError(
      `${role.name} has no permissions configured. Configure its access in the Permission Matrix before assigning or inviting this role.`,
    );
  }
}
