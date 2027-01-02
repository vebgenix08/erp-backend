import assert from "node:assert/strict";
import test from "node:test";
import type { RequestContext } from "@school-erp/api";
import {
  InMemoryPlanningStore,
  type PlanningCollection,
} from "../../planning-store/planning-store.repository";
import { getTeacherWorkloadWorkspace } from "../teacher-workload.service";

const adminContext = (tenantId = "tenant-one"): RequestContext => ({
  requestId: "request",
  path: "graphql",
  method: "POST",
  headers: {},
  query: {},
  params: {},
  body: {},
  tenantContext: { tenantId, source: "jwt-claims", resolvedAt: new Date() },
  authContext: {
    source: "jwt-claims",
    authenticatedAt: new Date(),
    user: {
      id: "admin",
      source: "jwt-claims",
      permissions: ["academics.faculty-planning.read", "academics.timetable.read"],
    },
  },
});

const record = (id: string, values: Record<string, unknown> = {}) => ({
  _id: id,
  id,
  tenantId: "tenant-one",
  status: "ACTIVE",
  version: 1,
  createdAt: new Date("2026-06-01T00:00:00.000Z"),
  updatedAt: new Date("2026-06-01T00:00:00.000Z"),
  ...values,
});

async function seedWorkspace() {
  const store = new InMemoryPlanningStore();
  const seed = (collection: PlanningCollection, id: string, values: Record<string, unknown> = {}) =>
    store.insert(collection, "tenant-one", record(id, values));
  await seed("identity_employees", "teacher-one", {
    employeeCode: "EMP-001",
    fullName: "Ananya Rao",
    staffCategory: "TEACHING",
    staffType: "TEACHER",
    designation: "Mathematics Teacher",
    department: "Mathematics",
    primaryCampusId: "campus-main",
    campusIds: ["campus-main", "campus-east"],
    userId: "teacher-user",
  });
  await seed("settings_academic_years", "year-2026", {
    name: "2026 - 2027",
    startDate: "2026-06-01T00:00:00.000Z",
    endDate: "2027-03-31T00:00:00.000Z",
  });
  await seed("settings_campuses", "campus-main", { name: "Vijayanagara Campus" });
  await seed("settings_campuses", "campus-east", { name: "Ramanagara Campus" });
  await seed("academics_programs", "program-school", { name: "School" });
  await seed("academics_classes", "class-nine", {
    name: "Class 9",
    programId: "program-school",
    campusId: "campus-main",
  });
  await seed("academics_classes", "class-ten", {
    name: "Class 10",
    programId: "program-school",
    campusId: "campus-east",
  });
  await seed("academics_sections", "section-a", {
    name: "Section A",
    classId: "class-nine",
    programId: "program-school",
    campusId: "campus-main",
  });
  await seed("academics_sections", "section-b", {
    name: "Section B",
    classId: "class-ten",
    programId: "program-school",
    campusId: "campus-east",
  });
  await seed("subject_catalogue", "mathematics", { name: "Mathematics" });
  await seed("subject_catalogue", "science", { name: "Science Practical" });
  await seed("curriculum_subjects", "curriculum-mathematics", {
    subjectCatalogueId: "mathematics",
  });
  await seed("curriculum_subjects", "curriculum-science", { subjectCatalogueId: "science" });
  await seed("subject_components", "component-theory", {
    curriculumSubjectId: "curriculum-mathematics",
    componentType: "THEORY",
    workloadMultiplier: 1,
  });
  await seed("subject_components", "component-practical", {
    curriculumSubjectId: "curriculum-science",
    componentType: "PRACTICAL",
    workloadMultiplier: 1.5,
  });
  await seed("subject_offerings", "offering-nine", {
    academicYearId: "year-2026",
    campusId: "campus-main",
    sectionId: "section-a",
    subjectComponentId: "component-theory",
    subjectName: "Mathematics",
    requiredPeriodsPerWeek: 3,
  });
  await seed("subject_offerings", "offering-ten", {
    academicYearId: "year-2026",
    campusId: "campus-east",
    sectionId: "section-b",
    subjectComponentId: "component-practical",
    subjectName: "Science Practical",
    requiredPeriodsPerWeek: 2,
  });
  await seed("teaching_assignments_v2", "assignment-nine", {
    employeeId: "teacher-one",
    subjectOfferingId: "offering-nine",
    assignmentRole: "PRIMARY",
    effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
  });
  await seed("teaching_assignments_v2", "assignment-ten", {
    employeeId: "teacher-one",
    subjectOfferingId: "offering-ten",
    assignmentRole: "PRACTICAL_INSTRUCTOR",
    effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
  });
  await seed("employee_campus_assignments", "access-main", {
    employeeId: "teacher-one",
    campusId: "campus-main",
    availableForTeaching: true,
    effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
  });
  await seed("employee_campus_assignments", "access-east", {
    employeeId: "teacher-one",
    campusId: "campus-east",
    availableForTeaching: true,
    effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
  });
  await seed("timetable_period_sets", "period-set-main", {
    campusId: "campus-main",
    academicYearId: "year-2026",
    applicableDays: ["MONDAY", "TUESDAY"],
  });
  await seed("timetable_period_sets", "period-set-east", {
    campusId: "campus-east",
    academicYearId: "year-2026",
    applicableDays: ["TUESDAY"],
  });
  await seed("timetable_period_slots", "main-one", {
    periodSetId: "period-set-main",
    sequence: 1,
    label: "Period 1",
    startTime: "08:00",
    endTime: "09:00",
    slotType: "TEACHING",
    countsForTeachingWorkload: true,
  });
  await seed("timetable_period_slots", "main-two", {
    periodSetId: "period-set-main",
    sequence: 2,
    label: "Period 2",
    startTime: "09:00",
    endTime: "10:00",
    slotType: "TEACHING",
    countsForTeachingWorkload: true,
  });
  await seed("timetable_period_slots", "east-one", {
    periodSetId: "period-set-east",
    sequence: 1,
    label: "Period 1",
    startTime: "10:00",
    endTime: "11:00",
    slotType: "TEACHING",
    countsForTeachingWorkload: true,
  });
  await seed("timetable_period_slots", "east-two", {
    periodSetId: "period-set-east",
    sequence: 2,
    label: "Period 2",
    startTime: "11:00",
    endTime: "12:00",
    slotType: "TEACHING",
    countsForTeachingWorkload: true,
  });
  await seed("timetable_versions", "published-nine", {
    academicYearId: "year-2026",
    campusId: "campus-main",
    scopeType: "ACADEMIC_LEVEL",
    academicLevelId: "class-nine",
    programId: "program-school",
    periodSetId: "period-set-main",
    name: "Class 9 Timetable",
    versionNumber: 1,
    status: "PUBLISHED",
  });
  await seed("timetable_versions", "published-ten", {
    academicYearId: "year-2026",
    campusId: "campus-east",
    scopeType: "ACADEMIC_LEVEL",
    academicLevelId: "class-ten",
    programId: "program-school",
    periodSetId: "period-set-east",
    name: "Class 10 Timetable",
    versionNumber: 1,
    status: "PUBLISHED",
  });
  await seed("timetable_entries", "lesson-nine-one", {
    timetableVersionId: "published-nine",
    dayOfWeek: "MONDAY",
    periodSlotIds: ["main-one"],
    subjectOfferingId: "offering-nine",
    sectionId: "section-a",
    teachingAssignmentIds: ["assignment-nine"],
    entryType: "REGULAR",
  });
  await seed("timetable_entries", "lesson-nine-two", {
    timetableVersionId: "published-nine",
    dayOfWeek: "MONDAY",
    periodSlotIds: ["main-two"],
    subjectOfferingId: "offering-nine",
    sectionId: "section-a",
    teachingAssignmentIds: ["assignment-nine"],
    entryType: "REGULAR",
  });
  await seed("timetable_entries", "lesson-ten-practical", {
    timetableVersionId: "published-ten",
    dayOfWeek: "TUESDAY",
    periodSlotIds: ["east-one", "east-two"],
    subjectOfferingId: "offering-ten",
    sectionId: "section-b",
    teachingAssignmentIds: ["assignment-ten"],
    entryType: "PRACTICAL",
  });
  await seed("teacher_workload_policies", "default-policy", {
    scopeType: "DEFAULT",
    maximumContactPeriodsPerWeek: 3,
    maximumPeriodsPerDay: 1,
    maximumConsecutivePeriods: 1,
    componentMultipliers: { THEORY: 1, PRACTICAL: 1.5 },
    effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
  });
  await seed("teacher_availability", "blocked-monday", {
    employeeId: "teacher-one",
    academicYearId: "year-2026",
    campusId: "campus-main",
    dayOfWeek: "MONDAY",
    startTime: "08:00",
    endTime: "09:00",
    availabilityType: "BLOCKED",
    effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
  });
  await seed("teacher_availability", "preferred-tuesday", {
    employeeId: "teacher-one",
    academicYearId: "year-2026",
    campusId: "campus-east",
    dayOfWeek: "TUESDAY",
    startTime: "10:00",
    endTime: "12:00",
    availabilityType: "PREFERRED",
    effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
  });
  await seed("academic_responsibilities", "class-teacher", {
    employeeId: "teacher-one",
    academicYearId: "year-2026",
    campusId: "campus-main",
    academicLevelId: "class-nine",
    sectionId: "section-a",
    responsibilityType: "CLASS_TEACHER",
    effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
  });
  return { store, seed };
}

test("workspace consolidates multiple classes, sections and campuses and keeps responsibilities separate", async () => {
  const { store } = await seedWorkspace();
  const result = await getTeacherWorkloadWorkspace(
    {
      teacherId: "teacher-one",
      academicYearId: "year-2026",
      weekStartDate: "2026-08-03T00:00:00.000Z",
    },
    adminContext(),
    { store },
  );
  assert.equal(result.assignments.length, 2);
  assert.equal(result.campusBreakdown.length, 2);
  assert.equal(result.summary.requiredPeriods, 5);
  assert.equal(result.summary.scheduledPeriods, 4);
  assert.equal(result.summary.unscheduledPeriods, 1);
  assert.equal(result.summary.teachingSessions, 3);
  assert.equal(
    result.timetableEntries.find((item) => item.id === "lesson-ten-practical")?.periodCount,
    2,
  );
  assert.equal(
    result.assignments.find((item) => item.id === "assignment-nine")?.subjectName,
    "Mathematics",
  );
  assert.equal(result.responsibilities[0]?.responsibilityType, "CLASS_TEACHER");
  assert.equal(
    result.summary.requiredPeriods,
    result.assignments.reduce((sum, item) => sum + item.requiredPeriods, 0),
  );
});

test("workspace fetches only the teacher's lessons and current cover, without another teacher's cancellations", async () => {
  const { store, seed } = await seedWorkspace();
  for (const id of ["cover", "unrelated", "future"]) {
    await seed("timetable_entries", id, {
      timetableVersionId: "published-nine",
      teachingAssignmentIds: ["another-assignment"],
      periodSlotIds: ["main-one"],
      subjectOfferingId: "offering-nine",
      sectionId: "section-a",
      dayOfWeek: "WEDNESDAY",
    });
    await seed("timetable_temporary_overrides", "change-" + id, {
      date: id === "future" ? "2026-09-02" : "2026-08-05",
      action: id === "unrelated" ? "CANCEL" : "SUBSTITUTE",
      replacementEmployeeId: id === "unrelated" ? undefined : "teacher-one",
      sourceTimetableEntryId: id,
    });
  }
  const read = store.list.bind(store);
  const fetched: string[] = [];
  store.list = async (collection, tenant, filter) => {
    const rows = await read(collection, tenant, filter);
    if (collection === "timetable_entries") fetched.push(...rows.map((item) => item.id));
    return rows;
  };
  const result = await getTeacherWorkloadWorkspace(
    { teacherId: "teacher-one", academicYearId: "year-2026", weekStartDate: "2026-08-03" },
    adminContext(),
    { store },
  );
  assert.deepEqual(fetched.sort(), [
    "cover",
    "lesson-nine-one",
    "lesson-nine-two",
    "lesson-ten-practical",
  ]);
  assert.equal(result.summary.substitutionPeriods, 1);
  assert.equal(result.summary.cancelledPeriods, 0);
});

test("workspace keeps teaching assignments without reading or returning timetable data when access is absent", async () => {
  const { store } = await seedWorkspace();
  const queriedCollections: PlanningCollection[] = [];
  const list = store.list.bind(store);
  store.list = async (collection, tenantId, filter) => {
    queriedCollections.push(collection);
    return list(collection, tenantId, filter);
  };
  const context = adminContext();
  context.authContext!.user!.permissions = ["academics.teacher-workload.read"];

  const result = await getTeacherWorkloadWorkspace(
    { teacherId: "teacher-one", academicYearId: "year-2026", weekStartDate: "2026-08-03" },
    context,
    { store },
  );

  assert.equal(result.timetableAvailable, false);
  assert.equal(result.assignments.length, 2);
  assert.ok(result.assignments.every((item) => item.status === "UNAVAILABLE"));
  assert.deepEqual(result.selectedVersions, []);
  assert.deepEqual(result.timetableEntries, []);
  assert.deepEqual(result.availabilityExceptions, []);
  assert.deepEqual(result.issues, []);
  assert.equal(result.summary.scheduledPeriods, 0);
  assert.equal(result.summary.maximumWeeklyPeriods, 0);
  assert.equal(result.policy.inheritedFrom, "Unavailable");
  for (const collection of [
    "timetable_versions",
    "teacher_workload_policies",
    "teacher_availability",
    "timetable_entries",
    "timetable_temporary_overrides",
    "timetable_period_slots",
    "campus_travel_rules",
  ] as const) {
    assert.equal(queriedCollections.includes(collection), false, `${collection} must not be read`);
  }
});

test("workspace excludes teaching assignments outside the selected week", async () => {
  const { store, seed } = await seedWorkspace();
  await seed("teaching_assignments_v2", "expired-assignment", {
    employeeId: "teacher-one",
    subjectOfferingId: "offering-nine",
    assignmentRole: "CO_TEACHER",
    effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
    effectiveUntil: new Date("2026-07-31T23:59:59.999Z"),
  });

  const result = await getTeacherWorkloadWorkspace(
    { teacherId: "teacher-one", academicYearId: "year-2026", weekStartDate: "2026-08-03" },
    adminContext(),
    { store },
  );

  assert.equal(result.assignments.length, 2);
  assert.equal(
    result.assignments.some((item) => item.id === "expired-assignment"),
    false,
  );
});

test("workspace reports weekly, daily, consecutive and blocked-availability issues while preferred time remains soft", async () => {
  const { store } = await seedWorkspace();
  const result = await getTeacherWorkloadWorkspace(
    { teacherId: "teacher-one", academicYearId: "year-2026", weekStartDate: "2026-08-03" },
    adminContext(),
    { store },
  );
  const codes = new Set(result.issues.map((item) => item.code));
  assert.ok(codes.has("REQUIRED_PERIODS_UNSCHEDULED"));
  assert.ok(codes.has("WEEKLY_WORKLOAD_EXCEEDED"));
  assert.ok(codes.has("DAILY_WORKLOAD_EXCEEDED"));
  assert.ok(codes.has("CONSECUTIVE_PERIODS_EXCEEDED"));
  assert.ok(codes.has("BLOCKED_AVAILABILITY"));
  assert.equal(
    result.issues.some((item) => item.reason.includes("preferred")),
    false,
  );
});

test("selected-week substitutions add workload and cancellations remove workload without changing required assignment periods", async () => {
  const { store, seed } = await seedWorkspace();
  await seed("teaching_assignments_v2", "other-assignment", {
    employeeId: "teacher-two",
    subjectOfferingId: "offering-nine",
    assignmentRole: "CO_TEACHER",
    effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
  });
  await seed("timetable_entries", "other-lesson", {
    timetableVersionId: "published-nine",
    dayOfWeek: "WEDNESDAY",
    periodSlotIds: ["main-one"],
    subjectOfferingId: "offering-nine",
    sectionId: "section-a",
    teachingAssignmentIds: ["other-assignment"],
    entryType: "REGULAR",
  });
  await seed("timetable_temporary_overrides", "cancel-one", {
    academicYearId: "year-2026",
    date: "2026-08-03",
    action: "CANCEL",
    timetableEntryId: "lesson-nine-two",
  });
  await seed("timetable_temporary_overrides", "substitute-one", {
    academicYearId: "year-2026",
    date: "2026-08-05",
    action: "SUBSTITUTE",
    timetableEntryId: "other-lesson",
    substituteEmployeeId: "teacher-one",
  });
  const result = await getTeacherWorkloadWorkspace(
    { teacherId: "teacher-one", academicYearId: "year-2026", weekStartDate: "2026-08-03" },
    adminContext(),
    { store },
  );
  assert.equal(result.summary.requiredPeriods, 5);
  assert.equal(result.summary.cancelledPeriods, 1);
  assert.equal(result.summary.substitutionPeriods, 1);
  assert.equal(result.summary.actualWeeklyPeriods, result.summary.permanentPeriods);
  assert.ok(result.timetableEntries.some((item) => item.state === "CANCELLED"));
  assert.ok(result.timetableEntries.some((item) => item.state === "SUBSTITUTION"));
});

test("workspace detects same-time and cross-campus travel conflicts", async () => {
  const { store, seed } = await seedWorkspace();
  await seed("timetable_entries", "east-overlap", {
    timetableVersionId: "published-ten",
    dayOfWeek: "MONDAY",
    periodSlotIds: ["east-one"],
    subjectOfferingId: "offering-ten",
    sectionId: "section-b",
    teachingAssignmentIds: ["assignment-ten"],
    entryType: "REGULAR",
  });
  await seed("campus_travel_rules", "travel-rule", {
    sourceCampusId: "campus-main",
    targetCampusId: "campus-east",
    minimumTravelMinutes: 90,
  });
  const result = await getTeacherWorkloadWorkspace(
    { teacherId: "teacher-one", academicYearId: "year-2026", weekStartDate: "2026-08-03" },
    adminContext(),
    { store },
  );
  assert.ok(result.issues.some((item) => item.code === "CROSS_CAMPUS_TRAVEL"));
});

test("latest draft preview replaces the published version only for the matching timetable scope", async () => {
  const { store, seed } = await seedWorkspace();
  await seed("timetable_versions", "draft-nine", {
    academicYearId: "year-2026",
    campusId: "campus-main",
    scopeType: "ACADEMIC_LEVEL",
    academicLevelId: "class-nine",
    programId: "program-school",
    periodSetId: "period-set-main",
    name: "Class 9 Draft",
    versionNumber: 2,
    status: "DRAFT",
  });
  await seed("timetable_entries", "draft-lesson", {
    timetableVersionId: "draft-nine",
    dayOfWeek: "FRIDAY",
    periodSlotIds: ["main-one"],
    subjectOfferingId: "offering-nine",
    sectionId: "section-a",
    teachingAssignmentIds: ["assignment-nine"],
    entryType: "REGULAR",
  });
  const published = await getTeacherWorkloadWorkspace(
    { teacherId: "teacher-one", academicYearId: "year-2026", viewMode: "PUBLISHED" },
    adminContext(),
    { store },
  );
  const draft = await getTeacherWorkloadWorkspace(
    { teacherId: "teacher-one", academicYearId: "year-2026", viewMode: "LATEST_DRAFT" },
    adminContext(),
    { store },
  );
  assert.ok(published.selectedVersions.some((item) => item.id === "published-nine"));
  assert.ok(
    draft.selectedVersions.some((item) => item.id === "draft-nine" && item.status === "DRAFT"),
  );
  assert.ok(draft.selectedVersions.some((item) => item.id === "published-ten"));
});

test("workspace enforces permission and tenant isolation", async () => {
  const { store } = await seedWorkspace();
  const denied = adminContext();
  denied.authContext!.user!.permissions = [];
  await assert.rejects(
    getTeacherWorkloadWorkspace({ teacherId: "teacher-one", academicYearId: "year-2026" }, denied, {
      store,
    }),
    /permission/,
  );
  await assert.rejects(
    getTeacherWorkloadWorkspace(
      { teacherId: "teacher-one", academicYearId: "year-2026" },
      adminContext("tenant-two"),
      { store },
    ),
    /not found/,
  );
});

test("non-teaching institutional leaders can open their own profile without teaching or timetable data", async () => {
  const { store } = await seedWorkspace();
  await store.insert(
    "identity_employees",
    "tenant-one",
    record("leader", {
      userId: "leader-user",
      fullName: "Meera Iyer",
      staffCategory: "NON_TEACHING",
      primaryCampusId: "campus-main",
      campusIds: ["campus-main"],
    }),
  );
  const context = adminContext();
  const user = context.authContext!.user!;
  user.id = "leader-user";
  for (const role of ["DEAN", "PRINCIPAL", "VICE_PRINCIPAL"] as const) {
    user.role = role;
    const result = await getTeacherWorkloadWorkspace({}, context, { store });
    assert.equal(result.teacher.fullName, "Meera Iyer");
    assert.equal(result.academicYear.id, "year-2026");
    assert.deepEqual(result.teacher.campusIds, ["campus-main"]);
    assert.equal(result.timetableAvailable, false);
    assert.deepEqual(result.selectedVersions, []);
    assert.deepEqual(result.timetableEntries, []);
    assert.deepEqual(result.assignments, []);
    assert.deepEqual(result.responsibilities, []);
  }
  const deny = (input: Record<string, string>) =>
    assert.rejects(getTeacherWorkloadWorkspace(input, context, { store }), /validation failed/i);
  await deny({ teacherId: "leader" });
  user.role = "TEACHER";
  await deny({});
  user.role = "DEAN";
  user.permissions = [];
  await deny({});
});

test("academic leadership can inspect another teacher workload", async () => {
  const { store } = await seedWorkspace();
  const hod = adminContext();
  hod.authContext!.user!.permissions = ["academics.timetable.read"];
  hod.authContext!.user!.role = "HOD";

  const result = await getTeacherWorkloadWorkspace(
    { teacherId: "teacher-one", academicYearId: "year-2026", weekStartDate: "2026-08-03" },
    hod,
    { store },
  );

  assert.equal(result.teacher.id, "teacher-one");
  assert.equal(result.summary.maximumWeeklyPeriods, 3);
});

test("workspace resolves the authenticated employee without accepting a browser-supplied teacher id", async () => {
  const { store } = await seedWorkspace();
  const ownContext = adminContext();
  ownContext.authContext!.user!.id = "teacher-user";
  ownContext.authContext!.user!.permissions = [];

  const result = await getTeacherWorkloadWorkspace({ weekStartDate: "2026-08-03" }, ownContext, {
    store,
  });

  assert.equal(result.teacher.id, "teacher-one");
  assert.equal(result.teacher.fullName, "Ananya Rao");
});
