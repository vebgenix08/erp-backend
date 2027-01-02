import { publishParentNotice, type EventPublisher } from "@school-erp/events";
import type { RequestContext } from "@school-erp/api";
import { hasPermission, requirePermission } from "@school-erp/auth";
import { BadRequestError, ConflictError, NotFoundError, ValidationError } from "@school-erp/errors";
import { studentRepository, type StudentRepository } from "../students/students.repository";
import { planningStore } from "../planning-store/planning-store.repository";
import { planningReferenceReader } from "../planning-store/planning-reference.repository";
import {
  getTeacherWorkloadWorkspace,
  type TeacherWorkloadDependencies,
} from "../teacher-workload/teacher-workload.service";
import type { TeacherWorkloadWorkspace } from "../teacher-workload/teacher-workload.model";
import { attendanceRepository, type AttendanceRepository } from "./attendance.repository";
import type {
  AttendanceStudentEntry,
  CorrectTeacherAttendanceInput,
  CreateTeacherAttendanceSessionInput,
  SaveTeacherAttendanceInput,
  TeacherAttendanceSessionView,
  TeacherAttendanceWorkspace,
} from "./attendance.model";
import {
  validateCorrectTeacherAttendanceInput,
  validateSaveTeacherAttendanceInput,
  validateCreateTeacherAttendanceSessionInput,
  validateTeacherAttendanceWorkspaceInput,
} from "./attendance.validator";

export interface AttendanceServiceDependencies extends TeacherWorkloadDependencies {
  repository?: AttendanceRepository;
  noticePublisher?: EventPublisher;
  students?: StudentRepository | Promise<StudentRepository>;
  workspaceReader?: typeof getTeacherWorkloadWorkspace;
  now?: () => Date;
}

function minutes(value: string) {
  const [hours, minute] = value.split(":").map(Number);
  return hours! * 60 + minute!;
}

function overlaps(startA: string, endA: string, startB: string, endB: string) {
  return minutes(startA) < minutes(endB) && minutes(startB) < minutes(endA);
}

function actor(context: RequestContext) {
  const value = context.authContext?.user?.id?.trim();
  if (!value)
    throw new ValidationError([{ field: "auth", message: "authenticated user is required" }]);
  return value;
}

function localCalendarDate(value: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function rejectFutureAttendanceDate(date: string, now: Date) {
  if (date > localCalendarDate(now)) {
    throw new ValidationError([
      { field: "date", message: "attendance cannot be recorded for a future date" },
    ]);
  }
}

function tenant(context: RequestContext) {
  const value = context.tenantContext?.tenantId?.trim();
  if (!value) throw new BadRequestError("tenantId is required");
  return value;
}

const dayNames = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
const dayForDate = (date: string) => dayNames[new Date(`${date}T00:00:00.000Z`).getUTCDay()]!;

function sessionView(
  item: TeacherWorkloadWorkspace["timetableEntries"][number],
  academicYearId: string,
): TeacherAttendanceSessionView {
  return {
    id: item.id,
    timetableEntryId: item.sourceTimetableEntryId,
    timetableVersionId: item.timetableVersionId,
    campusId: item.campusId,
    campusName: item.campusName,
    academicYearId,
    subjectOfferingId: item.subjectOfferingId,
    ...(item.sectionId ? { sectionId: item.sectionId } : {}),
    ...(item.subjectBatchId ? { subjectBatchId: item.subjectBatchId } : {}),
    ...(item.teachingGroupId ? { teachingGroupId: item.teachingGroupId } : {}),
    subjectName: item.subjectName,
    ...(item.className ? { className: item.className } : {}),
    ...(item.sectionName ? { sectionName: item.sectionName } : {}),
    startTime: item.startTime,
    endTime: item.endTime,
    state: item.state === "SUBSTITUTION" ? "SUBSTITUTION" : "PERMANENT",
  };
}

async function roster(
  tenantId: string,
  session: TeacherAttendanceSessionView,
  students: StudentRepository,
  workloadDeps: TeacherWorkloadDependencies,
) {
  if (session.sectionId) {
    return students.list(tenantId, {
      campusId: session.campusId,
      academicYearId: session.academicYearId,
      sectionId: session.sectionId,
      status: "ACTIVE",
      limit: 500,
    });
  }
  const store = workloadDeps.store;
  if (!store) throw new Error("attendance roster store is required");
  const memberships = session.subjectBatchId
    ? await store.list("subject_batch_memberships", tenantId, {
        subjectBatchId: session.subjectBatchId,
        status: "ACTIVE",
      })
    : session.teachingGroupId
      ? await store.list("teaching_group_memberships", tenantId, {
          teachingGroupId: session.teachingGroupId,
          status: "ACTIVE",
        })
      : [];
  const rows = await Promise.all(
    memberships.map((item) => students.getById(tenantId, String(item.studentId))),
  );
  return rows.filter((item): item is NonNullable<typeof item> => Boolean(item));
}

function mapRoster(
  rows: Awaited<ReturnType<StudentRepository["list"]>>,
  existing: Map<string, "PRESENT" | "ABSENT" | "UNMARKED">,
): AttendanceStudentEntry[] {
  return rows
    .map(({ student, enrollment }) => ({
      studentId: student.id,
      enrollmentId: enrollment.id,
      studentName: student.name,
      ...(enrollment.rollNumber ? { rollNumber: enrollment.rollNumber } : {}),
      status: existing.get(student.id) ?? ("UNMARKED" as const),
    }))
    .sort(
      (left, right) =>
        (left.rollNumber ?? "").localeCompare(right.rollNumber ?? "", undefined, {
          numeric: true,
        }) || left.studentName.localeCompare(right.studentName),
    );
}

async function workspace(
  value: unknown,
  context: RequestContext,
  deps: AttendanceServiceDependencies,
): Promise<TeacherAttendanceWorkspace> {
  const input = validateTeacherAttendanceWorkspaceInput(value);
  const tenantId = tenant(context);
  const readWorkspace = deps.workspaceReader ?? getTeacherWorkloadWorkspace;
  const store = deps.store ?? planningStore();
  const references =
    deps.references ?? (deps.workspaceReader ? undefined : planningReferenceReader());
  const workload = await readWorkspace(
    {
      ...(input.academicYearId ? { academicYearId: input.academicYearId } : {}),
      viewMode: "PUBLISHED",
      weekStartDate: input.date,
    },
    context,
    { store, ...(references ? { references } : {}) },
  );
  const repository = deps.repository ?? attendanceRepository();
  const regularSessions = workload.timetableEntries
    .filter(
      (item) =>
        item.dayOfWeek === dayForDate(input.date) &&
        item.state !== "CANCELLED" &&
        (!input.campusId || item.campusId === input.campusId),
    )
    .map((item) => sessionView(item, workload.academicYear.id))
    .sort((left, right) => left.startTime.localeCompare(right.startTime));
  const allowedOfferings = new Set(
    workload.assignments
      .filter((item) => !input.campusId || item.campusId === input.campusId)
      .map((item) => item.subjectOfferingId),
  );
  const manualRecords = await repository.listByTeacher(
    tenantId,
    workload.teacher.id,
    workload.academicYear.id,
    input.date,
  );
  const extraSessions = manualRecords
    .filter(
      (record) =>
        record.source === "EXTRA_CLASS" &&
        record.date === input.date &&
        allowedOfferings.has(record.subjectOfferingId) &&
        (!input.campusId || record.campusId === input.campusId),
    )
    .map((record) => ({
      id: record.lessonId,
      timetableEntryId: record.timetableEntryId,
      timetableVersionId: record.timetableVersionId,
      campusId: record.campusId,
      campusName: record.campusName ?? "Campus",
      academicYearId: record.academicYearId,
      subjectOfferingId: record.subjectOfferingId,
      ...(record.sectionId ? { sectionId: record.sectionId } : {}),
      ...(record.subjectBatchId ? { subjectBatchId: record.subjectBatchId } : {}),
      ...(record.teachingGroupId ? { teachingGroupId: record.teachingGroupId } : {}),
      subjectName: record.subjectName,
      ...(record.className ? { className: record.className } : {}),
      ...(record.sectionName ? { sectionName: record.sectionName } : {}),
      startTime: record.startTime,
      endTime: record.endTime,
      state: "EXTRA" as const,
      ...(record.extraClassReason ? { extraClassReason: record.extraClassReason } : {}),
    }));
  const sessions = [...regularSessions, ...extraSessions].sort((left, right) =>
    left.startTime.localeCompare(right.startTime),
  );
  const selectedSession = input.lessonId
    ? sessions.find((item) => item.id === input.lessonId)
    : sessions[0];
  if (input.lessonId && !selectedSession)
    throw new NotFoundError("assigned attendance session was not found");
  if (!selectedSession) {
    return {
      date: input.date,
      teacherId: workload.teacher.id,
      teacherName: workload.teacher.fullName,
      academicYear: { id: workload.academicYear.id, name: workload.academicYear.name },
      sessions,
      students: [],
      canEdit: false,
      canCorrect: false,
    };
  }
  const attendance = await repository.findByLesson(
    tenantId,
    workload.teacher.id,
    input.date,
    selectedSession.id,
  );
  const studentRows = await roster(
    tenantId,
    selectedSession,
    await (deps.students ?? studentRepository()),
    { store },
  );
  const statuses = new Map(attendance?.students.map((item) => [item.studentId, item.status]));
  const isSubmitted = attendance?.status === "SUBMITTED";
  return {
    date: input.date,
    teacherId: workload.teacher.id,
    teacherName: workload.teacher.fullName,
    academicYear: { id: workload.academicYear.id, name: workload.academicYear.name },
    sessions,
    selectedSession,
    ...(attendance ? { attendance } : {}),
    students: isSubmitted ? structuredClone(attendance.students) : mapRoster(studentRows, statuses),
    canEdit: attendance?.status !== "SUBMITTED",
    canCorrect: isSubmitted && hasPermission(context.authContext, "academics.attendance.correct"),
  };
}

export function getTeacherAttendanceWorkspace(
  value: unknown,
  context: RequestContext,
  deps: AttendanceServiceDependencies = {},
) {
  return workspace(value, context, deps);
}

export async function createTeacherAttendanceSession(
  value: unknown,
  context: RequestContext,
  deps: AttendanceServiceDependencies = {},
) {
  const input: CreateTeacherAttendanceSessionInput =
    validateCreateTeacherAttendanceSessionInput(value);
  const now = (deps.now ?? (() => new Date()))();
  rejectFutureAttendanceDate(input.date, now);
  const tenantId = tenant(context);
  const readWorkspace = deps.workspaceReader ?? getTeacherWorkloadWorkspace;
  const store = deps.store ?? planningStore();
  const references =
    deps.references ?? (deps.workspaceReader ? undefined : planningReferenceReader());
  const workload = await readWorkspace(
    {
      academicYearId: input.academicYearId,
      viewMode: "PUBLISHED",
      weekStartDate: input.date,
    },
    context,
    { store, ...(references ? { references } : {}) },
  );
  if (
    (workload.academicYear.startDate && input.date < workload.academicYear.startDate) ||
    (workload.academicYear.endDate && input.date > workload.academicYear.endDate)
  ) {
    throw new ValidationError([
      { field: "date", message: "date must be within the active academic year" },
    ]);
  }
  const assignment = workload.assignments.find(
    (item) =>
      item.subjectOfferingId === input.subjectOfferingId && item.campusId === input.campusId,
  );
  if (!assignment) throw new NotFoundError("assigned class or subject was not found");
  const weekday = dayForDate(input.date);
  const scheduledConflict = workload.timetableEntries.find(
    (entry) =>
      entry.dayOfWeek === weekday &&
      entry.state !== "CANCELLED" &&
      overlaps(input.startTime, input.endTime, entry.startTime, entry.endTime),
  );
  if (scheduledConflict) {
    throw new ConflictError(
      `This time overlaps the scheduled ${scheduledConflict.subjectName} class (${scheduledConflict.startTime}–${scheduledConflict.endTime}).`,
    );
  }
  const repository = deps.repository ?? attendanceRepository();
  const existing = await repository.listByTeacher(
    tenantId,
    workload.teacher.id,
    workload.academicYear.id,
    input.date,
  );
  const overlap = existing.find(
    (record) =>
      record.date === input.date &&
      overlaps(input.startTime, input.endTime, record.startTime, record.endTime),
  );
  if (overlap) {
    throw new ConflictError(
      `This time overlaps another attendance session (${overlap.startTime}–${overlap.endTime}).`,
    );
  }
  const sessionId = `attendance_extra_${workload.teacher.id}_${input.date}_${input.startTime.replace(":", "")}`;
  const version = workload.selectedVersions.find(
    (item) => item.campusId === assignment.campusId && item.status === "PUBLISHED",
  );
  const session: TeacherAttendanceSessionView = {
    id: sessionId,
    timetableEntryId: `EXTRA:${sessionId}`,
    timetableVersionId: version?.id ?? "EXTRA",
    campusId: assignment.campusId,
    campusName: assignment.campusName,
    academicYearId: workload.academicYear.id,
    subjectOfferingId: assignment.subjectOfferingId,
    ...(assignment.sectionId ? { sectionId: assignment.sectionId } : {}),
    ...(assignment.subjectBatchId ? { subjectBatchId: assignment.subjectBatchId } : {}),
    subjectName: assignment.subjectName,
    ...(assignment.className ? { className: assignment.className } : {}),
    ...(assignment.sectionName ? { sectionName: assignment.sectionName } : {}),
    startTime: input.startTime,
    endTime: input.endTime,
    state: "EXTRA",
    extraClassReason: input.reason,
  };
  const studentRows = await roster(
    tenantId,
    session,
    await (deps.students ?? studentRepository()),
    { store },
  );
  const timestamp = now.toISOString();
  const userId = actor(context);
  try {
    await repository.create({
      id: sessionId,
      tenantId,
      employeeId: workload.teacher.id,
      academicYearId: workload.academicYear.id,
      campusId: assignment.campusId,
      campusName: assignment.campusName,
      date: input.date,
      lessonId: sessionId,
      timetableEntryId: session.timetableEntryId,
      timetableVersionId: session.timetableVersionId,
      subjectOfferingId: assignment.subjectOfferingId,
      ...(assignment.sectionId ? { sectionId: assignment.sectionId } : {}),
      ...(assignment.subjectBatchId ? { subjectBatchId: assignment.subjectBatchId } : {}),
      subjectName: assignment.subjectName,
      ...(assignment.className ? { className: assignment.className } : {}),
      ...(assignment.sectionName ? { sectionName: assignment.sectionName } : {}),
      startTime: input.startTime,
      endTime: input.endTime,
      source: "EXTRA_CLASS",
      extraClassReason: input.reason,
      status: "DRAFT",
      students: mapRoster(studentRows, new Map()),
      version: 1,
      createdBy: userId,
      createdAt: timestamp,
      updatedBy: userId,
      updatedAt: timestamp,
    });
  } catch (error) {
    if (error instanceof Error && /duplicate|already exists|E11000/i.test(error.message)) {
      throw new ConflictError(
        "An extra class already exists at this time for the selected teacher.",
      );
    }
    throw error;
  }
  return session;
}

export async function saveTeacherAttendance(
  value: unknown,
  context: RequestContext,
  deps: AttendanceServiceDependencies = {},
) {
  const input: SaveTeacherAttendanceInput = validateSaveTeacherAttendanceInput(value);
  const now = (deps.now ?? (() => new Date()))();
  rejectFutureAttendanceDate(input.date, now);
  const currentWorkspace = await workspace(input, context, deps);
  const session = currentWorkspace.selectedSession;
  if (!session) throw new NotFoundError("assigned attendance session was not found");
  const existing = currentWorkspace.attendance;
  if (existing?.status === "SUBMITTED") {
    throw new ConflictError("submitted attendance is locked; create a correction request");
  }
  if (input.expectedVersion !== undefined && input.expectedVersion !== existing?.version) {
    throw new ConflictError("attendance version is stale");
  }
  const rosterById = new Map(currentWorkspace.students.map((item) => [item.studentId, item]));
  if (
    input.students.length !== rosterById.size ||
    input.students.some((item) => !rosterById.has(item.studentId))
  ) {
    throw new ValidationError([
      {
        field: "students",
        message: "attendance must include every active student in the assigned group",
      },
    ]);
  }
  const statuses = new Map(input.students.map((item) => [item.studentId, item.status]));
  const timestamp = now.toISOString();
  const userId = actor(context);
  const record = {
    id: existing?.id ?? `attendance_${crypto.randomUUID()}`,
    tenantId: tenant(context),
    employeeId: currentWorkspace.teacherId,
    academicYearId: currentWorkspace.academicYear.id,
    campusId: session.campusId,
    date: input.date,
    lessonId: session.id,
    timetableEntryId: session.timetableEntryId,
    timetableVersionId: session.timetableVersionId,
    subjectOfferingId: session.subjectOfferingId,
    ...(session.sectionId ? { sectionId: session.sectionId } : {}),
    ...(session.subjectBatchId ? { subjectBatchId: session.subjectBatchId } : {}),
    ...(session.teachingGroupId ? { teachingGroupId: session.teachingGroupId } : {}),
    subjectName: session.subjectName,
    ...(session.className ? { className: session.className } : {}),
    ...(session.sectionName ? { sectionName: session.sectionName } : {}),
    startTime: session.startTime,
    endTime: session.endTime,
    ...(existing?.source ? { source: existing.source } : {}),
    ...(session.extraClassReason ? { extraClassReason: session.extraClassReason } : {}),
    status: input.submit ? ("SUBMITTED" as const) : ("DRAFT" as const),
    students: currentWorkspace.students.map((student) => ({
      ...student,
      status: statuses.get(student.studentId)!,
    })),
    version: (existing?.version ?? 0) + 1,
    createdBy: existing?.createdBy ?? userId,
    createdAt: existing?.createdAt ?? timestamp,
    updatedBy: userId,
    updatedAt: timestamp,
    ...(input.submit ? { submittedBy: userId, submittedAt: timestamp } : {}),
  };
  const saved = await (deps.repository ?? attendanceRepository()).save(record, existing?.version);
  if (
    saved.status === "SUBMITTED" &&
    saved.submittedAt &&
    saved.students.some((s) => s.status === "ABSENT")
  ) {
    await publishParentNotice(
      "academics.attendance.submitted.v1",
      saved,
      saved.date,
      saved.submittedAt,
      deps.noticePublisher,
    );
  }
  return saved;
}

export async function correctTeacherAttendance(
  value: unknown,
  context: RequestContext,
  deps: AttendanceServiceDependencies = {},
) {
  requirePermission(context.authContext, "academics.attendance.correct");
  const input: CorrectTeacherAttendanceInput = validateCorrectTeacherAttendanceInput(value);
  const now = (deps.now ?? (() => new Date()))();
  rejectFutureAttendanceDate(input.date, now);
  const currentWorkspace = await workspace(input, context, deps);
  const existing = currentWorkspace.attendance;
  if (!currentWorkspace.selectedSession || !existing) {
    throw new NotFoundError("submitted attendance session was not found");
  }
  if (existing.status !== "SUBMITTED") {
    throw new ConflictError("only submitted attendance can be corrected");
  }
  if (existing.version !== input.expectedVersion) {
    throw new ConflictError("attendance version is stale; reload before correcting it");
  }

  const originalStudents = existing.students;
  if (
    input.students.length !== originalStudents.length ||
    input.students.some(
      (item) => !originalStudents.some((student) => student.studentId === item.studentId),
    )
  ) {
    throw new ValidationError([
      {
        field: "students",
        message: "correction must include every student in the submitted attendance record",
      },
    ]);
  }
  const proposedStatus = new Map(input.students.map((item) => [item.studentId, item.status]));
  const changes = originalStudents.flatMap((student) => {
    const toStatus = proposedStatus.get(student.studentId);
    if (!toStatus || student.status === toStatus) return [];
    if (student.status === "UNMARKED") {
      throw new ConflictError(
        "submitted attendance contains an unmarked student and cannot be corrected",
      );
    }
    return [
      {
        studentId: student.studentId,
        studentName: student.studentName,
        fromStatus: student.status,
        toStatus,
      },
    ];
  });
  if (!changes.length) {
    throw new ValidationError([
      { field: "students", message: "change at least one student's attendance status" },
    ]);
  }

  const timestamp = now.toISOString();
  const user = context.authContext?.user;
  const userId = actor(context);
  const statuses = new Map(input.students.map((item) => [item.studentId, item.status]));
  const corrected = {
    ...existing,
    students: originalStudents.map((student) => ({
      ...student,
      status: statuses.get(student.studentId)!,
    })),
    version: existing.version + 1,
    updatedBy: userId,
    updatedAt: timestamp,
    correctionHistory: [
      ...(existing.correctionHistory ?? []),
      {
        versionFrom: existing.version,
        versionTo: existing.version + 1,
        reason: input.reason,
        correctedBy: userId,
        ...(user?.email ? { correctedByEmail: user.email } : {}),
        correctedAt: timestamp,
        changes,
      },
    ],
  };
  const saved = await (deps.repository ?? attendanceRepository()).save(
    corrected,
    input.expectedVersion,
  );
  if (changes.some((c) => c.fromStatus === "ABSENT" && c.toStatus === "PRESENT"))
    await publishParentNotice(
      "academics.attendance.corrected.v1",
      saved,
      saved.date,
      timestamp,
      deps.noticePublisher,
    );
  return saved;
}
