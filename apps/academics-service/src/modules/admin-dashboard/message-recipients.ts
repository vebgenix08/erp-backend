import { getCollection } from "@school-erp/mongodb";
import { BadRequestError } from "@school-erp/errors";
import type { StudentRecord, EnrollmentRecord } from "../students/students.model";
import type { AttendanceSessionRecord } from "../attendance/attendance.model";
export function recipientPhone(s: Pick<StudentRecord, "guardian" | "phone">, kind: unknown) {
  return s.guardian?.phone || (kind === "BIRTHDAY" ? s.phone : "") || "";
}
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
  const periods = new Map<string, { start: string; end: string; submitted: string }>();
  const absent = new Map<string, Set<string>>();
  if (kind === "ABSENCE") {
    const sessions = await (
      await getCollection<AttendanceSessionRecord & { _id: string }>("attendance_sessions")
    )
      .find({
        ...common,
        date: day,
        status: "SUBMITTED",
        ...(typeof scope.sessionId === "string" ? { _id: scope.sessionId } : {}),
        ...(typeof scope.absentStudentId === "string"
          ? { "students.studentId": scope.absentStudentId }
          : {}),
      })
      .toArray();
    for (const s of sessions)
      for (const row of s.students)
        if (
          (scope.correctionVersion
            ? row.status === "PRESENT" &&
              s.correctionHistory?.some(
                (h) =>
                  h.versionTo === scope.correctionVersion &&
                  h.changes.some(
                    (c) =>
                      c.studentId === row.studentId &&
                      c.fromStatus === "ABSENT" &&
                      c.toStatus === "PRESENT",
                  ),
              )
            : row.status === "ABSENT") &&
          (!scope.absentStudentId || scope.absentStudentId === row.studentId)
        ) {
          const names = absent.get(row.studentId) ?? new Set<string>();
          if (scope.sessionId && s.submittedAt)
            periods.set(row.studentId, {
              start: s.startTime,
              end: s.endTime,
              submitted: s.submittedAt,
            });
          const label =
            [s.className, s.sectionName, s.subjectName].filter(Boolean).join(" · ") || "Class";
          names.add(label + " (" + s.startTime + "–" + s.endTime + ")");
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
      ...periods.get(s.id),
      phone: recipientPhone(s, kind),
      detail: [...(absent.get(s.id) ?? [])].sort().join(", "),
    }));
}
