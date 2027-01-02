import assert from "node:assert/strict";
import test from "node:test";
import type { StudentRepository } from "../../students/students.repository";
import type { ClassRepository } from "../../classes/classes.repository";
import type { ProgramRepository } from "../../programs/programs.repository";
import type { SectionRepository } from "../../sections/sections.repository";
import type { PlanningStore } from "../../planning-store/planning-store.repository";
import { InMemoryTeacherEngagementRepository } from "../../teacher-engagement/teacher-engagement.repository";
import {
  getPortalSemesterAttendance,
  getStudentPortalContext,
  submitPracticeResponse,
} from "../student-portal.service";

function dependencies(options: { sectionId?: string } = {}) {
  const requested: Array<{
    collection: string;
    tenantId: string;
    filter: Record<string, unknown>;
  }> = [];
  const record = {
    student: {
      id: "student-1",
      tenantId: "tenant-1",
      admissionApplicationId: "application-1",
      admissionNumber: "ADM/2026-27/000001",
      registrationNumber: "REG/2026-27/000001",
      name: "Aarav Rao",
      dateOfBirth: new Date("2012-03-14T00:00:00.000Z"),
      gender: "MALE" as const,
      phone: "9000000000",
      email: "aarav@example.test",
      address: "Main Road",
      guardian: { name: "Meera Rao", phone: "9111111111", relation: "Mother" },
      status: "ACTIVE" as const,
      createdBy: "admin",
      createdAt: new Date("2026-06-01T00:00:00.000Z"),
      updatedAt: new Date("2026-06-01T00:00:00.000Z"),
    },
    enrollment: {
      id: "enrollment-1",
      tenantId: "tenant-1",
      studentId: "student-1",
      campusId: "campus-1",
      academicYearId: "year-1",
      programId: "program-1",
      classId: "class-1",
      ...(options.sectionId ? { sectionId: options.sectionId } : {}),
      rollNumber: "12",
      status: "ACTIVE" as const,
      enrolledAt: new Date("2026-06-01T00:00:00.000Z"),
      createdBy: "admin",
      createdAt: new Date("2026-06-01T00:00:00.000Z"),
      updatedAt: new Date("2026-06-01T00:00:00.000Z"),
    },
  };
  return {
    requested,
    record,
    dependencies: {
      students: {
        getById: async (tenantId: string, studentId: string) => {
          assert.equal(tenantId, "tenant-1");
          assert.equal(studentId, "student-1");
          return record;
        },
      } as unknown as StudentRepository,
      classes: {
        getById: async () => ({ name: "Grade 7" }),
      } as unknown as ClassRepository,
      sections: {
        getById: async () => ({ name: "Section B" }),
      } as unknown as SectionRepository,
      programs: {
        getById: async () => ({ name: "Secondary School", academicUnitId: "unit-school" }),
      } as unknown as ProgramRepository,
      store: {
        list: async (collection: string, tenantId: string, filter: Record<string, unknown>) => {
          requested.push({ collection, tenantId, filter });
          if (collection !== "attendance_sessions") return [];
          return [
            {
              _id: "session-present",
              startTime: "09:00",
              endTime: "09:45",
              correctionHistory: [{ changes: [{ studentId: "student-1" }] }],
              id: "session-present",
              tenantId,
              date: "2026-11-24",
              subjectName: "Mathematics",
              status: "SUBMITTED",
              students: [{ studentId: "student-1", status: "PRESENT" }],
            },
            {
              _id: "session-absent",
              id: "session-absent",
              tenantId,
              date: "2026-11-23",
              subjectName: "Science",
              status: "SUBMITTED",
              students: [{ studentId: "student-1", status: "ABSENT" }],
            },
          ];
        },
      } as unknown as PlanningStore,
    },
  };
}

test("prior semester attendance is limited to linked placements and term dates", async () => {
  const { record, dependencies: deps } = dependencies();
  const degree = {
    batchId: "a",
    semesterId: "second",
    semesterNumber: 2,
    studyYear: 1,
    batchName: "2026-2030",
    startDate: "2026-11-24",
    endDate: "2027-05-01",
  };
  Object.assign(record.enrollment, { degree });
  const first = {
    ...record.enrollment,
    status: "COMPLETED",
    degree: {
      ...degree,
      semesterId: "one",
      semesterNumber: 1,
      startDate: "2026-06-01",
      endDate: "2026-11-23",
    },
  };
  Object.assign(deps.students, {
    degreeHistory: async () => [
      first,
      { ...first, degree: { ...first.degree, semesterId: "wrong", batchId: "b" } },
      { ...first, status: "CANCELLED", degree: { ...first.degree, semesterId: "cancelled" } },
    ],
  });
  const current = await getStudentPortalContext("tenant-1", "student-1", deps);
  assert.deepEqual(
    current.studySemesters?.map((t) => t.semesterNumber),
    [2, 1],
  );
  assert.equal(current.attendance.attended, 1);
  assert.equal(current.attendance.held, 1);
  const prior = await getPortalSemesterAttendance("tenant-1", "student-1", "one", deps);
  assert.equal(prior.held, 1);
  assert.equal(prior.absent, 1);
  for (const id of ["wrong", "cancelled", "missing"])
    await assert.rejects(
      () => getPortalSemesterAttendance("tenant-1", "student-1", id, deps),
      /unavailable/,
    );
});

test("student portal context resolves friendly enrollment and submitted attendance data", async () => {
  const fixture = dependencies({ sectionId: "section-1" });
  const result = await getStudentPortalContext("tenant-1", "student-1", fixture.dependencies);

  assert.equal(result.fullName, "Aarav Rao");
  assert.equal(result.className, "Grade 7");
  assert.equal(result.sectionName, "Section B");
  assert.equal(result.programName, "Secondary School");
  assert.equal(result.academicUnitId, "unit-school");
  assert.equal(result.guardianName, "Meera Rao");
  assert.deepEqual(result.attendance, {
    held: 2,
    attended: 1,
    absent: 1,
    percentage: 50,
    bySubject: [
      { subjectName: "Mathematics", held: 1, attended: 1, percentage: 100 },
      { subjectName: "Science", held: 1, attended: 0, percentage: 0 },
    ],
    recentSessions: [
      {
        date: "2026-11-24",
        subjectName: "Mathematics",
        status: "PRESENT",
        startTime: "09:00",
        endTime: "09:45",
        corrected: true,
      },
      { date: "2026-11-23", subjectName: "Science", status: "ABSENT" },
    ],
  });
  assert.ok(
    fixture.requested.some(
      (request) =>
        request.collection === "attendance_sessions" &&
        request.tenantId === "tenant-1" &&
        request.filter.campusId === "campus-1" &&
        request.filter.academicYearId === "year-1" &&
        request.filter.status === "SUBMITTED" &&
        request.filter["students.studentId"] === "student-1",
    ),
  );
});

test("student without a section gets attendance from their enrolled subject groups", async () => {
  const fixture = dependencies();
  fixture.dependencies.store = {
    list: async (
      collection: Parameters<PlanningStore["list"]>[0],
      tenantId: string,
      filter?: Record<string, unknown>,
    ) => {
      fixture.requested.push({ collection, tenantId, filter: filter ?? {} });
      return [];
    },
  } as unknown as PlanningStore;
  const result = await getStudentPortalContext("tenant-1", "student-1", fixture.dependencies);

  assert.equal(result.sectionName, null);
  assert.deepEqual(result.attendance, {
    held: 0,
    attended: 0,
    absent: 0,
    percentage: null,
    bySubject: [],
    recentSessions: [],
  });
  assert.ok(
    fixture.requested.some(
      (request) =>
        request.collection === "attendance_sessions" &&
        request.tenantId === "tenant-1" &&
        request.filter.campusId === "campus-1" &&
        request.filter.academicYearId === "year-1" &&
        request.filter.status === "SUBMITTED" &&
        request.filter["students.studentId"] === "student-1",
    ),
  );
});

test("student portal shows only linked scope, published timetable, released results and class content", async () => {
  const fixture = dependencies({ sectionId: "section-1" });
  const rows: Record<string, Array<Record<string, unknown>>> = {
    subject_offerings: [
      {
        id: "offering-1",
        tenantId: "tenant-1",
        status: "ACTIVE",
        sectionId: "section-1",
        subjectName: "Mathematics",
      },
      {
        id: "offering-2",
        tenantId: "tenant-1",
        status: "ACTIVE",
        sectionId: "section-2",
        subjectName: "Science",
      },
    ],
    timetable_versions: [
      {
        id: "published-version",
        tenantId: "tenant-1",
        status: "PUBLISHED",
        sectionId: "section-1",
        periodSetId: "period-set-1",
        versionNumber: 2,
      },
      {
        id: "draft-version",
        tenantId: "tenant-1",
        status: "DRAFT",
        sectionId: "section-1",
        periodSetId: "period-set-1",
        versionNumber: 3,
      },
    ],
    timetable_entries: [
      {
        id: "entry-1",
        tenantId: "tenant-1",
        status: "ACTIVE",
        timetableVersionId: "published-version",
        sectionId: "section-1",
        subjectOfferingId: "offering-1",
        periodSlotIds: ["slot-1"],
        dayOfWeek: "MONDAY",
      },
    ],
    timetable_period_slots: [
      {
        id: "slot-1",
        tenantId: "tenant-1",
        status: "ACTIVE",
        periodSetId: "period-set-1",
        sequence: 1,
        startTime: "09:00",
        endTime: "09:45",
      },
    ],
    rooms: [],
    examination_schemes: [
      {
        id: "term-scheme",
        campusId: "campus-1",
        academicYearId: "year-1",
        components: [{ id: "written", name: "Final examination" }],
      },
      {
        id: "other-scheme",
        campusId: "campus-1",
        academicYearId: "year-1",
        components: [{ id: "written", name: "First internal" }],
      },
    ],
    examination_events: [
      {
        id: "exam-1",
        examinationSchemeId: "term-scheme",
        tenantId: "tenant-1",
        campusId: "campus-1",
        academicYearId: "year-1",
        classIds: ["class-1"],
        programIds: ["program-1"],
        status: "RESULTS_PUBLISHED",
        name: "Term 1 Examination",
        mode: "ON_CAMPUS",
        startDate: "2026-10-01",
        endDate: "2026-10-10",
        papers: [
          {
            subjectOfferingId: "offering-1",
            subjectName: "Mathematics",
            schemeComponentId: "written",
            examDate: "2026-10-02",
            startTime: "09:00",
            durationMinutes: 90,
            maximumMarks: 100,
          },
        ],
      },
      {
        id: "exam-other-section",
        tenantId: "tenant-1",
        campusId: "campus-1",
        academicYearId: "year-1",
        classIds: ["class-1"],
        programIds: ["program-1"],
        status: "PUBLISHED",
        name: "Science Practical",
        mode: "ON_CAMPUS",
        startDate: "2026-10-03",
        endDate: "2026-10-03",
        papers: [
          {
            subjectOfferingId: "offering-2",
            subjectName: "Science",
            examDate: "2026-10-03",
            startTime: "10:00",
            durationMinutes: 60,
            maximumMarks: 50,
          },
        ],
      },
      {
        id: "exam-other-class",
        tenantId: "tenant-1",
        campusId: "campus-1",
        academicYearId: "year-1",
        classIds: ["class-2"],
        programIds: ["program-1"],
        status: "RESULTS_PUBLISHED",
      },
    ],
    examination_result_runs: [
      {
        id: "run-published",
        tenantId: "tenant-1",
        eventId: "exam-1",
        campusId: "campus-1",
        academicYearId: "year-1",
        status: "PUBLISHED",
        resultVersion: 1,
        publishedAt: "2026-10-12T10:00:00.000Z",
      },
      {
        id: "run-draft",
        tenantId: "tenant-1",
        eventId: "exam-1",
        campusId: "campus-1",
        academicYearId: "year-1",
        status: "APPROVAL_PENDING",
        resultVersion: 2,
      },
    ],
    examination_results: [
      {
        id: "result-1",
        candidateId: "frozen-candidate",
        tenantId: "tenant-1",
        eventId: "exam-1",
        runId: "run-published",
        studentId: "student-1",
        percentage: 82,
        grade: "A",
        status: "PASS",
        subjects: [
          {
            subjectName: "Mathematics",
            percentage: 82,
            grade: "A",
            status: "PASS",
            components: [],
          },
        ],
      },
      {
        id: "other-student-result",
        tenantId: "tenant-1",
        eventId: "exam-1",
        runId: "run-published",
        studentId: "student-2",
        percentage: 100,
        grade: "A+",
        status: "PASS",
        subjects: [],
      },
    ],
    teacher_coursework: [
      ...["PUBLISHED", "DRAFT", "CLOSED", "ARCHIVED"].map((status) => ({
        status,
        title: status,
        instructions: "Try the exercise",
        subjectOfferingId: "offering-1",
        assignedDate: "2026-09-01",
      })),
      {
        status: "PUBLISHED",
        title: "Other section",
        subjectOfferingId: "offering-2",
        assignedDate: "2026-09-01",
      },
      {
        status: "PUBLISHED",
        title: "Future",
        subjectOfferingId: "offering-1",
        assignedDate: "2099-11-01",
      },
    ],
    teacher_resources: [
      {
        id: "resource-1",
        tenantId: "tenant-1",
        status: "ACTIVE",
        campusId: "campus-1",
        academicYearId: "year-1",
        sectionId: "section-1",
        subjectOfferingId: "offering-1",
        title: "Fractions revision",
        subjectName: "Mathematics",
        resourceType: "LINK",
        externalUrl: "https://example.test/fractions",
        updatedAt: "2026-10-01T00:00:00.000Z",
      },
      {
        id: "resource-other-section",
        tenantId: "tenant-1",
        status: "ACTIVE",
        sectionId: "section-2",
        subjectOfferingId: "offering-2",
        title: "Other section resource",
      },
      {
        id: "resource-draft",
        tenantId: "tenant-1",
        status: "DRAFT",
        sectionId: "section-1",
        subjectOfferingId: "offering-1",
        title: "Unpublished resource",
      },
    ],
    daily_student_updates: [
      {
        id: "update-1",
        tenantId: "tenant-1",
        status: "PUBLISHED",
        audience: "STUDENTS_AND_PARENTS",
        sectionId: "section-1",
        subjectOfferingId: "offering-1",
        updateDate: "2026-10-03",
        title: "Homework",
        message: "Complete exercises 1–5.",
        subjectName: "Mathematics",
      },
      {
        id: "update-draft",
        tenantId: "tenant-1",
        status: "DRAFT",
        audience: "STUDENTS_AND_PARENTS",
        sectionId: "section-1",
        subjectOfferingId: "offering-1",
        title: "Unpublished update",
      },
    ],
  };
  fixture.dependencies.store = {
    list: async (collection: string, tenantId: string) => {
      if (collection === "attendance_sessions") return [];
      return (rows[collection] ?? []).map((row) => ({
        _id: String(row.id ?? "record"),
        tenantId,
        ...row,
      }));
    },
  } as unknown as PlanningStore;

  const result = await getStudentPortalContext("tenant-1", "student-1", fixture.dependencies);

  assert.deepEqual(result.timetable, [
    {
      dayOfWeek: "MONDAY",
      startTime: "09:00",
      endTime: "09:45",
      subjectName: "Mathematics",
    },
  ]);
  assert.equal(result.examinations.length, 1);
  assert.equal(result.examinations[0]?.papers[0]?.subjectName, "Mathematics");
  assert.equal(result.examinations[0]?.papers[0]?.componentName, "Final examination");
  assert.deepEqual(
    result.practice.map((item) => item.title),
    ["PUBLISHED"],
  );
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0]?.percentage, 82);
  assert.deepEqual(
    result.examinations.map((exam) => exam.name),
    ["Term 1 Examination"],
  );
  fixture.record.enrollment.sectionId = "section-2";
  const changedSection = await getStudentPortalContext(
    "tenant-1",
    "student-1",
    fixture.dependencies,
  );
  assert.deepEqual(
    changedSection.examinations.map((exam) => exam.name),
    ["Science Practical"],
  );
  assert.equal(changedSection.examinations[0]?.papers[0]?.subjectName, "Science");
  assert.equal(changedSection.results[0]?.percentage, 82);
  rows.examination_rosters = [{ eventId: "exam-other-section", status: "FROZEN" }];
  rows.examination_candidates = [
    { eventId: "exam-other-section", status: "ACTIVE", studentId: "student-2" },
  ];
  assert.equal(
    (await getStudentPortalContext("tenant-1", "student-1", fixture.dependencies)).examinations
      .length,
    0,
  );
  rows.examination_candidates.push({
    eventId: "exam-other-section",
    status: "ACTIVE",
    studentId: "student-1",
  });
  assert.equal(
    (await getStudentPortalContext("tenant-1", "student-1", fixture.dependencies)).examinations
      .length,
    1,
  );
  Object.assign(fixture.record.enrollment, {
    academicYearId: "year-2",
    classId: "class-3",
    degree: { semesterNumber: 3 },
  });
  rows.examination_candidates.push({
    id: "frozen-candidate",
    studentId: "student-1",
    eventId: "exam-1",
    classId: "class-1",
    academicYearId: "year-1",
    status: "ACTIVE",
  });
  rows.academics_classes = [{ id: "class-1", name: "Semester 1" }];
  rows.degree_batches = [
    {
      admissionYear: 2025,
      semesters: [
        { academicYearId: "year-1", classId: "class-1", semesterNumber: 1, studyYear: 1 },
      ],
    },
  ];
  const progressed = await getStudentPortalContext("tenant-1", "student-1", fixture.dependencies);
  assert.equal(progressed.results[0]?.percentage, 82);
  assert.equal(progressed.results[0]?.academicYear, "2025-2026");
  assert.equal(progressed.results[0]?.semesterNumber, 1);
  assert.equal(progressed.results[0]?.className, "Semester 1");
  assert.equal(progressed.examinations.length, 0);
  assert.deepEqual(
    result.learningResources.map((resource) => resource.title),
    ["Fractions revision"],
  );
  assert.deepEqual(
    result.notices.map((notice) => notice.title),
    ["Homework"],
  );
});

test("student submissions require a live assignment, retain returned attempts and avoid duplicate responses", async () => {
  const { dependencies: deps } = dependencies({ sectionId: "section-1" });
  const engagement = new InMemoryTeacherEngagementRepository();
  const task = await engagement.saveCoursework({
    id: "first",
    tenantId: "tenant-1",
    subjectOfferingId: "math",
    title: "Fractions",
    instructions: "Write one equivalent fraction.",
    resourceIds: [],
    subjectName: "Mathematics",
    campusId: "campus-1",
    sectionId: "section-1",
    academicYearId: "year-1",
    status: "PUBLISHED",
    assignedDate: "2020-01-01",
    employeeId: "employee-1",
    createdBy: "teacher",
    createdAt: "2020-01-01",
    updatedBy: "teacher",
    updatedAt: "2020-01-01",
    version: 1,
  });
  deps.store = {
    list: async (collection: string) =>
      collection === "subject_offerings"
        ? [{ id: "math", status: "ACTIVE", sectionId: "section-1" }]
        : [],
  } as unknown as PlanningStore;
  const input = {
    actorId: "learner",
    tenantId: "tenant-1",
    studentId: "student-1",
    courseworkId: "first",
    courseworkVersion: 1,
    expectedVersion: 0,
    responseText: "2/4",
  };
  const submit = (next: Record<string, unknown> = {}) =>
    submitPracticeResponse({ ...input, ...next }, { ...deps, engagement });
  await assert.rejects(submit({ responseText: "  " }));
  await assert.rejects(submit({ courseworkVersion: 2 }));
  for (const patch of [
    { status: "DRAFT" as const },
    { sectionId: "section-2" },
    { submissionDate: "2020-01-02" },
    { assignedDate: "2099-01-01" },
    { campusId: "other" },
  ]) {
    engagement.coursework.set(task.id, { ...task, ...patch });
    await assert.rejects(submit());
  }
  engagement.coursework.set(task.id, task);
  assert.equal((await submit()).version, 1);
  assert.equal((await submit()).version, 1);
  assert.equal(engagement.submissions.size, 1);
  await assert.rejects(submit({ responseText: "3/6" }));
  const previous = [...engagement.submissions.values()][0]!;
  assert.ok(previous.id.length <= 160);
  await engagement.saveSubmission(
    { ...previous, status: "RETURNED", feedback: "Include your reasoning", version: 2 },
    1,
  );
  await assert.rejects(submit({ responseText: "2/4 = 1/2" }));
  assert.equal((await submit({ expectedVersion: 2, responseText: "2/4 = 1/2" })).version, 3);
  const row = await engagement.getSubmission("tenant-1", previous.id);
  assert.equal(row?.previousAttempts?.[0]?.feedback, "Include your reasoning");
  assert.equal(row?.status, "SUBMITTED");
  assert.equal(row?.feedback, undefined);
});

test("School and PU portals select active placements after early promotion and exclude other campuses and drafts", async () => {
  const fixture = dependencies();
  const previous = { ...fixture.record.enrollment, status: "COMPLETED" as const };
  Object.assign(fixture.record.enrollment, {
    id: "promoted",
    academicYearId: "next",
    classId: "class-2",
  });
  fixture.dependencies.students.enrollmentHistory = async () => [
    previous,
    { ...previous, id: "old", academicYearId: "old" },
    { ...previous, id: "invalid", campusId: "elsewhere", academicYearId: "elsewhere" },
  ];
  const profile = await getStudentPortalContext("tenant-1", "student-1", {
    ...fixture.dependencies,
    academicYears: [
      { id: "year-1", name: "2026–27", status: "ACTIVE" },
      { id: "old", name: "2025–26", status: "CLOSED" },
      { id: "next", name: "2027–28", status: "DRAFT" },
      { id: "elsewhere", name: "Other", status: "CLOSED" },
    ],
  });
  assert.equal(profile.currentAcademicYearId, "year-1");
  assert.equal(profile.academicYearId, "year-1");
  assert.deepEqual(profile.studyYears?.map((y) => y.id).sort(), ["old", "year-1"]);
});
