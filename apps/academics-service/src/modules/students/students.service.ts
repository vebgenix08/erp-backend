import {
  planningReferenceReader,
  type PlanningReferenceReader,
} from "../planning-store/planning-reference.repository";
import { planningStore, type PlanningStore } from "../planning-store/planning-store.repository";
import { publishedCourses, decorateCourses } from "../degree/published";
import { resolveDegreePlacement } from "../degree/degree.service";
import type { RequestContext } from "@school-erp/api";
import { getPermissionScopes, type AuthAccessScope, type Permission } from "@school-erp/auth";
import {
  createRuntimeEventPublisher,
  type EventPublisher,
  type StudentProfileUpdatedEvent,
  type StudentEnrollmentChangedEvent,
} from "@school-erp/events";
import { BadRequestError, ForbiddenError, NotFoundError } from "@school-erp/errors";
import type { NumberingContext } from "@school-erp/numbering";
import {
  cancelConfiguredNumber,
  issueConfiguredNumber,
  issueConfiguredNumbers,
} from "@school-erp/service-client";
import { classRepository, type ClassRepository } from "../classes/classes.repository";
import type { ClassRecord } from "../classes/classes.model";
import { sectionRepository, type SectionRepository } from "../sections/sections.repository";
import { toStudentView } from "./students.mapper";
import { campusTransferPermissions } from "../campus-transfers/campus-transfers.permissions";
import { studyLevel, isNextClass } from "./study-level";
import { campusTransferRepository } from "../campus-transfers/campus-transfers.repository";
import { studentPermissions } from "./students.permissions";
import { studentRepository, type StudentRepository } from "./students.repository";
import {
  validateChangeStudentEnrollment,
  validateClassRegistrationNumbering,
  validateCreateStudentFromAdmission,
  validateSectionRollNumbering,
  validateSetClassRepresentative,
  validateStudentFilter,
  validateUpdateStudent,
} from "./students.validator";

export interface StudentServiceDependencies {
  references?: Pick<PlanningReferenceReader, "listAcademicYears" | "getProgramUnit"> &
    Partial<Pick<PlanningReferenceReader, "listCampuses">>;
  degreeStore?: PlanningStore;
  repository?: StudentRepository | Promise<StudentRepository>;
  classes?: ClassRepository | Promise<ClassRepository>;
  sections?: SectionRepository | Promise<SectionRepository>;
  publisher?: EventPublisher;
  numberIssuer?: (context: NumberingContext) => Promise<string>;
  numberCanceller?: (
    context: Pick<NumberingContext, "tenantId" | "stream" | "idempotencyKey">,
    reason: string,
  ) => Promise<string>;
  numberBatchIssuer?: (contexts: NumberingContext[]) => Promise<string[]>;
}
const repo = async (deps?: StudentServiceDependencies) =>
  await (deps?.repository ?? studentRepository());
const classes = async (deps?: StudentServiceDependencies) =>
  await (deps?.classes ?? classRepository);
const sections = async (deps?: StudentServiceDependencies) =>
  await (deps?.sections ?? sectionRepository);
async function assertSectionMatchesClass(
  tenantId: string,
  sectionId: string,
  campusId: string,
  academicClass: ClassRecord,
  deps?: StudentServiceDependencies,
) {
  const section = await (await sections(deps)).getById(tenantId, sectionId);
  if (
    !section ||
    section.status !== "ACTIVE" ||
    section.campusId !== campusId ||
    section.classId !== academicClass.id ||
    section.programId !== academicClass.programId
  )
    throw new BadRequestError("section does not belong to the selected class and campus");
}
const tenantId = (context: RequestContext) => {
  const value = context.tenantContext?.tenantId?.trim();
  if (!value) throw new BadRequestError("tenantId is required");
  return value;
};
const actorId = (context: RequestContext) => {
  const value = context.authContext?.user?.id?.trim();
  if (!value) throw new ForbiddenError("authenticated user is required");
  return value;
};

type StudentWithEnrollment = NonNullable<Awaited<ReturnType<StudentRepository["getById"]>>>;

function studentRecordWithinScope(
  scope: AuthAccessScope,
  enrollment: StudentWithEnrollment["enrollment"],
): boolean {
  if (scope.scopeType === "TENANT") return true;
  if (scope.campusIds?.length && !scope.campusIds.includes(enrollment.campusId)) return false;
  if (scope.scopeType === "CAMPUS") return scope.campusIds?.includes(enrollment.campusId) === true;
  if (scope.scopeType === "PROGRAM")
    return scope.programIds?.includes(enrollment.programId) === true;
  if (scope.scopeType === "CLASS") return scope.classIds?.includes(enrollment.classId) === true;
  if (scope.scopeType === "SECTION")
    return Boolean(enrollment.sectionId && scope.sectionIds?.includes(enrollment.sectionId));
  return Boolean(
    scope.classIds?.includes(enrollment.classId) ||
      (enrollment.sectionId && scope.sectionIds?.includes(enrollment.sectionId)),
  );
}

async function studentFilterWithinScope(
  scope: AuthAccessScope,
  filter: import("./students.model").StudentListFilter,
  currentTenantId: string,
  deps?: StudentServiceDependencies,
): Promise<boolean> {
  if (scope.scopeType === "TENANT") return true;
  if (!filter.campusId) return false;
  if (scope.campusIds?.length && !scope.campusIds.includes(filter.campusId)) return false;
  if (scope.scopeType === "CAMPUS") return scope.campusIds?.includes(filter.campusId) === true;
  if (scope.scopeType === "PROGRAM") {
    if (!filter.classId || !scope.programIds?.length) return false;
    const academicClass = await (await classes(deps)).getById(currentTenantId, filter.classId);
    return Boolean(
      academicClass &&
        academicClass.campusId === filter.campusId &&
        scope.programIds.includes(academicClass.programId),
    );
  }
  if (scope.scopeType === "CLASS")
    return Boolean(filter.classId && scope.classIds?.includes(filter.classId));
  if (scope.scopeType === "SECTION")
    return Boolean(filter.sectionId && scope.sectionIds?.includes(filter.sectionId));
  return Boolean(
    (filter.classId && scope.classIds?.includes(filter.classId)) ||
      (filter.sectionId && scope.sectionIds?.includes(filter.sectionId)),
  );
}

async function assertStudentFilterScope(
  context: RequestContext,
  permissionCode: Permission,
  filter: import("./students.model").StudentListFilter,
  deps?: StudentServiceDependencies,
) {
  const scopes = getPermissionScopes(context.authContext?.user, permissionCode);
  if (!scopes.length)
    throw new ForbiddenError(`permission ${permissionCode} is not granted by an assigned role`);
  const currentTenantId = tenantId(context);
  const allowed = await Promise.all(
    scopes.map((assignment) =>
      studentFilterWithinScope(assignment.scope, filter, currentTenantId, deps),
    ),
  );
  if (!allowed.some(Boolean))
    throw new ForbiddenError("student records are outside the user's campus or class scope");
}

function assertStudentRecordScope(
  context: RequestContext,
  permissionCode: Permission,
  student: StudentWithEnrollment,
) {
  const scopes = getPermissionScopes(context.authContext?.user, permissionCode);
  if (!scopes.length)
    throw new ForbiddenError(`permission ${permissionCode} is not granted by an assigned role`);
  if (!scopes.some((assignment) => studentRecordWithinScope(assignment.scope, student.enrollment)))
    throw new ForbiddenError("student record is outside the user's campus or class scope");
}

async function publishStudentProfileUpdates(
  tenantId: string,
  requestId: string,
  students: StudentWithEnrollment[],
  deps?: StudentServiceDependencies,
) {
  const publisher = deps?.publisher ?? createRuntimeEventPublisher("erp.academics");
  for (let offset = 0; offset < students.length; offset += 10) {
    await Promise.all(
      students
        .slice(offset, offset + 10)
        .map((student) =>
          publisher.publish(studentProfileUpdatedEvent(tenantId, requestId, student)),
        ),
    );
  }
}

function studentProfileUpdatedEvent(
  tenantId: string,
  requestId: string,
  student: Awaited<ReturnType<StudentRepository["getById"]>>,
): StudentProfileUpdatedEvent {
  if (!student) throw new NotFoundError("student was not found after update");
  return {
    id: `student-profile-updated-${student.student.id}-${requestId}`,
    type: "academics.student.profile-updated.v1",
    source: "erp.academics",
    tenantId,
    occurredAt: student.student.updatedAt.toISOString(),
    correlationId: requestId,
    data: {
      studentId: student.student.id,
      studentName: student.student.name,
      admissionNumber: student.student.admissionNumber,
      registrationNumber: student.student.registrationNumber,
      dateOfBirth: student.student.dateOfBirth?.toISOString() ?? null,
      gender: student.student.gender ?? null,
      phone: student.student.phone,
      email: student.student.email ?? null,
      address: student.student.address ?? null,
      guardian: {
        name: student.student.guardian.name ?? null,
        phone: student.student.guardian.phone ?? null,
        relation: student.student.guardian.relation ?? null,
      },
      updatedAt: student.student.updatedAt.toISOString(),
    },
  };
}

function numberBatchIssuer(deps?: StudentServiceDependencies) {
  if (deps?.numberBatchIssuer) return deps.numberBatchIssuer;
  if (deps?.numberIssuer) {
    return async (contexts: NumberingContext[]) => {
      const numbers: string[] = [];
      for (const context of contexts) numbers.push(await deps.numberIssuer!(context));
      return numbers;
    };
  }
  return deps?.repository ? undefined : issueConfiguredNumbers;
}
const permission = (context: RequestContext, required: Permission) => {
  if (!(context.authContext?.user?.permissions ?? []).includes(required))
    throw new ForbiddenError(`permission ${required} is required`);
};

export async function createStudentFromAdmission(
  input: unknown,
  eventTenantId: string,
  deps?: StudentServiceDependencies,
) {
  const payload = validateCreateStudentFromAdmission(input),
    tid = eventTenantId.trim();
  if (!tid) throw new BadRequestError("tenantId is required");
  const repository = await repo(deps);
  const existing = await repository.getByAdmissionApplicationId(
    tid,
    payload.admissionApplicationId,
  );
  if (existing) return toStudentView(existing);
  const academicClass = await (await classes(deps)).getById(tid, payload.classId);
  if (!academicClass || academicClass.status !== "ACTIVE")
    throw new NotFoundError("active academic class was not found");
  if (academicClass.campusId !== payload.campusId)
    throw new BadRequestError("academic class does not belong to the admission campus");
  if (payload.sectionId)
    await assertSectionMatchesClass(tid, payload.sectionId, payload.campusId, academicClass, deps);
  const degree = await resolveDegreePlacement(
    deps?.degreeStore ?? planningStore(),
    tid,
    academicClass.programId,
    payload,
  );
  const studentId = `student_${crypto.randomUUID()}`;
  const enrollmentId = `enrollment_${crypto.randomUUID()}`;
  const issue = deps?.numberIssuer ?? (!deps?.repository ? issueConfiguredNumber : undefined);
  const cancel = deps?.numberCanceller ?? (!deps?.repository ? cancelConfiguredNumber : undefined);
  const registrationContext: NumberingContext = {
    tenantId: tid,
    stream: "STUDENT_REGISTRATION",
    idempotencyKey: `registration:${payload.admissionApplicationId}`,
    campusId: payload.campusId,
    academicYearId: payload.academicYearId,
    programId: academicClass.programId,
    classId: payload.classId,
    classCode: academicClass.code,
  };
  const rollNumber =
    payload.sectionId && issue
      ? await issue({
          tenantId: tid,
          stream: "ROLL_NUMBER",
          idempotencyKey: `section-assignment:${enrollmentId}`,
          campusId: payload.campusId,
          academicYearId: payload.academicYearId,
          programId: academicClass.programId,
          classId: payload.classId,
          classCode: academicClass.code,
          sectionId: payload.sectionId,
        })
      : undefined;
  // Imported registrations can leave an existing counter behind. Keep retries
  // bounded while allowing the allocator to advance past previously issued numbers.
  for (let attempt = 0; attempt < (issue ? 64 : 1); attempt += 1) {
    const numberingContext = {
      ...registrationContext,
      ...(attempt
        ? { idempotencyKey: `${registrationContext.idempotencyKey}:unique-retry:${attempt}` }
        : {}),
    };
    const registrationNumber = issue ? await issue(numberingContext) : undefined;
    if (
      registrationNumber &&
      (await repository.registrationNumberExists(tid, registrationNumber))
    ) {
      if (cancel)
        await cancel(
          numberingContext,
          `Registration number ${registrationNumber} already belongs to another student`,
        );
      continue;
    }
    try {
      return toStudentView(
        await repository.createFromAdmission(
          tid,
          {
            ...payload,
            ...(degree ? { degree } : {}),
            studentId,
            enrollmentId,
            ...(registrationNumber ? { registrationNumber } : {}),
            ...(rollNumber ? { rollNumber } : {}),
          },
          academicClass.programId,
        ),
      );
    } catch (error) {
      if (!registrationNumber || !issue || !isDuplicateRegistrationNumberError(error)) throw error;
      if (cancel)
        await cancel(
          numberingContext,
          `Registration number ${registrationNumber} collided during student creation`,
        );
    }
  }
  throw new BadRequestError("could not allocate a unique student registration number");
}

function isDuplicateRegistrationNumberError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const value = error as {
    code?: unknown;
    message?: unknown;
    keyPattern?: Record<string, unknown>;
  };
  return (
    value.code === 11000 &&
    (Boolean(value.keyPattern?.registrationNumber) ||
      String(value.message ?? "").includes("academics_students"))
  );
}
export async function listStudents(
  context: RequestContext,
  filter?: unknown,
  deps?: StudentServiceDependencies,
) {
  permission(context, studentPermissions.read as Permission);
  const normalizedFilter = validateStudentFilter(filter);
  await assertStudentFilterScope(
    context,
    studentPermissions.read as Permission,
    normalizedFilter,
    deps,
  );
  return (await (await repo(deps)).list(tenantId(context), normalizedFilter)).map(toStudentView);
}
export async function listStudentPage(
  context: RequestContext,
  filter?: unknown,
  deps?: StudentServiceDependencies,
) {
  permission(context, studentPermissions.read as Permission);
  const normalizedFilter = validateStudentFilter(filter);
  await assertStudentFilterScope(
    context,
    studentPermissions.read as Permission,
    normalizedFilter,
    deps,
  );
  const result = await (await repo(deps)).listPage(tenantId(context), normalizedFilter);
  return { ...result, items: result.items.map(toStudentView) };
}
export async function listStudentLookupPage(
  context: RequestContext,
  filter?: unknown,
  deps?: StudentServiceDependencies,
) {
  permission(context, studentPermissions.directoryRead as Permission);
  const normalizedFilter = validateStudentFilter(filter);
  if (!normalizedFilter.campusId)
    throw new ForbiddenError("student lookup requires a campus filter");
  await assertStudentFilterScope(
    context,
    studentPermissions.directoryRead as Permission,
    normalizedFilter,
    deps,
  );
  const [page, classRows, sectionRows] = await Promise.all([
    (await repo(deps)).listPage(tenantId(context), {
      ...normalizedFilter,
      sortBy: "name",
      sortDirection: "ASC",
      searchNameOnly: true,
    }),
    (await classes(deps)).list(tenantId(context), { campusId: normalizedFilter.campusId }),
    (await sections(deps)).list(tenantId(context), { campusId: normalizedFilter.campusId }),
  ]);
  const classNames = new Map(classRows.map((item) => [item.id, item.name]));
  const sectionNames = new Map(sectionRows.map((item) => [item.id, item.name]));
  return {
    items: page.items.map(({ student, enrollment }) => ({
      id: student.id,
      name: student.name,
      className: classNames.get(enrollment.classId) ?? "Class unavailable",
      ...(enrollment.sectionId && sectionNames.has(enrollment.sectionId)
        ? { sectionName: sectionNames.get(enrollment.sectionId)! }
        : {}),
      status: student.status,
    })),
    overall: page.overall,
    page: page.page,
    pageSize: page.pageSize,
    total: page.total,
    totalPages: page.totalPages,
  };
}
export async function getStudent(
  id: string,
  context: RequestContext,
  deps?: StudentServiceDependencies,
) {
  permission(context, studentPermissions.read as Permission);
  const value = await (await repo(deps)).getById(tenantId(context), id.trim());
  if (!value) throw new NotFoundError("student was not found");
  assertStudentRecordScope(context, studentPermissions.read as Permission, value);
  return toStudentView(value);
}
export async function degreeHistory(
  id: string,
  context: RequestContext,
  deps?: StudentServiceDependencies,
) {
  return enrollmentHistory(id, context, deps, true);
}
export async function enrollmentHistory(
  id: string,
  context: RequestContext,
  deps?: StudentServiceDependencies,
  degreeOnly = false,
) {
  const student = await getStudent(id, context, deps);
  const repository = await repo(deps);
  const history =
    (await (degreeOnly
      ? repository.degreeHistory?.(tenantId(context), student.id)
      : repository.enrollmentHistory?.(tenantId(context), student.id))) ?? [];
  const scopes = getPermissionScopes(
    context.authContext?.user,
    studentPermissions.read as Permission,
  );
  return history
    .filter((e) => scopes.some((s) => studentRecordWithinScope(s.scope, e)))
    .map((e) => ({
      ...e,
      promotionOutcome: e.promotion?.outcome,
      enrolledAt: e.enrolledAt.toISOString(),
      isClassRepresentative: Boolean(e.isClassRepresentative),
    }));
}
export async function getStudentByAdmissionApplicationId(
  applicationId: string,
  context: RequestContext,
  deps?: StudentServiceDependencies,
) {
  permission(context, studentPermissions.read as Permission);
  const value = await (
    await repo(deps)
  ).getByAdmissionApplicationId(tenantId(context), applicationId.trim());
  if (!value) throw new NotFoundError("student was not created for this admission");
  assertStudentRecordScope(context, studentPermissions.read as Permission, value);
  return toStudentView(value);
}
export async function updateStudent(
  id: string,
  input: unknown,
  context: RequestContext,
  deps?: StudentServiceDependencies,
) {
  permission(context, studentPermissions.update as Permission);
  const payload = validateUpdateStudent(input);
  const tid = tenantId(context);
  const repository = await repo(deps);
  const current = await repository.getById(tid, id.trim());
  if (!current) throw new NotFoundError("student was not found");
  assertStudentRecordScope(context, studentPermissions.update as Permission, current);
  const updated = await repository.updateProfile(tid, id.trim(), {
    name: payload.name,
    dateOfBirth: payload.dateOfBirth ? new Date(payload.dateOfBirth) : null,
    gender: payload.gender,
    phone: payload.phone,
    email: payload.email,
    address: payload.address,
    guardian: {
      ...(payload.guardianName ? { name: payload.guardianName } : {}),
      phone: payload.guardianPhone,
      relation: payload.guardianRelation,
    },
  });
  await publishStudentProfileUpdates(tid, context.requestId, [updated], deps);
  return toStudentView(updated);
}
export async function setClassRepresentative(
  input: unknown,
  context: RequestContext,
  deps?: StudentServiceDependencies,
) {
  permission(context, studentPermissions.enroll as Permission);
  const tid = tenantId(context);
  const payload = validateSetClassRepresentative(input);
  const section = await (await sections(deps)).getById(tid, payload.sectionId);
  if (
    !section ||
    section.status !== "ACTIVE" ||
    section.campusId !== payload.campusId ||
    section.classId !== payload.classId
  )
    throw new BadRequestError("section does not belong to the selected class and campus");
  const repository = await repo(deps);
  await repository.setClassRepresentative(tid, payload);
  const updated = await repository.getById(tid, payload.studentId);
  if (!updated)
    throw new NotFoundError(
      "student enrollment was not available after assigning class representative",
    );
  return toStudentView(updated);
}
export async function changeStudentEnrollment(
  id: string,
  input: unknown,
  context: RequestContext,
  deps?: StudentServiceDependencies,
) {
  permission(context, studentPermissions.enroll as Permission);
  const tid = tenantId(context),
    payload = validateChangeStudentEnrollment(input);
  const academicClass = await (await classes(deps)).getById(tid, payload.classId);
  if (!academicClass || academicClass.status !== "ACTIVE")
    throw new NotFoundError("active academic class was not found");
  if (academicClass.campusId !== payload.campusId)
    throw new BadRequestError("academic class does not belong to the selected campus");
  if (payload.sectionId)
    await assertSectionMatchesClass(tid, payload.sectionId, payload.campusId, academicClass, deps);
  const current = await (await repo(deps)).getById(tid, id.trim());
  if (!current) throw new NotFoundError("Student was not found.");
  const prior = current.enrollment;
  const action = payload.degreeAction;
  assertStudentRecordScope(context, studentPermissions.enroll as Permission, current);
  if (payload.withdraw) {
    permission(context, studentPermissions.update as Permission);
    assertStudentRecordScope(context, studentPermissions.update as Permission, current);
    if (
      prior.id !== payload.expectedEnrollmentId ||
      prior.campusId !== payload.campusId ||
      prior.academicYearId !== payload.academicYearId ||
      prior.classId !== payload.classId ||
      prior.sectionId !== payload.sectionId
    )
      throw new BadRequestError("Placement changed. Refresh before withdrawing the student.");
    if (prior.status === "WITHDRAWN") return toStudentView(current);
    if (prior.status !== "ACTIVE" || current.student.status !== "ACTIVE")
      throw new BadRequestError("Only an active student can be withdrawn.");
    if (
      !deps?.repository &&
      (await (await campusTransferRepository()).getActiveByStudent(tid, current.student.id))
    )
      throw new BadRequestError("Finish or cancel the campus transfer first.");
    const repository = await repo(deps);
    if (!repository.endPlacement) throw new BadRequestError("Withdrawal is unavailable.");
    return toStudentView(
      await repository.endPlacement({
        tenantId: tid,
        studentId: current.student.id,
        enrollmentId: prior.id,
        changedBy: actorId(context),
        reason: payload.reason,
        action: "WITHDRAW",
      }),
    );
  }
  const campusChange = prior.campusId !== payload.campusId;
  if (campusChange) {
    if (
      payload.promotionOutcome !== "PROMOTE" ||
      prior.academicYearId === payload.academicYearId ||
      prior.degree
    )
      throw new BadRequestError("Use Campus transfers to move a student to another campus.");
    permission(context, campusTransferPermissions.create as Permission);
    assertStudentRecordScope(context, campusTransferPermissions.create as Permission, current);
  }
  if (payload.promotionOutcome && (prior.degree || action))
    throw new BadRequestError("Use Degree batches for semester progression.");
  if (
    action &&
    (!prior.degree ||
      prior.degree.batchId !== payload.batchId ||
      prior.id !== payload.expectedEnrollmentId)
  )
    throw new BadRequestError("Placement changed. Refresh the student list.");
  if (prior.degree && prior.status !== (action === "RESUME" ? "ON_BREAK" : "ACTIVE"))
    throw new BadRequestError("This placement cannot be changed.");
  if (action === "BREAK" || action === "COMPLETE") {
    assertStudentRecordScope(context, studentPermissions.enroll as Permission, current);
    if (
      prior.classId !== payload.classId ||
      prior.academicYearId !== payload.academicYearId ||
      prior.campusId !== payload.campusId ||
      prior.degree?.semesterNumber !== payload.semesterNumber ||
      current.student.status !== "ACTIVE"
    )
      throw new BadRequestError("Choose the student's current semester.");
    if (action === "COMPLETE") {
      const batch = await (deps?.degreeStore ?? planningStore()).get(
        "degree_batches",
        tid,
        prior.degree!.batchId,
      );
      if (
        !batch ||
        batch.programId !== prior.programId ||
        prior.degree!.semesterNumber !== Number(batch.durationYears) * 2
      )
        throw new BadRequestError("Complete the final semester first.");
      const published = decorateCourses(
        await publishedCourses(
          deps?.degreeStore ?? planningStore(),
          tid,
          current.student.id,
          prior.programId,
          prior.campusId,
        ),
        [],
      );
      if (
        !published.some(
          (p) =>
            p.classId === prior.classId &&
            p.academicYearId === prior.academicYearId &&
            p.status === "PASS",
        ) ||
        published.some((p) => p.eligible || (p.current && p.status === "WITHHELD"))
      )
        throw new BadRequestError(
          "Publish final results and resolve outstanding or withheld courses before graduation.",
        );
    }
    const repository = await repo(deps);
    if (!repository.endPlacement) throw new BadRequestError("Progression is unavailable.");
    return toStudentView(
      await repository.endPlacement({
        tenantId: tid,
        studentId: current.student.id,
        enrollmentId: prior.id,
        changedBy: actorId(context),
        reason: payload.reason,
        action,
      }),
    );
  }
  const degree = await resolveDegreePlacement(
    deps?.degreeStore ?? planningStore(),
    tid,
    academicClass.programId,
    payload,
    prior.degree,
  );
  {
    const destination = { ...prior, ...payload, programId: academicClass.programId };
    if (!payload.sectionId) delete destination.sectionId;
    if (campusChange)
      assertStudentRecordScope(context, campusTransferPermissions.create as Permission, {
        ...current,
        enrollment: destination,
      });
    assertStudentRecordScope(context, studentPermissions.enroll as Permission, {
      ...current,
      enrollment: destination,
    });
  }
  if (degree) {
    if (payload.promotionOutcome)
      throw new BadRequestError("Use Degree batches for semester progression.");
    if (
      prior.programId !== academicClass.programId ||
      prior.campusId !== payload.campusId ||
      current.student.status !== (action === "RESUME" ? "INACTIVE" : "ACTIVE")
    )
      throw new BadRequestError("Select an active student in this programme.");
    if (payload.expectedEnrollmentId && payload.expectedEnrollmentId !== prior.id)
      throw new BadRequestError("Placement changed. Refresh the student list.");
    if (
      prior.degree &&
      prior.degree.semesterId !== degree.semesterId &&
      !payload.expectedEnrollmentId
    )
      throw new BadRequestError("Use Degree batches to advance this student.");
    if (prior.degree?.semesterId === degree.semesterId && prior.sectionId === payload.sectionId)
      return toStudentView(current);
  } else {
    if (current.student.status !== "ACTIVE" || prior.status !== "ACTIVE")
      throw new BadRequestError("Select an active student with a current placement.");
    const same =
      prior.academicYearId === payload.academicYearId &&
      prior.classId === payload.classId &&
      prior.sectionId === payload.sectionId;
    if (payload.expectedEnrollmentId && payload.expectedEnrollmentId !== prior.id) {
      if (
        same &&
        prior.promotion &&
        prior.promotion.fromEnrollmentId === payload.expectedEnrollmentId &&
        prior.promotion.outcome === payload.promotionOutcome
      )
        // Retry the same deterministic event if the first response was lost after commit.
        return publishPlacement(
          tid,
          current,
          prior.promotion.fromEnrollmentId,
          prior.promotion.reason,
          context,
          deps,
        );
      throw new BadRequestError("Placement changed. Refresh the student list.");
    }
    if (prior.academicYearId !== payload.academicYearId) {
      const outcome = payload.promotionOutcome;
      if (!outcome || !payload.expectedEnrollmentId)
        throw new BadRequestError("Use Academic promotion to change the academic year.");
      const repeats = prior.classId === academicClass.id;
      if (repeats !== (outcome === "REPEAT"))
        throw new BadRequestError("Choose Repeat only when keeping the same class.");
      if (outcome === "PROMOTE") {
        const original = await (await classes(deps)).getById(tid, prior.classId);
        if (!original || !isNextClass(original.name, academicClass.name))
          throw new BadRequestError(
            "Select the next level or use Custom placement with an approved reason.",
          );
      }
      const refs = deps?.references ?? planningReferenceReader();
      const store = deps?.degreeStore ?? planningStore();
      const years = await refs.listAcademicYears(tid);
      const source = years.find((row) => row.id === prior.academicYearId);
      const following = years
        .filter((row) => Date.parse(String(row.startDate)) > Date.parse(String(source?.endDate)))
        .sort(
          (left, right) => Date.parse(String(left.startDate)) - Date.parse(String(right.startDate)),
        )[0];
      if (
        !source ||
        following?.id !== payload.academicYearId ||
        !["ACTIVE", "DRAFT"].includes(String(following.status)) ||
        new Date(String(following.startDate)).getUTCFullYear() !==
          new Date(String(source.startDate)).getUTCFullYear() + 1
      )
        throw new BadRequestError(
          "Select the next academic year and check that it is open for placements.",
        );
      if (
        campusChange &&
        !(await refs.listCampuses?.(tid))?.some(
          (row) => row.id === payload.campusId && row.status === "ACTIVE",
        )
      )
        throw new BadRequestError("Choose an active destination campus.");
      for (const programId of new Set([prior.programId, academicClass.programId])) {
        const isSource = programId === prior.programId;
        const expectedCampus = isSource ? prior.campusId : payload.campusId;
        if (campusChange && prior.programId === academicClass.programId)
          throw new BadRequestError("Choose a programme at the destination campus.");
        const program = await store.get("academics_programs", tid, programId);
        const unit = program && (await refs.getProgramUnit?.(tid, String(program.academicUnitId)));
        if (
          !program ||
          program.status !== "ACTIVE" ||
          program.campusId !== expectedCampus ||
          !unit ||
          unit.status !== "ACTIVE" ||
          unit.campusId !== expectedCampus ||
          !["SCHOOL", "PU"].includes(unit.type)
        )
          throw new BadRequestError(
            "Choose an active school or PU programme in the selected campus.",
          );
        if (
          campusChange &&
          (unit.type !== (isSource ? "SCHOOL" : "PU") || studyLevel(academicClass.name) !== 11)
        )
          throw new BadRequestError(
            "Only Class 10 to First PUC is supported across campuses during promotion.",
          );
      }
    } else if (payload.promotionOutcome) {
      throw new BadRequestError("Select the next academic year for promotion.");
    } else if (same) return toStudentView(current);
  }
  if (
    !degree &&
    !deps?.repository &&
    (await (await campusTransferRepository()).getActiveByStudent(tid, current.student.id))
  )
    throw new BadRequestError(
      "Finish or cancel the current campus transfer before changing placement.",
    );
  const enrollmentId = "enrollment_" + crypto.randomUUID();
  const issue = deps?.numberIssuer ?? (!deps?.repository ? issueConfiguredNumber : undefined);
  const generatedRollNumber =
    degree &&
    prior.classId === payload.classId &&
    prior.sectionId === payload.sectionId &&
    prior.academicYearId === payload.academicYearId
      ? prior.rollNumber
      : payload.sectionId && issue
        ? await issue({
            tenantId: tid,
            stream: "ROLL_NUMBER",
            idempotencyKey: `section-assignment:${enrollmentId}`,
            campusId: payload.campusId,
            academicYearId: payload.academicYearId,
            programId: academicClass.programId,
            classId: payload.classId,
            classCode: academicClass.code,
            sectionId: payload.sectionId,
          })
        : undefined;
  const changed = await (
    await repo(deps)
  ).changeEnrollment(tid, id.trim(), {
    ...payload,
    expectedEnrollmentId: prior.id,
    ...(payload.promotionOutcome
      ? {
          promotion: {
            fromEnrollmentId: prior.id,
            outcome: payload.promotionOutcome,
            reason: payload.reason,
          },
        }
      : {}),
    ...(degree ? { degree, resume: action === "RESUME" } : {}),
    enrollmentId,
    ...(generatedRollNumber ? { rollNumber: generatedRollNumber } : {}),
    programId: academicClass.programId,
    changedBy: actorId(context),
  });
  return publishPlacement(
    tid,
    changed.current,
    changed.previousEnrollmentId,
    payload.reason,
    context,
    deps,
  );
}

async function publishPlacement(
  tid: string,
  record: StudentWithEnrollment,
  previousEnrollmentId: string,
  reason: string,
  context: RequestContext,
  deps?: StudentServiceDependencies,
) {
  const view = toStudentView(record);
  const event: StudentEnrollmentChangedEvent = {
    id: `student-enrollment-changed-${view.enrollment.id}`,
    type: "academics.student.enrollment-changed.v1",
    source: "erp.academics",
    tenantId: tid,
    occurredAt: view.enrollment.enrolledAt,
    correlationId: context.requestId,
    data: {
      admissionApplicationId: view.admissionApplicationId,
      studentId: view.id,
      studentName: view.name,
      registrationNumber: view.registrationNumber,
      previousEnrollmentId,
      enrollmentId: view.enrollment.id,
      campusId: view.enrollment.campusId,
      academicYearId: view.enrollment.academicYearId,
      programId: view.enrollment.programId,
      classId: view.enrollment.classId,
      ...(view.enrollment.sectionId ? { sectionId: view.enrollment.sectionId } : {}),
      enrolledAt: view.enrollment.enrolledAt,
      createdBy: actorId(context),
      reason,
    },
  };
  await (deps?.publisher ?? createRuntimeEventPublisher("erp.academics")).publish(event);
  return view;
}

export async function generateClassRegistrationNumbers(
  input: unknown,
  context: RequestContext,
  deps?: StudentServiceDependencies,
) {
  permission(context, studentPermissions.enroll as Permission);
  const tid = tenantId(context);
  const payload = validateClassRegistrationNumbering(input);
  const academicClass = await (await classes(deps)).getById(tid, payload.classId);
  if (!academicClass || academicClass.status !== "ACTIVE")
    throw new NotFoundError("active academic class was not found");
  if (academicClass.campusId !== payload.campusId)
    throw new BadRequestError("academic class does not belong to the selected campus");
  const repository = await repo(deps);
  const rows = await repository.list(tid, {
    campusId: payload.campusId,
    academicYearId: payload.academicYearId,
    classId: payload.classId,
    status: "ACTIVE",
    limit: 10_000,
  });
  const issueBatch = numberBatchIssuer(deps);
  if (!issueBatch) return { updated: 0, skipped: rows.length, students: rows.map(toStudentView) };
  const orderedRows = rows.sort(
    (left, right) =>
      left.student.name.localeCompare(right.student.name) ||
      left.student.id.localeCompare(right.student.id),
  );
  const targets = orderedRows.filter((row) => !row.student.registrationNumber.trim());
  const contexts = targets.map(
    (row) =>
      ({
        tenantId: tid,
        stream: "STUDENT_REGISTRATION",
        idempotencyKey: `class-registration:${payload.clientRequestId}:${row.student.id}`,
        campusId: payload.campusId,
        academicYearId: payload.academicYearId,
        programId: academicClass.programId,
        classId: academicClass.id,
        classCode: academicClass.code,
      }) satisfies NumberingContext,
  );
  const numbers = contexts.length > 0 ? await issueBatch(contexts) : [];
  if (numbers.length !== targets.length)
    throw new Error("numbering batch returned an invalid result");
  await repository.setRegistrationNumbers(
    tid,
    targets.map((row, index) => ({
      studentId: row.student.id,
      registrationNumber: numbers[index]!,
    })),
  );
  const students = await repository.list(tid, {
    campusId: payload.campusId,
    academicYearId: payload.academicYearId,
    classId: payload.classId,
    status: "ACTIVE",
    limit: 10_000,
  });
  const changedIds = new Set(targets.map((row) => row.student.id));
  await publishStudentProfileUpdates(
    tid,
    payload.clientRequestId,
    students.filter((row) => changedIds.has(row.student.id)),
    deps,
  );
  return {
    updated: targets.length,
    skipped: orderedRows.length - targets.length,
    students: students.map(toStudentView),
  };
}

export async function generateSectionRollNumbers(
  input: unknown,
  context: RequestContext,
  deps?: StudentServiceDependencies,
) {
  permission(context, studentPermissions.enroll as Permission);
  const tid = tenantId(context);
  const payload = validateSectionRollNumbering(input);
  const academicClass = await (await classes(deps)).getById(tid, payload.classId);
  if (!academicClass || academicClass.status !== "ACTIVE")
    throw new NotFoundError("active academic class was not found");
  if (academicClass.campusId !== payload.campusId)
    throw new BadRequestError("academic class does not belong to the selected campus");
  const section = await (await sections(deps)).getById(tid, payload.sectionId);
  if (
    !section ||
    section.status !== "ACTIVE" ||
    section.classId !== payload.classId ||
    section.campusId !== payload.campusId
  )
    throw new BadRequestError("section does not belong to the selected class and campus");
  const repository = await repo(deps);
  const rows = await repository.list(tid, {
    campusId: payload.campusId,
    academicYearId: payload.academicYearId,
    classId: payload.classId,
    sectionId: payload.sectionId,
    status: "ACTIVE",
    limit: 10_000,
  });
  const issueBatch = numberBatchIssuer(deps);
  if (!issueBatch) return { updated: 0, skipped: rows.length, students: rows.map(toStudentView) };
  const orderedRows = rows.sort(
    (left, right) =>
      left.student.name.localeCompare(right.student.name) ||
      left.student.id.localeCompare(right.student.id),
  );
  const targets = orderedRows.filter(
    (row) => payload.regenerate || !row.enrollment.rollNumber?.trim(),
  );
  const contexts = targets.map(
    (row) =>
      ({
        tenantId: tid,
        stream: "ROLL_NUMBER",
        idempotencyKey: payload.regenerate
          ? `section-roll-regeneration:${payload.clientRequestId}:${row.enrollment.id}`
          : `section-assignment:${row.enrollment.id}`,
        campusId: payload.campusId,
        academicYearId: payload.academicYearId,
        programId: academicClass.programId,
        classId: academicClass.id,
        classCode: academicClass.code,
        sectionId: payload.sectionId,
      }) satisfies NumberingContext,
  );
  const numbers = contexts.length > 0 ? await issueBatch(contexts) : [];
  if (numbers.length !== targets.length)
    throw new Error("numbering batch returned an invalid result");
  await repository.setEnrollmentRollNumbers(
    tid,
    targets.map((row, index) => ({
      enrollmentId: row.enrollment.id,
      rollNumber: numbers[index]!,
    })),
  );
  const students = await repository.list(tid, {
    campusId: payload.campusId,
    academicYearId: payload.academicYearId,
    classId: payload.classId,
    sectionId: payload.sectionId,
    status: "ACTIVE",
    limit: 10_000,
  });
  return {
    updated: targets.length,
    skipped: orderedRows.length - targets.length,
    students: students.map(toStudentView),
  };
}
