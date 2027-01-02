import { InMemoryEventPublisher } from "@school-erp/events";
import test from "node:test";
import assert from "node:assert/strict";
import type { RequestContext } from "@school-erp/api";
import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";
import { InMemoryStudentRepository } from "../../students/students.repository";
import type { TeacherWorkloadWorkspace } from "../../teacher-workload/teacher-workload.model";
import { PlanningAttendanceRepository } from "../attendance.repository";
import {
  correctTeacherAttendance,
  createTeacherAttendanceSession,
  getTeacherAttendanceWorkspace,
  saveTeacherAttendance,
} from "../attendance.service";

const tenantId = "tenant-attendance";
const date = "2026-08-17";

function context(permissions: string[] = []): RequestContext {
  return {
    requestId: "request-attendance",
    path: "graphql:teacherAttendanceWorkspace",
    method: "POST",
    headers: {},
    query: {},
    body: {},
    params: {},
    tenantContext: { tenantId, source: "jwt-claims", resolvedAt: new Date() },
    authContext: {
      source: "jwt-claims",
      authenticatedAt: new Date(),
      user: {
        id: "cognito-teacher",
        email: "teacher@example.com",
        role: "TEACHER",
        source: "jwt-claims",
        permissions: permissions as never,
      },
    },
  } as RequestContext;
}

const workload: TeacherWorkloadWorkspace = {
  teacher: {
    id: "employee-teacher",
    employeeCode: "EMP/000001",
    fullName: "Ananya Rao",
    staffType: "TEACHER",
    primaryCampusId: "campus-main",
    campusIds: ["campus-main"],
  },
  academicYear: { id: "year-2026", name: "2026-2027" },
  viewMode: "PUBLISHED",
  weekStartDate: date,
  selectedVersions: [
    { id: "version-one", name: "Published", status: "PUBLISHED", campusId: "campus-main" },
  ],
  policy: {
    scopeType: "DEFAULT",
    inheritedFrom: "DEFAULT",
    isOverride: false,
    maximumWeeklyPeriods: 30,
    maximumDailyPeriods: 8,
    maximumConsecutivePeriods: 3,
  },
  summary: {
    requiredPeriods: 1,
    scheduledPeriods: 1,
    unscheduledPeriods: 0,
    permanentPeriods: 1,
    actualWeeklyPeriods: 1,
    teachingSessions: 1,
    substitutionPeriods: 0,
    cancelledPeriods: 0,
    maximumWeeklyPeriods: 30,
    remainingCapacity: 29,
    overloadPeriods: 0,
    maximumConsecutivePeriods: 1,
    weightedUnits: 1,
  },
  campusBreakdown: [
    {
      campusId: "campus-main",
      campusName: "Main Campus",
      requiredPeriods: 1,
      scheduledPeriods: 1,
      actualPeriods: 1,
    },
  ],
  componentBreakdown: [
    { componentType: "THEORY", requiredPeriods: 1, scheduledPeriods: 1, weightedUnits: 1 },
  ],
  dailyBreakdown: [
    { dayOfWeek: "MONDAY", scheduledPeriods: 1, actualPeriods: 1, maximumConsecutivePeriods: 1 },
  ],
  assignments: [
    {
      id: "assignment-one",
      campusId: "campus-main",
      campusName: "Main Campus",
      classId: "class-eight",
      className: "Class 8",
      sectionId: "section-a",
      sectionName: "Section A",
      subjectOfferingId: "offering-one",
      subjectComponentId: "component-one",
      subjectName: "Mathematics",
      componentType: "THEORY",
      assignmentRole: "SUBJECT_TEACHER",
      requiredPeriods: 1,
      scheduledPeriods: 1,
      unscheduledPeriods: 0,
      status: "COMPLETE",
    },
  ],
  timetableEntries: [
    {
      id: "lesson-one",
      sourceTimetableEntryId: "entry-one",
      subjectOfferingId: "offering-one",
      sectionId: "section-a",
      dayOfWeek: "MONDAY",
      startTime: "09:00",
      endTime: "09:45",
      periodCount: 1,
      teachingSessionCount: 1,
      campusId: "campus-main",
      campusName: "Main Campus",
      className: "Class 8",
      sectionName: "Section A",
      subjectName: "Mathematics",
      componentType: "THEORY",
      state: "PERMANENT",
      timetableVersionId: "version-one",
      timetableVersionStatus: "PUBLISHED",
    },
  ],
  availabilityExceptions: [],
  responsibilities: [],
  issues: [],
};

async function dependencies() {
  const store = new InMemoryPlanningStore();
  const students = new InMemoryStudentRepository();
  for (const [index, name] of ["Aarav Sharma", "Bhavya Patel"].entries()) {
    await students.createFromAdmission(
      tenantId,
      {
        admissionApplicationId: `application-${index}`,
        admissionNumber: `ADM-${index}`,
        registrationNumber: `REG-${index}`,
        rollNumber: String(index + 1),
        campusId: "campus-main",
        academicYearId: "year-2026",
        classId: "class-eight",
        sectionId: "section-a",
        studentName: name,
        phone: `900000000${index}`,
        parentName: "Parent",
        confirmedBy: "admin",
        confirmedAt: `${date}T00:00:00.000Z`,
      },
      "program-school",
    );
  }
  return {
    store,
    students,
    repository: new PlanningAttendanceRepository(store),
    workspaceReader: async () => structuredClone(workload),
    now: () => new Date(`${date}T10:00:00.000Z`),
  };
}

test("teacher attendance workspace uses the active section roster", async () => {
  const deps = await dependencies();
  const result = await getTeacherAttendanceWorkspace({ date }, context(), deps);
  assert.equal(result.sessions.length, 1);
  assert.equal(result.students.length, 2);
  assert.deepEqual(
    result.students.map((item) => item.status),
    ["UNMARKED", "UNMARKED"],
  );
});

test("teacher attendance workspace stays inside the selected campus", async () => {
  const deps = await dependencies();
  deps.workspaceReader = async () => ({
    ...structuredClone(workload),
    timetableEntries: [
      {
        ...workload.timetableEntries[0]!,
        id: "lesson-other-campus",
        campusId: "campus-other",
        campusName: "Other Campus",
        startTime: "08:00",
        endTime: "08:45",
      },
      ...structuredClone(workload.timetableEntries),
    ],
  });

  const result = await getTeacherAttendanceWorkspace(
    { date, campusId: "campus-main" },
    context(),
    deps,
  );
  assert.deepEqual(
    result.sessions.map((session) => session.campusId),
    ["campus-main"],
  );
  assert.equal(result.selectedSession?.id, "lesson-one");
});

test("teacher can add an extra session for an assigned class and see it in attendance", async () => {
  const deps = await dependencies();
  const created = await createTeacherAttendanceSession(
    {
      date,
      academicYearId: "year-2026",
      campusId: "campus-main",
      subjectOfferingId: "offering-one",
      startTime: "10:00",
      endTime: "10:45",
      reason: "Syllabus revision",
    },
    context(),
    deps,
  );
  assert.equal(created.state, "EXTRA");
  assert.equal(created.extraClassReason, "Syllabus revision");
  const workspace = await getTeacherAttendanceWorkspace(
    { date, campusId: "campus-main", lessonId: created.id },
    context(),
    deps,
  );
  assert.equal(workspace.selectedSession?.id, created.id);
  assert.equal(workspace.selectedSession?.state, "EXTRA");
  assert.equal(workspace.students.length, 2);
  assert.deepEqual(
    workspace.students.map((item) => item.status),
    ["UNMARKED", "UNMARKED"],
  );
  assert.equal(workspace.attendance?.status, "DRAFT");
});

test("attendance drafts can keep unmarked rows, but submission cannot", async () => {
  const deps = await dependencies();
  const roster = await getTeacherAttendanceWorkspace({ date }, context(), deps);
  const saved = await saveTeacherAttendance(
    {
      date,
      lessonId: "lesson-one",
      submit: false,
      students: roster.students.map((student, index) => ({
        studentId: student.studentId,
        status: index === 0 ? ("PRESENT" as const) : ("UNMARKED" as const),
      })),
    },
    context(),
    deps,
  );
  assert.equal(saved.status, "DRAFT");
  assert.deepEqual(
    saved.students.map((student) => student.status),
    ["PRESENT", "UNMARKED"],
  );
  await assert.rejects(
    saveTeacherAttendance(
      {
        date,
        lessonId: "lesson-one",
        submit: true,
        students: saved.students.map(({ studentId, status }) => ({ studentId, status })),
      },
      context(),
      deps,
    ),
    (error: unknown) =>
      error instanceof Error &&
      error.name === "ValidationError" &&
      JSON.stringify((error as Error & { details?: unknown }).details).includes(
        "every student must be marked Present or Absent",
      ),
  );
});

test("teacher attendance rejects future dates before creating or saving records", async () => {
  const deps = await dependencies();
  await assert.rejects(
    createTeacherAttendanceSession(
      {
        date: "2026-08-18",
        academicYearId: "year-2026",
        campusId: "campus-main",
        subjectOfferingId: "offering-one",
        startTime: "10:00",
        endTime: "10:45",
        reason: "Syllabus revision",
      },
      context(),
      deps,
    ),
    (error: unknown) =>
      error instanceof Error &&
      error.name === "ValidationError" &&
      JSON.stringify((error as Error & { details?: unknown }).details).includes(
        "attendance cannot be recorded for a future date",
      ),
  );
  await assert.rejects(
    saveTeacherAttendance(
      {
        date: "2026-08-18",
        lessonId: "lesson-one",
        submit: true,
        students: [
          { studentId: "student-one", status: "PRESENT" },
          { studentId: "student-two", status: "PRESENT" },
        ],
      },
      context(),
      deps,
    ),
    (error: unknown) =>
      error instanceof Error &&
      error.name === "ValidationError" &&
      JSON.stringify((error as Error & { details?: unknown }).details).includes(
        "attendance cannot be recorded for a future date",
      ),
  );
  assert.deepEqual(
    await deps.repository.listByTeacher(tenantId, "employee-teacher", "year-2026"),
    [],
  );
});

test("teacher cannot add extra sessions outside their assignment or over timetable time", async () => {
  const deps = await dependencies();
  await assert.rejects(
    createTeacherAttendanceSession(
      {
        date,
        academicYearId: "year-2026",
        campusId: "campus-main",
        subjectOfferingId: "other-offering",
        startTime: "10:00",
        endTime: "10:45",
        reason: "Revision",
      },
      context(),
      deps,
    ),
    /assigned class or subject was not found/i,
  );
  await assert.rejects(
    createTeacherAttendanceSession(
      {
        date,
        academicYearId: "year-2026",
        campusId: "campus-main",
        subjectOfferingId: "offering-one",
        startTime: "09:15",
        endTime: "10:00",
        reason: "Revision",
      },
      context(),
      deps,
    ),
    /overlaps the scheduled/i,
  );
});

test("teacher can save a draft, submit it once and cannot overwrite the submission", async () => {
  const noticePublisher = new InMemoryEventPublisher();
  const deps = { ...(await dependencies()), noticePublisher };
  const draft = await saveTeacherAttendance(
    {
      date,
      lessonId: "lesson-one",
      submit: false,
      students: [{ studentId: "student-not-used", status: "PRESENT" }],
    },
    context(),
    deps,
  ).catch((error: unknown) => error);
  assert.equal((draft as Error).name, "ValidationError");

  const roster = await getTeacherAttendanceWorkspace({ date }, context(), deps);
  const students = roster.students.map((item, index) => ({
    studentId: item.studentId,
    status: index === 0 ? ("ABSENT" as const) : ("PRESENT" as const),
  }));
  const saved = await saveTeacherAttendance(
    { date, lessonId: "lesson-one", submit: false, students },
    context(),
    deps,
  );
  assert.equal(saved.status, "DRAFT");
  assert.equal(saved.version, 1);
  assert.equal(noticePublisher.events.length, 0);

  const submitted = await saveTeacherAttendance(
    {
      date,
      lessonId: "lesson-one",
      expectedVersion: 1,
      submit: true,
      students,
    },
    context(),
    deps,
  );
  assert.equal(submitted.status, "SUBMITTED");
  assert.equal(submitted.version, 2);
  assert.equal(noticePublisher.events.length, 1);
  assert.equal(noticePublisher.events[0]?.type, "academics.attendance.submitted.v1");
  assert.deepEqual(noticePublisher.events[0]?.data, {
    recordId: submitted.id,
    day: date,
    campusId: submitted.campusId,
    academicYearId: submitted.academicYearId,
  });

  await assert.rejects(
    saveTeacherAttendance(
      { date, lessonId: "lesson-one", expectedVersion: 2, submit: false, students },
      context(),
      deps,
    ),
    /submitted attendance is locked/i,
  );
  assert.equal(noticePublisher.events.length, 1);
});

test("present-only attendance does not create an absence alert", async () => {
  const noticePublisher = new InMemoryEventPublisher();
  const deps = { ...(await dependencies()), noticePublisher };
  const roster = await getTeacherAttendanceWorkspace({ date }, context(), deps);
  const students = roster.students.map((s) => ({ studentId: s.studentId, status: "PRESENT" }));
  await saveTeacherAttendance(
    { date, lessonId: "lesson-one", submit: true, students },
    context(),
    deps,
  );
  assert.equal(noticePublisher.events.length, 0);
});

test("attendance repository never returns another tenant record", async () => {
  const deps = await dependencies();
  const roster = await getTeacherAttendanceWorkspace({ date }, context(), deps);
  const students = roster.students.map((item) => ({
    studentId: item.studentId,
    status: "PRESENT" as const,
  }));
  await saveTeacherAttendance(
    { date, lessonId: "lesson-one", submit: false, students },
    context(),
    deps,
  );
  assert.equal(
    await deps.repository.findByLesson("another-tenant", "employee-teacher", date, "lesson-one"),
    null,
  );
});

test("submitted attendance can only be corrected with permission, a reason, and the current version", async () => {
  const deps = await dependencies();
  const roster = await getTeacherAttendanceWorkspace({ date }, context(), deps);
  const submitted = await saveTeacherAttendance(
    {
      date,
      lessonId: "lesson-one",
      submit: true,
      students: roster.students.map((student) => ({
        studentId: student.studentId,
        status: "PRESENT" as const,
      })),
    },
    context(),
    deps,
  );

  const correction = {
    date,
    lessonId: "lesson-one",
    expectedVersion: submitted.version,
    reason: "Attendance was marked incorrectly",
    students: submitted.students.map((student, index) => ({
      studentId: student.studentId,
      status: index === 0 ? ("ABSENT" as const) : ("PRESENT" as const),
    })),
  };

  await assert.rejects(
    correctTeacherAttendance(correction, context(), deps),
    (error: unknown) => error instanceof Error && error.name === "ForbiddenError",
  );

  const corrected = await correctTeacherAttendance(
    correction,
    context(["academics.attendance.correct"]),
    deps,
  );
  assert.equal(corrected.status, "SUBMITTED");
  assert.equal(corrected.version, submitted.version + 1);
  assert.deepEqual(
    corrected.students.map((student) => student.status),
    ["ABSENT", "PRESENT"],
  );
  assert.deepEqual(corrected.correctionHistory?.[0], {
    versionFrom: submitted.version,
    versionTo: submitted.version + 1,
    reason: "Attendance was marked incorrectly",
    correctedBy: "cognito-teacher",
    correctedByEmail: "teacher@example.com",
    correctedAt: `${date}T10:00:00.000Z`,
    changes: [
      {
        studentId: submitted.students[0]!.studentId,
        studentName: "Aarav Sharma",
        fromStatus: "PRESENT",
        toStatus: "ABSENT",
      },
    ],
  });
  const updatedWorkspace = await getTeacherAttendanceWorkspace(
    { date, lessonId: "lesson-one" },
    context(["academics.attendance.correct"]),
    deps,
  );
  assert.equal(updatedWorkspace.canCorrect, true);
  assert.deepEqual(
    updatedWorkspace.students.map((student) => student.status),
    ["ABSENT", "PRESENT"],
  );
});

test("attendance correction requires a reason, current version, and an actual marked change", async () => {
  const deps = await dependencies();
  const roster = await getTeacherAttendanceWorkspace({ date }, context(), deps);
  const submitted = await saveTeacherAttendance(
    {
      date,
      lessonId: "lesson-one",
      submit: true,
      students: roster.students.map((student) => ({
        studentId: student.studentId,
        status: "PRESENT" as const,
      })),
    },
    context(),
    deps,
  );
  const permissionContext = context(["academics.attendance.correct"]);
  const rows = submitted.students.map((student) => ({
    studentId: student.studentId,
    status: "ABSENT" as const,
  }));
  const base = {
    date,
    lessonId: "lesson-one",
    expectedVersion: submitted.version,
    reason: "Correct attendance status",
    students: rows,
  };

  await assert.rejects(
    correctTeacherAttendance({ ...base, reason: " " }, permissionContext, deps),
    (error: unknown) => error instanceof Error && error.name === "ValidationError",
  );
  await assert.rejects(
    correctTeacherAttendance(
      { ...base, expectedVersion: submitted.version + 1 },
      permissionContext,
      deps,
    ),
    /attendance version is stale/i,
  );
  await assert.rejects(
    correctTeacherAttendance(
      {
        ...base,
        students: submitted.students.map((student) => ({
          studentId: student.studentId,
          status: student.status,
        })),
      },
      permissionContext,
      deps,
    ),
    (error: unknown) => error instanceof Error && error.name === "ValidationError",
  );
});

test("absent to present publishes one versioned correction after saving and rejects replay", async () => {
  const noticePublisher = new InMemoryEventPublisher();
  const deps = { ...(await dependencies()), noticePublisher };
  const roster = await getTeacherAttendanceWorkspace({ date }, context(), deps);
  const students = roster.students.map((s, i) => ({
    studentId: s.studentId,
    status: i === 0 ? "ABSENT" : "PRESENT",
  }));
  const saved = await saveTeacherAttendance(
    { date, lessonId: "lesson-one", submit: true, students },
    context(),
    deps,
  );
  const input = {
    date,
    lessonId: "lesson-one",
    expectedVersion: saved.version,
    reason: "Register verified",
    students: students.map((s) => ({ ...s, status: "PRESENT" })),
  };
  const ctx = context(["academics.attendance.correct"]);
  const result = await correctTeacherAttendance(input, ctx, deps);
  assert.equal(result.students[0]?.status, "PRESENT");
  assert.equal(result.correctionHistory?.[0]?.changes[0]?.fromStatus, "ABSENT");
  await assert.rejects(correctTeacherAttendance(input, ctx, deps), /stale/);
  assert.equal(noticePublisher.events.length, 2);
  assert.equal(noticePublisher.events[1]?.type, "academics.attendance.corrected.v1");
  assert.equal(
    (noticePublisher.events[1]?.data as { correctionVersion: number }).correctionVersion,
    result.version,
  );
});
