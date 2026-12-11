import type { RequestContext } from "@school-erp/api";
import { getPermissionScopes, type AuthAccessScope, type Permission } from "@school-erp/auth";
import { ForbiddenError } from "@school-erp/errors";

export interface FinanceScopeClause {
  campusIds?: string[];
  programIds?: string[];
  classIds?: string[];
  sectionIds?: string[];
}

export interface FinanceResourceScope {
  campusId?: string;
  programId?: string;
  classId?: string;
  sectionId?: string;
}

export interface FinanceAccessScope {
  tenantWide: boolean;
  clauses: FinanceScopeClause[];
  allows(resource: FinanceResourceScope): boolean;
}

const cleanIds = (values?: string[]) => [
  ...new Set((values ?? []).map((value) => value.trim()).filter(Boolean)),
];

function clauseFor(scope: AuthAccessScope): FinanceScopeClause | undefined {
  const campusIds = cleanIds(scope.campusIds);
  switch (scope.scopeType) {
    case "TENANT":
      return {};
    case "CAMPUS":
      return campusIds.length ? { campusIds } : undefined;
    case "PROGRAM": {
      const programIds = cleanIds(scope.programIds);
      return programIds.length
        ? { ...(campusIds.length ? { campusIds } : {}), programIds }
        : undefined;
    }
    case "CLASS": {
      const classIds = cleanIds(scope.classIds);
      return classIds.length ? { ...(campusIds.length ? { campusIds } : {}), classIds } : undefined;
    }
    case "SECTION": {
      const sectionIds = cleanIds(scope.sectionIds);
      return sectionIds.length
        ? { ...(campusIds.length ? { campusIds } : {}), sectionIds }
        : undefined;
    }
    case "ASSIGNED_ONLY":
      // Finance resources have no safe interpretation for generic assigned-only scope.
      return undefined;
  }
}

function matches(resource: FinanceResourceScope, clause: FinanceScopeClause) {
  if (clause.campusIds && (!resource.campusId || !clause.campusIds.includes(resource.campusId)))
    return false;
  if (clause.programIds && (!resource.programId || !clause.programIds.includes(resource.programId)))
    return false;
  if (clause.classIds && (!resource.classId || !clause.classIds.includes(resource.classId)))
    return false;
  if (clause.sectionIds && (!resource.sectionId || !clause.sectionIds.includes(resource.sectionId)))
    return false;
  return true;
}

export function resolveFinanceAccessScope(
  context: RequestContext,
  permission: Permission,
): FinanceAccessScope {
  // These contexts are constructed only by the trusted internal student/parent handler after
  // it has verified the signed-in account's linked student IDs.
  if (context.path === "internal:student-parent-portal")
    return { tenantWide: true, clauses: [], allows: () => true };

  const assignments = getPermissionScopes(context.authContext?.user, permission);
  if (!assignments.length)
    throw new ForbiddenError(`permission ${permission} has no assigned finance scope`);
  if (assignments.some((assignment) => assignment.scope.scopeType === "TENANT"))
    return { tenantWide: true, clauses: [], allows: () => true };

  const clauses = assignments.flatMap((assignment) => {
    const clause = clauseFor(assignment.scope);
    return clause && Object.keys(clause).length ? [clause] : [];
  });
  if (!clauses.length)
    throw new ForbiddenError(`permission ${permission} has no supported campus or academic scope`);
  return {
    tenantWide: false,
    clauses,
    allows: (resource) => clauses.some((clause) => matches(resource, clause)),
  };
}

export function assertFinanceResourceAccess(
  access: FinanceAccessScope,
  resource: FinanceResourceScope,
  message = "finance record is outside the user's assigned campus or academic scope",
) {
  if (!access.allows(resource)) throw new ForbiddenError(message);
}

export function assertFinanceTenantWide(access: FinanceAccessScope, operation: string) {
  if (!access.tenantWide)
    throw new ForbiddenError(`${operation} requires tenant-wide finance access`);
}

export function assertFinanceCampusScope(access: FinanceAccessScope, operation: string) {
  if (
    !access.tenantWide &&
    access.clauses.some(
      (clause) =>
        !clause.campusIds || Boolean(clause.programIds || clause.classIds || clause.sectionIds),
    )
  )
    throw new ForbiddenError(`${operation} requires campus-wide finance access`);
}
