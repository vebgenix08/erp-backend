import {
  getPermissionScopes,
  type AuthAccessScope,
  type AuthContext,
  type Permission,
} from "@school-erp/auth";
import { ForbiddenError } from "@school-erp/errors";
import { internalServiceInvoker, type InternalServiceInvoker } from "@school-erp/service-client";

export interface AdmissionsScopeClause {
  campusIds?: string[];
  academicTargetIds?: string[];
  sectionIds?: string[];
}

export interface AdmissionsClassReference {
  id: string;
  campusId: string;
  programId: string;
}

export interface AdmissionsClassScopeReader {
  listForPrograms(
    tenantId: string,
    campusIds: string[],
    programIds: string[],
  ): Promise<AdmissionsClassReference[]>;
}

export interface AdmissionsPlacementReference {
  academicClass: {
    id: string;
    campusId: string;
    programId: string;
    status: "ACTIVE" | "INACTIVE";
  } | null;
  section: {
    id: string;
    campusId: string;
    programId: string;
    classId: string;
    status: "ACTIVE" | "INACTIVE";
  } | null;
}

export interface AdmissionsPlacementReader {
  getPlacement(
    tenantId: string,
    classId: string,
    sectionId?: string,
  ): Promise<AdmissionsPlacementReference>;
}

export interface AdmissionResourceScope {
  campusId?: string | undefined;
  academicTargetId?: string | undefined;
  sectionId?: string | undefined;
}

type AdmissionResourceType = "ENQUIRY" | "APPLICATION";

interface ScopeReferenceResponse {
  classes: AdmissionsClassReference[];
}

type PlacementReferenceResponse = AdmissionsPlacementReference;

export class AcademicsAdmissionsClassScopeReader implements AdmissionsClassScopeReader {
  constructor(
    private readonly functionName: string,
    private readonly invoker: InternalServiceInvoker = internalServiceInvoker(),
  ) {}

  async listForPrograms(tenantId: string, campusIds: string[], programIds: string[]) {
    const response = await this.invoker.invoke<
      { tenantId: string; campusIds: string[]; programIds: string[] },
      ScopeReferenceResponse
    >(this.functionName, {
      operation: "GET_ADMISSIONS_CLASS_SCOPE_REFERENCES",
      payload: { tenantId, campusIds, programIds },
    });
    return response.classes;
  }
}

export class AcademicsAdmissionsPlacementReader implements AdmissionsPlacementReader {
  constructor(
    private readonly functionName: string,
    private readonly invoker: InternalServiceInvoker = internalServiceInvoker(),
  ) {}

  async getPlacement(tenantId: string, classId: string, sectionId?: string) {
    return this.invoker.invoke<
      { tenantId: string; classId: string; sectionId?: string },
      PlacementReferenceResponse
    >(this.functionName, {
      operation: "GET_ADMISSIONS_PLACEMENT_REFERENCE",
      payload: { tenantId, classId, ...(sectionId ? { sectionId } : {}) },
    });
  }
}

function runtimeEnv() {
  return (
    (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env ?? {}
  );
}

let defaultReader: AdmissionsClassScopeReader | undefined;
let defaultPlacementReader: AdmissionsPlacementReader | undefined;

function academicsClassScopeReader() {
  if (defaultReader) return defaultReader;
  const functionName = runtimeEnv().ACADEMICS_FUNCTION_NAME?.trim();
  if (!functionName) throw new ForbiddenError("academic scope validation is unavailable");
  return (defaultReader = new AcademicsAdmissionsClassScopeReader(functionName));
}

export function academicsAdmissionsPlacementReader() {
  if (defaultPlacementReader) return defaultPlacementReader;
  const functionName = runtimeEnv().ACADEMICS_FUNCTION_NAME?.trim();
  if (!functionName) throw new ForbiddenError("academic placement validation is unavailable");
  return (defaultPlacementReader = new AcademicsAdmissionsPlacementReader(functionName));
}

function ids(values: string[] | undefined) {
  return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
}

function assignmentClause(
  scope: AuthAccessScope,
  resourceType: AdmissionResourceType,
  classes: AdmissionsClassReference[],
): AdmissionsScopeClause | undefined {
  const campusIds = ids(scope.campusIds);
  switch (scope.scopeType) {
    case "TENANT":
      return undefined;
    case "CAMPUS":
      return campusIds.length ? { campusIds } : undefined;
    case "PROGRAM": {
      const programIds = new Set(ids(scope.programIds));
      if (!programIds.size || !campusIds.length) return undefined;
      const academicTargetIds = classes
        .filter((item) => campusIds.includes(item.campusId) && programIds.has(item.programId))
        .map((item) => item.id);
      return academicTargetIds.length ? { academicTargetIds } : undefined;
    }
    case "CLASS": {
      const academicTargetIds = ids(scope.classIds);
      if (!academicTargetIds.length) return undefined;
      return {
        ...(campusIds.length ? { campusIds } : {}),
        academicTargetIds,
      };
    }
    case "SECTION": {
      if (resourceType !== "APPLICATION") return undefined;
      const sectionIds = ids(scope.sectionIds);
      if (!sectionIds.length) return undefined;
      return {
        ...(campusIds.length ? { campusIds } : {}),
        sectionIds,
      };
    }
    case "ASSIGNED_ONLY":
      return undefined;
  }
}

function matchesClause(resource: AdmissionResourceScope, clause: AdmissionsScopeClause) {
  if (clause.campusIds && (!resource.campusId || !clause.campusIds.includes(resource.campusId)))
    return false;
  if (
    clause.academicTargetIds &&
    (!resource.academicTargetId || !clause.academicTargetIds.includes(resource.academicTargetId))
  )
    return false;
  if (clause.sectionIds && (!resource.sectionId || !clause.sectionIds.includes(resource.sectionId)))
    return false;
  return true;
}

export interface AdmissionsAccessScope {
  tenantWide: boolean;
  clauses: AdmissionsScopeClause[];
  allows(resource: AdmissionResourceScope): boolean;
}

export async function resolveAdmissionsAccessScope(
  authContext: AuthContext,
  permission: Permission,
  tenantId: string,
  resourceType: AdmissionResourceType,
  reader?: AdmissionsClassScopeReader,
): Promise<AdmissionsAccessScope> {
  const assignments = getPermissionScopes(authContext.user, permission);
  if (!assignments.length)
    throw new ForbiddenError(`permission ${permission} has no assigned campus or academic scope`);
  if (assignments.some((assignment) => assignment.scope.scopeType === "TENANT")) {
    return { tenantWide: true, clauses: [], allows: () => true };
  }

  const programCampusIds = ids(
    assignments
      .filter((assignment) => assignment.scope.scopeType === "PROGRAM")
      .flatMap((assignment) => assignment.scope.campusIds ?? []),
  );
  const programIds = ids(
    assignments
      .filter((assignment) => assignment.scope.scopeType === "PROGRAM")
      .flatMap((assignment) => assignment.scope.programIds ?? []),
  );
  const hasProgramScope = assignments.some(
    (assignment) =>
      assignment.scope.scopeType === "PROGRAM" && ids(assignment.scope.programIds).length,
  );
  const classReferences = hasProgramScope
    ? await (reader ?? academicsClassScopeReader()).listForPrograms(
        tenantId,
        programCampusIds,
        programIds,
      )
    : [];
  const clauses = assignments.flatMap((assignment) => {
    const clause = assignmentClause(assignment.scope, resourceType, classReferences);
    return clause ? [clause] : [];
  });
  return {
    tenantWide: false,
    clauses,
    allows: (resource) => clauses.some((clause) => matchesClause(resource, clause)),
  };
}

export function assertAdmissionResourceAccess(
  access: AdmissionsAccessScope,
  resource: AdmissionResourceScope,
): void {
  if (!access.allows(resource))
    throw new ForbiddenError("admission record is outside the user's campus or academic scope");
}
