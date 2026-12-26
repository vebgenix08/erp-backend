import type { RequestContext } from "@school-erp/api";
import {
  planningStore,
  type PlanningStore,
  type PlanningDocument,
} from "../planning-store/planning-store.repository";

export interface SectionTarget {
  campusId: string;
  academicYearId: string;
  classId: string;
  sectionId?: string;
  programId?: string;
}

export function currentResponsibility(row: PlanningDocument, target: SectionTarget, now: Date) {
  const from = new Date(String(row.effectiveFrom)).getTime();
  const until = row.effectiveUntil ? new Date(String(row.effectiveUntil)).getTime() : Infinity;
  return (
    row.status === "ACTIVE" &&
    row.campusId === target.campusId &&
    row.academicYearId === target.academicYearId &&
    (!row.programId || row.programId === target.programId) &&
    (!row.academicLevelId || row.academicLevelId === target.classId) &&
    (!row.sectionId || row.sectionId === target.sectionId) &&
    from <= now.getTime() &&
    now.getTime() <= until
  );
}

export async function ownsCurrentSection(
  tenantId: string,
  employeeId: string,
  target: SectionTarget,
  store: PlanningStore = planningStore(),
  now = new Date(),
) {
  if (!target.sectionId || !employeeId) return false;
  const rows = await store.list("academic_responsibilities", tenantId, {
    campusId: target.campusId,
    academicYearId: target.academicYearId,
    sectionId: target.sectionId,
    employeeId,
    responsibilityType: "CLASS_TEACHER",
    status: "ACTIVE",
  });
  return rows.some((row) => currentResponsibility(row, target, now));
}

export function scopedClassPermission(
  context: RequestContext,
  target: SectionTarget,
  permission: "academics.mentoring.assign" | "identity.student-access.manage-class",
) {
  const user = context.authContext?.user;
  return Boolean(
    target.sectionId &&
      user?.permissions.includes(permission) &&
      user.scopes?.some(({ roleCode, permissions, scope }) => {
        if (roleCode !== "CLASS_TEACHER" || !permissions?.includes(permission)) return false;
        switch (scope.scopeType) {
          case "SECTION":
            return scope.sectionIds?.includes(target.sectionId!);
          case "CLASS":
            return scope.classIds?.includes(target.classId);
          case "PROGRAM":
            return !!target.programId && scope.programIds?.includes(target.programId);
          case "CAMPUS":
            return scope.campusIds?.includes(target.campusId);
          case "ASSIGNED_ONLY":
          case "TENANT":
            return true;
          default:
            return false;
        }
      }),
  );
}
