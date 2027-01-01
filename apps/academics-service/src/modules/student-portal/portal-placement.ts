import type { StudentRepository } from "../students/students.repository";
import type { StudentWithEnrollment } from "../students/students.model";

export type PortalYear = { id: string; status: string; name: string };

export async function portalPlacement(
  students: StudentRepository,
  record: StudentWithEnrollment,
  years?: readonly PortalYear[],
) {
  const { student, enrollment: latest } = record;
  const list = students.enrollmentHistory ?? (latest.degree ? students.degreeHistory : undefined);
  const previous = (await list?.call(students, student.tenantId, student.id)) ?? [];
  const calendar = new Map(years?.map((y) => [y.id, y]));
  const history = [
    ...previous.filter(
      (p) => p.id !== latest.id || p.degree?.semesterId !== latest.degree?.semesterId,
    ),
    latest,
  ].filter(
    (p) =>
      p.campusId === latest.campusId &&
      p.degree?.batchId === latest.degree?.batchId &&
      ["ACTIVE", "COMPLETED", "FINISHED"].includes(p.status) &&
      (!years || ["ACTIVE", "CLOSED"].includes(calendar.get(p.academicYearId)?.status ?? "")),
  );
  // Promotion can close the active year's placement before the new year opens.
  const active = years
    ? [...history].reverse().find((p) => calendar.get(p.academicYearId)?.status === "ACTIVE")
    : latest;
  const enrollment = active ?? history.at(-1) ?? latest;
  return { enrollment, history, active, calendar };
}
