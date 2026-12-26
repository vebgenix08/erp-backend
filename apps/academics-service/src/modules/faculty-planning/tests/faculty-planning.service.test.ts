import assert from "node:assert/strict";
import test from "node:test";
import type { RequestContext } from "@school-erp/api";
import { ValidationError } from "@school-erp/errors";
import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";
import {
  addAcademicResponsibility,
  addTeacherEligibility,
  assignEmployeeCampus,
  assignOfferingTeacher,
  facultyWorkload,
  listFacultyRecords,
} from "../faculty-planning.service";
const ctx: RequestContext = {
  requestId: "request",
  path: "graphql",
  method: "POST",
  headers: {},
  query: {},
  params: {},
  body: {},
  tenantContext: { tenantId: "tenant", source: "jwt-claims", resolvedAt: new Date() },
  authContext: {
    source: "jwt-claims",
    authenticatedAt: new Date(),
    user: {
      id: "admin",
      source: "jwt-claims",
      permissions: ["academics.faculty-planning.manage", "academics.faculty-planning.read"],
    },
  },
};
test("faculty planning persists campus access, verified assignment and workload", async () => {
  const store = new InMemoryPlanningStore();
  await store.insert("curriculum_subjects", "tenant", {
    _id: "curriculum-subject",
    id: "curriculum-subject",
    tenantId: "tenant",
    subjectCatalogueId: "physics",
    status: "ACTIVE",
    version: 1,
  });
  await store.insert("subject_offerings", "tenant", {
    _id: "offering",
    id: "offering",
    tenantId: "tenant",
    campusId: "campus",
    curriculumSubjectId: "curriculum-subject",
    subjectComponentId: "component",
    requiredPeriodsPerWeek: 5,
    effectiveFrom: new Date("2026-06-01"),
    status: "ACTIVE",
    version: 1,
  });
  await store.insert("subject_components", "tenant", {
    _id: "component",
    id: "component",
    tenantId: "tenant",
    workloadMultiplier: 1.5,
    status: "ACTIVE",
    version: 1,
  });
  await assignEmployeeCampus(
    {
      employeeId: "teacher",
      campusId: "campus",
      assignmentType: "PRIMARY",
      availableForTeaching: true,
      effectiveFrom: "2026-06-01",
    },
    ctx,
    { store },
  );
  await addTeacherEligibility(
    { employeeId: "teacher", subjectCatalogueId: "physics", effectiveFrom: "2026-06-01" },
    ctx,
    { store },
  );
  const assignment = await assignOfferingTeacher(
    {
      subjectOfferingId: "offering",
      employeeId: "teacher",
      assignmentRole: "PRIMARY",
      effectiveFrom: "2026-06-01",
    },
    ctx,
    { store },
  );
  const workload = await facultyWorkload("teacher", ctx, { store });
  assert.equal(assignment.eligibilityStatus, "VERIFIED");
  assert.equal(workload.contactPeriods, 5);
  assert.equal(workload.weightedUnits, 7.5);
});
test("teacher assignment listing can be scoped to a batch of subject offerings", async () => {
  const store = new InMemoryPlanningStore();
  await store.insert("teaching_assignments_v2", "tenant", {
    _id: "assignment-one",
    id: "assignment-one",
    tenantId: "tenant",
    subjectOfferingId: "offering-one",
    employeeId: "teacher-one",
    assignmentRole: "PRIMARY",
    eligibilityStatus: "NOT_REQUIRED",
    status: "ACTIVE",
    version: 1,
  });
  await store.insert("teaching_assignments_v2", "tenant", {
    _id: "assignment-two",
    id: "assignment-two",
    tenantId: "tenant",
    subjectOfferingId: "offering-two",
    employeeId: "teacher-two",
    assignmentRole: "PRIMARY",
    eligibilityStatus: "NOT_REQUIRED",
    status: "ACTIVE",
    version: 1,
  });

  await store.insert("subject_offerings", "tenant", {
    id: "offering-two",
    _id: "offering-two",
    tenantId: "tenant",
    campusId: "north",
    academicYearId: "current",
  });
  for (const [campusId, count] of [
    ["north", 1],
    ["south", 0],
  ] as const) {
    const scoped = await listFacultyRecords(
      "teaching_assignments_v2",
      { campusId, academicYearId: "current", subjectOfferingIds: ["offering-two"] },
      ctx,
      { store },
    );
    assert.equal(scoped.length, count);
  }
  const assignments = await listFacultyRecords(
    "teaching_assignments_v2",
    { subjectOfferingIds: ["offering-two"] },
    ctx,
    { store },
  );

  assert.deepEqual(
    assignments.map((assignment) => assignment.id),
    ["assignment-two"],
  );
});
test("registered teachers can be assigned without a separate qualification reference", async () => {
  const store = new InMemoryPlanningStore();
  await store.insert("curriculum_subjects", "tenant", {
    _id: "mathematics-plan",
    id: "mathematics-plan",
    tenantId: "tenant",
    subjectCatalogueId: "mathematics",
    status: "ACTIVE",
    version: 1,
  });
  await store.insert("subject_offerings", "tenant", {
    _id: "mathematics-offering",
    id: "mathematics-offering",
    tenantId: "tenant",
    campusId: "campus",
    curriculumSubjectId: "mathematics-plan",
    effectiveFrom: new Date("2026-06-01"),
    status: "ACTIVE",
    version: 1,
  });
  await assignEmployeeCampus(
    {
      employeeId: "teacher",
      campusId: "campus",
      assignmentType: "PRIMARY",
      availableForTeaching: true,
      effectiveFrom: "2026-06-01",
    },
    ctx,
    { store },
  );
  await addTeacherEligibility(
    { employeeId: "teacher", subjectCatalogueId: "physics", effectiveFrom: "2026-06-01" },
    ctx,
    { store },
  );
  const assignment = await assignOfferingTeacher(
    {
      subjectOfferingId: "mathematics-offering",
      employeeId: "teacher",
      assignmentRole: "PRIMARY",
      effectiveFrom: "2026-06-01",
    },
    ctx,
    { store },
  );
  assert.equal(assignment.eligibilityStatus, "NOT_REQUIRED");
});
test("replacing a primary teacher closes the previous assignment without deleting history", async () => {
  const store = new InMemoryPlanningStore();
  await store.insert("curriculum_subjects", "tenant", {
    _id: "subject",
    id: "subject",
    tenantId: "tenant",
    subjectCatalogueId: "mathematics",
    status: "ACTIVE",
    version: 1,
  });
  await store.insert("subject_offerings", "tenant", {
    _id: "offering",
    id: "offering",
    tenantId: "tenant",
    campusId: "campus",
    curriculumSubjectId: "subject",
    effectiveFrom: new Date("2026-06-01"),
    status: "ACTIVE",
    version: 1,
  });
  for (const employeeId of ["teacher-one", "teacher-two"]) {
    await assignEmployeeCampus(
      {
        employeeId,
        campusId: "campus",
        assignmentType: "TEACHING",
        availableForTeaching: true,
        effectiveFrom: "2026-06-01",
      },
      ctx,
      { store },
    );
  }
  const first = await assignOfferingTeacher(
    {
      subjectOfferingId: "offering",
      employeeId: "teacher-one",
      assignmentRole: "PRIMARY",
      effectiveFrom: "2026-06-01",
      eligibilityOverrideReason: "Approved assignment",
    },
    ctx,
    { store },
  );
  await store.insert("timetable_versions", "tenant", {
    _id: "draft",
    id: "draft",
    tenantId: "tenant",
    status: "DRAFT",
    version: 1,
  });
  await store.insert("timetable_versions", "tenant", {
    _id: "published",
    id: "published",
    tenantId: "tenant",
    status: "PUBLISHED",
    version: 1,
  });
  await store.insert("timetable_entries", "tenant", {
    _id: "draft-entry",
    id: "draft-entry",
    tenantId: "tenant",
    timetableVersionId: "draft",
    subjectOfferingId: "offering",
    teachingAssignmentIds: [first.id],
    status: "ACTIVE",
    version: 1,
  });
  await store.insert("timetable_entries", "tenant", {
    _id: "published-entry",
    id: "published-entry",
    tenantId: "tenant",
    timetableVersionId: "published",
    subjectOfferingId: "offering",
    teachingAssignmentIds: [first.id],
    status: "ACTIVE",
    version: 1,
  });
  const second = await assignOfferingTeacher(
    {
      subjectOfferingId: "offering",
      employeeId: "teacher-two",
      assignmentRole: "PRIMARY",
      effectiveFrom: "2026-06-01",
      eligibilityOverrideReason: "Approved replacement",
      replaceExistingPrimary: true,
    },
    ctx,
    { store },
  );
  assert.equal(
    (await store.get("teaching_assignments_v2", "tenant", String(first.id)))?.status,
    "ENDED",
  );
  assert.equal(second.status, "ACTIVE");
  assert.equal(second.employeeId, "teacher-two");
  assert.deepEqual(
    (await store.get("timetable_entries", "tenant", "draft-entry"))?.teachingAssignmentIds,
    [second.id],
  );
  assert.deepEqual(
    (await store.get("timetable_entries", "tenant", "published-entry"))?.teachingAssignmentIds,
    [first.id],
  );
});
test("replacing a class teacher preserves responsibility history", async () => {
  const store = new InMemoryPlanningStore();
  const first = await addAcademicResponsibility(
    {
      employeeId: "teacher-one",
      academicYearId: "year",
      campusId: "campus",
      academicLevelId: "class",
      sectionId: "section-a",
      responsibilityType: "CLASS_TEACHER",
      effectiveFrom: "2026-06-01",
    },
    ctx,
    { store },
  );
  const second = await addAcademicResponsibility(
    {
      employeeId: "teacher-two",
      academicYearId: "year",
      campusId: "campus",
      academicLevelId: "class",
      sectionId: "section-a",
      responsibilityType: "CLASS_TEACHER",
      effectiveFrom: "2026-08-01",
      replaceExisting: true,
    },
    ctx,
    { store },
  );
  assert.equal(
    (await store.get("academic_responsibilities", "tenant", String(first.id)))?.status,
    "INACTIVE",
  );
  assert.equal(second.status, "ACTIVE");
  assert.equal(second.employeeId, "teacher-two");
});
test("program responsibilities require an existing program in the selected campus", async () => {
  const store = new InMemoryPlanningStore();
  await store.insert("academics_programs", "tenant", {
    _id: "program-primary",
    id: "program-primary",
    tenantId: "tenant",
    campusId: "campus-north",
    academicUnitId: "unit-primary",
    name: "Primary School",
    status: "ACTIVE",
    version: 1,
  });

  const assignment = await addAcademicResponsibility(
    {
      employeeId: "hod",
      academicYearId: "year-2026",
      campusId: "campus-north",
      academicUnitId: "unit-primary",
      programId: "program-primary",
      responsibilityType: "HOD",
      effectiveFrom: "2026-06-01",
      effectiveUntil: "2026-12-10T18:29:59.999Z",
    },
    ctx,
    { store },
  );

  assert.equal(assignment.campusId, "campus-north");
  assert.equal(assignment.programId, "program-primary");
  assert.equal(assignment.responsibilityType, "HOD");
  await assert.rejects(
    addAcademicResponsibility(
      {
        employeeId: "hod",
        academicYearId: "year-2026",
        campusId: "campus-main",
        programId: "program-primary",
        responsibilityType: "HOD",
        effectiveFrom: "2026-06-01",
      },
      ctx,
      { store },
    ),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some(
        (field) =>
          field.field === "campusId" && field.message.includes("does not belong to this campus"),
      ),
  );
  await assert.rejects(
    addAcademicResponsibility(
      {
        employeeId: "hod",
        academicYearId: "year-2026",
        campusId: "campus-north",
        responsibilityType: "HOD",
        effectiveFrom: "2026-06-01",
      },
      ctx,
      { store },
    ),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some(
        (field) => field.field === "programId" && field.message.includes("required"),
      ),
  );
});
test("prevents a teacher from holding overlapping class teacher assignments in different sections", async () => {
  const store = new InMemoryPlanningStore();
  await addAcademicResponsibility(
    {
      employeeId: "teacher-one",
      academicYearId: "year",
      campusId: "campus",
      academicLevelId: "class-a",
      sectionId: "section-a",
      responsibilityType: "CLASS_TEACHER",
      effectiveFrom: "2026-06-01",
    },
    ctx,
    { store },
  );
  await assert.rejects(
    addAcademicResponsibility(
      {
        employeeId: "teacher-one",
        academicYearId: "year",
        campusId: "campus",
        academicLevelId: "class-b",
        sectionId: "section-b",
        responsibilityType: "CLASS_TEACHER",
        effectiveFrom: "2026-08-01",
        replaceExisting: true,
      },
      ctx,
      { store },
    ),
    /already assigned as class teacher to another class or section/,
  );
});
