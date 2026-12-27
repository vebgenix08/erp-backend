import type { RequestContext } from "@school-erp/api";
import { BadRequestError, ForbiddenError, ConflictError } from "@school-erp/errors";
import { getPermissionScopes, type Permission } from "@school-erp/auth";
import { planningStore } from "../planning-store/planning-store.repository";
import { getStudent, type StudentServiceDependencies } from "../students/students.service";
import { requireActorId, requireTenantId } from "../programs/programs.shared";
import { publishedCourses, decorateCourses } from "./published";
export async function academicRecord(
  id: string,
  ctx: RequestContext,
  deps?: StudentServiceDependencies,
) {
  const student = await getStudent(id, ctx, deps),
    e = student.enrollment;
  const tenant = requireTenantId(ctx),
    store = deps?.degreeStore ?? planningStore();
  if (!e.degree) throw new BadRequestError("Confirm the admission batch first.");
  const scopes = getPermissionScopes(ctx.authContext?.user, "academics.student.read" as Permission);
  if (
    !scopes.some(
      ({ scope: s }) =>
        s.scopeType === "TENANT" ||
        (s.scopeType === "CAMPUS" && s.campusIds?.includes(e.campusId)) ||
        (s.scopeType === "PROGRAM" &&
          s.programIds?.includes(e.programId) &&
          (!s.campusIds?.length || s.campusIds.includes(e.campusId))),
    )
  )
    throw new ForbiddenError("Programme access is required for a consolidated record.");
  const [rows, regs] = await Promise.all([
    publishedCourses(store, tenant, student.id, e.programId, e.campusId),
    store.list("degree_backlogs", tenant, {
      studentId: student.id,
      programId: e.programId,
      campusId: e.campusId,
    }),
  ]);
  return decorateCourses(rows, regs);
}
export async function recordBacklog(
  input: unknown,
  ctx: RequestContext,
  deps?: StudentServiceDependencies,
) {
  const v = input as Record<string, unknown>,
    tenantId = requireTenantId(ctx),
    actor = requireActorId(ctx);
  const id = String(v?.studentId ?? "");
  const student = await getStudent(id, ctx, deps),
    e = student.enrollment;
  const scopes = getPermissionScopes(
    ctx.authContext?.user,
    "academics.examination.manage" as Permission,
  );
  if (
    !scopes.some(
      ({ scope: s }) =>
        s.scopeType === "TENANT" ||
        (s.scopeType === "CAMPUS" && s.campusIds?.includes(e.campusId)) ||
        (s.scopeType === "PROGRAM" &&
          s.programIds?.includes(e.programId) &&
          (!s.campusIds?.length || s.campusIds.includes(e.campusId))),
    )
  )
    throw new ForbiddenError("Examination management is required.");
  const course = (await academicRecord(student.id, ctx, deps)).find(
    (c) => c.resultId === v.resultId && c.offeringId === v.offeringId,
  );
  if (!course?.eligible || !e.degree || student.status !== "ACTIVE")
    throw new BadRequestError(
      "Choose an outstanding failed course from the latest published attempt.",
    );
  if (
    course.version !== v.version ||
    typeof v.register !== "boolean" ||
    v.register === course.registered
  )
    throw new ConflictError("Refresh the academic record and try again.");
  const store = deps?.degreeStore ?? planningStore();
  const key = JSON.stringify([tenantId, student.id, course.resultId, course.offeringId]);
  const prior = await store.get("degree_backlogs", tenantId, key);
  if ((prior?.version ?? 0) !== course.version)
    throw new ConflictError("Registration has changed.");
  const status = v.register ? "REGISTERED" : "WITHDRAWN";
  const row = {
    _id: key,
    id: key,
    tenantId,
    studentId: student.id,
    campusId: e.campusId,
    programId: e.programId,
    academicYearId: e.academicYearId,
    batchId: e.degree.batchId,
    resultId: course.resultId,
    offeringId: course.offeringId,
    status,
    version: course.version + 1,
    history: [
      ...(Array.isArray(prior?.history) ? prior.history : []),
      { status, by: actor, at: new Date().toISOString() },
    ],
  };
  if (prior) await store.replace("degree_backlogs", tenantId, key, course.version, row);
  else await store.insert("degree_backlogs", tenantId, row);
  return true;
}
