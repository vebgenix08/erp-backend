import test from "node:test";
import assert from "node:assert/strict";
import type { RequestContext } from "@school-erp/api";
import { ForbiddenError } from "@school-erp/errors";
import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";
import type { StudentRepository } from "../../students/students.repository";
import type { AssessmentRepository } from "../../assessments/assessments.repository";
import type { TeacherWorkloadWorkspace } from "../../teacher-workload/teacher-workload.model";
import { getStudentAcademicProgress } from "../student-academic-progress.service";

const tenantId = "tenant-progress";
const studentId = "student-one";
function context(
  permissions = [
    "academics.student.read",
    "academics.attendance.read",
    "academics.assessment.read",
  ],
): RequestContext {
  return {
    requestId: "progress-request",
    path: "graphql:studentAcademicProgress",
    method: "POST",
    headers: {},
    query: {},
    body: {},
    params: {},
    tenantContext: { tenantId, source: "jwt-claims", resolvedAt: new Date() },
    authContext: {
      source: "jwt-claims",
      authenticatedAt: new Date(),
      user: { id: "tenant-admin", role: "TENANT_ADMIN", permissions, source: "jwt-claims" },
    },
  } as RequestContext;
}

test("student progress aggregates submitted attendance and hides draft grade sheets", async () => {
  const store = new InMemoryPlanningStore();
  for (const [id, date, status] of [
    ["attendance-present", "2026-09-01", "PRESENT"],
    ["attendance-absent", "2026-09-02", "ABSENT"],
    ["attendance-unmarked", "2026-09-03", "UNMARKED"],
  ] as const) {
    await store.insert("attendance_sessions", tenantId, {
      _id: id,
      id,
      tenantId,
      campusId: "campus-one",
      academicYearId: "year-one",
      date,
      subjectName: "Mathematics",
      className: "Grade 8",
      sectionName: "A",
      status: "SUBMITTED",
      students: [{ studentId, status }],
    });
  }
  const studentRepository = {
    getById: async () => ({
      student: { id: studentId, name: "Aarav" },
      enrollment: { campusId: "campus-one", academicYearId: "year-one", sectionId: "section-a" },
    }),
  } as unknown as StudentRepository;
  const definition = {
    id: "assessment-one",
    name: "Unit Test 1",
    assessmentDate: "2026-09-03",
    maximumMarks: 50,
  };
  const sheets = ["SUBMITTED", "DRAFT"].map((status, index) => ({
    id: `sheet-${index}`,
    campusId: "campus-one",
    assessmentId: "assessment-one",
    subjectName: "Mathematics",
    status,
    students: [{ studentId, status: "RECORDED", marks: 42, percentage: 84, gradeCode: "A" }],
  }));
  const assessments = {
    listDefinitions: async () => [definition],
    listSheetsForAcademicYear: async () => sheets,
  } as unknown as AssessmentRepository;

  const result = await getStudentAcademicProgress({ studentId }, context(), {
    store,
    students: studentRepository,
    assessments,
  });

  assert.equal(result.attendance.held, 2);
  assert.equal(result.attendance.attended, 1);
  assert.equal(result.attendance.percentage, 50);
  assert.equal(result.attendance.bySubject[0]?.subjectName, "Mathematics");
  assert.equal(result.grades.length, 1);
  assert.equal(result.grades[0]?.assessmentName, "Unit Test 1");
});

test("student progress requires attendance and assessment read permissions", async () => {
  await assert.rejects(
    getStudentAcademicProgress({ studentId }, context(["academics.student.read"]), {}),
    (error: unknown) => error instanceof ForbiddenError,
  );
});

test("teacher academic progress requires an assigned student section", async () => {
  const studentRepository = {
    getById: async () => ({
      student: { id: studentId, name: "Aarav" },
      enrollment: { campusId: "campus-one", academicYearId: "year-one", sectionId: "section-a" },
    }),
  } as unknown as StudentRepository;
  const workload = {
    teacher: { campusIds: ["campus-one"] },
    assignments: [{ campusId: "campus-one", sectionId: "section-b" }],
  } as unknown as TeacherWorkloadWorkspace;
  const teacherContext = {
    ...context(),
    authContext: {
      ...context().authContext,
      user: {
        ...context().authContext?.user,
        role: "TEACHER",
      },
    },
  } as RequestContext;

  await assert.rejects(
    getStudentAcademicProgress({ studentId }, teacherContext, {
      students: studentRepository,
      workspaceReader: async () => workload,
    }),
    (error: unknown) => error instanceof ForbiddenError,
  );
});
