import type { AuthRoleAssignment, AuthUser, Permission } from "./types";

export function getPermissionScopes(
  user: AuthUser | undefined,
  permission: Permission,
): AuthRoleAssignment[] {
  return (user?.scopes ?? []).filter((assignment) => assignment.permissions?.includes(permission));
}
