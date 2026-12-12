import type { RequestContext } from "@school-erp/api";
import type { Permission } from "@school-erp/auth";
import { ForbiddenError, NotFoundError, ValidationError } from "@school-erp/errors";
import { planningStore, type PlanningStore } from "../planning-store/planning-store.repository";
import { studentRepository, type StudentRepository } from "../students/students.repository";
import {
  assessmentRepository,
  type AssessmentRepository,
} from "../assessments/assessments.repository";
import {
  getTeacherWorkloadWorkspace,
  type TeacherWorkloadDependencies,
} from "../teacher-workload/teacher-workload.service";

export interface StudentAcademicProgressDependencies extends TeacherWorkloadDependencies {
  store?: PlanningStore;
  students?: StudentRepository;
  assessments?: AssessmentRepository;
  workspaceReader?: typeof getTeacherWorkloadWorkspace;
}

function requiredPermission(context: RequestContext, permission: string) {
  if (!context.authContext?.user?.permissions.includes(permission as Permission)) {
    throw new ForbiddenError(`permission ${permission} is required`);
  }
}

export async function getStudentAcademicProgress(
  input: unknown,
  context: RequestContext,
  dependencies: StudentAcademicProgressDependencies = {},
) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ValidationError([{ field: "input", message: "student progress input is required" }]);
  }
  const value = input as Record<string, unknown>;
  const studentId = typeof value.studentId === "string" ? value.studentId.trim() : "";
  const academicYearId =
    typeof value.academicYearId === "string" ? value.academicYearId.trim() : "";
  if (!studentId)
    throw new ValidationError([{ field: "studentId", message: "studentId is required" }]);

  requiredPermission(context, "academics.student.read");
  requiredPermission(context, "academics.attendance.read");
  requiredPermission(context, "academics.assessment.read");

  const tenantId = context.tenantContext?.tenantId;
  if (!tenantId)
    throw new ValidationError([{ field: "tenantId", message: "tenant context is required" }]);
  const student = await (
    await (dependencies.students ?? studentRepository())
  ).getById(tenantId, studentId);
  if (!student) throw new NotFoundError("student was not found");
  const enrollment = student.enrollment;
  const yearId = academicYearId || enrollment.academicYearId;
  const user = context.authContext?.user;
  if (!user) throw new ForbiddenError("authenticated user is required");
  if (user.role !== "TENANT_ADMIN") {
    const role = user.role ?? "";
    if (
      !["TEACHER", "HOD", "PRINCIPAL", "VICE_PRINCIPAL", "DEAN", "ACADEMIC_COORDINATOR"].includes(
        role,
      )
    ) {
      throw new ForbiddenError("this role cannot read student academic progress");
    }
    const store = dependencies.store ?? planningStore();
    const workspace = await (dependencies.workspaceReader ?? getTeacherWorkloadWorkspace)(
      { academicYearId: yearId, viewMode: "PUBLISHED" },
      context,
      { ...dependencies, store },
    );
    const campusAllowed = workspace.teacher.campusIds.includes(enrollment.campusId);
    if (role === "TEACHER") {
      const assigned = workspace.assignments.some(
        (assignment) =>
          assignment.campusId === enrollment.campusId &&
          assignment.sectionId === enrollment.sectionId,
      );
      if (!assigned)
        throw new ForbiddenError(
          "student academic records are outside the teacher's assigned sections",
        );
    } else if (["PRINCIPAL", "VICE_PRINCIPAL", "DEAN"].includes(role)) {
      if (!campusAllowed)
        throw new ForbiddenError(
          "student academic records are outside the leadership campus scope",
        );
    } else {
      const responsibilityType = role === "HOD" ? "HOD" : "PROGRAM_COORDINATOR";
      const scoped = workspace.responsibilities.some(
        (responsibility) =>
          responsibility.responsibilityType === responsibilityType &&
          responsibility.campusId === enrollment.campusId &&
          (!responsibility.programId || responsibility.programId === enrollment.programId) &&
          (!responsibility.classId || responsibility.classId === enrollment.classId) &&
          (!responsibility.sectionId || responsibility.sectionId === enrollment.sectionId),
      );
      if (!scoped)
        throw new ForbiddenError(
          "student academic records are outside the assigned academic responsibility",
        );
    }
  }

  const store = dependencies.store ?? planningStore();
  const [attendanceDocuments, definitions, marksheets] = await Promise.all([
    store.list("attendance_sessions", tenantId, {
      campusId: enrollment.campusId,
      academicYearId: yearId,
      status: "SUBMITTED",
    }),
    (dependencies.assessments ?? assessmentRepository()).listDefinitions(tenantId, yearId),
    (dependencies.assessments ?? assessmentRepository()).listSheetsForAcademicYear(
      tenantId,
      yearId,
    ),
  ]);

  const attendanceSessions = attendanceDocuments
    .filter((record) => {
      if (String(record.campusId) !== enrollment.campusId) return false;
      if (Array.isArray(record.students)) {
        return record.students.some(
          (row) =>
            row &&
            typeof row === "object" &&
            (row as Record<string, unknown>).studentId === studentId &&
            ["PRESENT", "ABSENT"].includes(String((row as Record<string, unknown>).status ?? "")),
        );
      }
      return false;
    })
    .map((record) => {
      const rows = Array.isArray(record.students) ? record.students : [];
      const entry = rows.find(
        (row) =>
          row &&
          typeof row === "object" &&
          (row as Record<string, unknown>).studentId === studentId,
      ) as Record<string, unknown> | undefined;
      return {
        date: String(record.date ?? ""),
        subjectName: String(record.subjectName ?? "Unspecified subject"),
        className: String(record.className ?? ""),
        sectionName: String(record.sectionName ?? ""),
        status: entry?.status === "ABSENT" ? "ABSENT" : "PRESENT",
        submittedAt: String(record.submittedAt ?? record.updatedAt ?? ""),
      };
    })
    .sort((left, right) => right.date.localeCompare(left.date));

  const attendanceBySubject = new Map<
    string,
    { subjectName: string; held: number; attended: number }
  >();
  for (const row of attendanceSessions) {
    const current = attendanceBySubject.get(row.subjectName) ?? {
      subjectName: row.subjectName,
      held: 0,
      attended: 0,
    };
    current.held += 1;
    if (row.status === "PRESENT") current.attended += 1;
    attendanceBySubject.set(row.subjectName, current);
  }

  const assessmentById = new Map(definitions.map((item) => [item.id, item]));
  const grades = marksheets
    .filter(
      (sheet) =>
        sheet.campusId === enrollment.campusId &&
        ["SUBMITTED", "APPROVED", "LOCKED"].includes(sheet.status),
    )
    .flatMap((sheet) => {
      const assessment = assessmentById.get(sheet.assessmentId);
      const mark = sheet.students.find((item) => item.studentId === studentId);
      if (!assessment || !mark) return [];
      return [
        {
          marksSheetId: sheet.id,
          assessmentId: assessment.id,
          assessmentName: assessment.name,
          assessmentDate: assessment.assessmentDate,
          subjectName: sheet.subjectName,
          maximumMarks: assessment.maximumMarks,
          status: mark.status,
          ...(mark.marks !== undefined ? { marks: mark.marks } : {}),
          ...(mark.percentage !== undefined ? { percentage: mark.percentage } : {}),
          ...(mark.gradeCode ? { gradeCode: mark.gradeCode } : {}),
          ...(mark.gradeLabel ? { gradeLabel: mark.gradeLabel } : {}),
          ...(mark.gradePoint !== undefined ? { gradePoint: mark.gradePoint } : {}),
          ...(mark.comment ? { comment: mark.comment } : {}),
          sheetStatus: sheet.status,
        },
      ];
    })
    .sort(
      (left, right) =>
        right.assessmentDate.localeCompare(left.assessmentDate) ||
        left.subjectName.localeCompare(right.subjectName),
    );

  return {
    studentId,
    academicYearId: yearId,
    attendance: {
      held: attendanceSessions.length,
      attended: attendanceSessions.filter((row) => row.status === "PRESENT").length,
      absent: attendanceSessions.filter((row) => row.status === "ABSENT").length,
      percentage: attendanceSessions.length
        ? Math.round(
            (attendanceSessions.filter((row) => row.status === "PRESENT").length * 10000) /
              attendanceSessions.length,
          ) / 100
        : null,
      bySubject: [...attendanceBySubject.values()].map((row) => ({
        ...row,
        percentage: row.held ? Math.round((row.attended * 10000) / row.held) / 100 : 0,
      })),
      sessions: attendanceSessions,
    },
    grades,
  };
}
