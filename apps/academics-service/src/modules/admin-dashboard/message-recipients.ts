import { getCollection } from "@school-erp/mongodb";
import { BadRequestError } from "@school-erp/errors";
import type { StudentRecord, EnrollmentRecord } from "../students/students.model";
import type { AttendanceSessionRecord } from "../attendance/attendance.model";
export async function messageRecipients(scope: Record<string, unknown>) {
  const { tenantId, campusId, academicYearId, day, kind } = scope;
  if (
    typeof tenantId !== "string" ||
    !tenantId ||
    typeof campusId !== "string" ||
    !campusId ||
    typeof academicYearId !== "string" ||
    !academicYearId ||
    typeof day !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(day)
  )
    throw new BadRequestError("Choose a campus and year.");
  const common = { tenantId, campusId, academicYearId };
  let ids: string[] = [];
  const absent = new Map<string, Set<string>>();
  if (kind === "ABSENCE") {
    const sessions = await (await getCollection<AttendanceSessionRecord>("attendance_sessions"))
      .find({ ...common, date: day, status: "SUBMITTED" })
      .toArray();
    for (const s of sessions)
      for (const row of s.students)
        if (row.status === "ABSENT") {
          const names = absent.get(row.studentId) ?? new Set<string>();
          names.add(s.subjectName || s.className || "Class");
          absent.set(row.studentId, names);
        }
    ids = [...absent.keys()];
  } else if (kind === "RECEIPT" && Array.isArray(scope.studentIds)) {
    ids = scope.studentIds.filter((id): id is string => typeof id === "string").slice(0, 100);
  } else if (kind !== "BIRTHDAY") throw new BadRequestError("Unknown message.");
  const studentIds = await (
    await getCollection<EnrollmentRecord>("academics_enrollments")
  ).distinct("studentId", {
    ...common,
    ...(kind === "RECEIPT" ? { status: { $in: ["ACTIVE", "COMPLETED"] } } : { status: "ACTIVE" }),
    ...(kind !== "BIRTHDAY" ? { studentId: { $in: ids } } : {}),
  });
  const students = await (await getCollection<StudentRecord>("academics_students"))
    .find(
      { tenantId, id: { $in: studentIds }, status: "ACTIVE" },
      { projection: { id: 1, name: 1, guardian: 1, dateOfBirth: 1, phone: 1 } },
    )
    .toArray();
  return students
    .filter(
      (s) => kind !== "BIRTHDAY" || s.dateOfBirth?.toISOString().slice(5, 10) === day.slice(5),
    )
    .map((s) => ({
      id: s.id,
      name: s.name,
      phone: s.guardian?.phone || s.phone || "",
      detail: [...(absent.get(s.id) ?? [])].sort().join(", "),
    }));
}
