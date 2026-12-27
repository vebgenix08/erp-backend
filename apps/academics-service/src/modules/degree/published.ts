import type { PlanningStore, PlanningDocument } from "../planning-store/planning-store.repository";
import { enrichAcademicResults } from "../examinations/academic-record";
import type {
  ExaminationResultRecord,
  ExaminationResultRunRecord,
} from "../examinations/examination-results.model";

export async function publishedCourses(
  store: PlanningStore,
  tenant: string,
  studentId: string,
  programId: string,
  campusId: string,
) {
  const results = await store.list("examination_results", tenant, { studentId });
  if (!results.length) return [];
  const runs = await store.list("examination_result_runs", tenant, {
    campusId,
    status: "PUBLISHED",
    id: { $in: results.map((r) => r.runId) },
  });
  const events = await store.list("examination_events", tenant, {
    campusId,
    status: { $in: ["RESULTS_PUBLISHED", "CLOSED"] },
    id: { $in: runs.map((r) => r.eventId) },
  });
  const candidates = await store.list("examination_candidates", tenant, {
    studentId,
    programId,
    campusId,
    id: { $in: results.map((r) => r.candidateId) },
  });
  const valid = results.filter(
    (result) =>
      runs.some(
        (run) =>
          run.id === result.runId &&
          run.publishedAt &&
          run.eventId === result.eventId &&
          run.resultVersion === result.resultVersion,
      ) &&
      events.some((event) => event.id === result.eventId) &&
      candidates.some(
        (c) => c.id === result.candidateId && c.eventId === result.eventId && c.status === "ACTIVE",
      ) &&
      (!result.programId || result.programId === programId),
  );
  const rows = await enrichAcademicResults(
    store,
    tenant,
    campusId,
    valid as unknown as ExaminationResultRecord[],
    runs as unknown as ExaminationResultRunRecord[],
    results,
  );
  return rows
    .flatMap((row) => {
      const run = runs.find((r) => r.id === row.runId)!;
      const event = events.find((e) => e.id === row.eventId)!;
      const candidate = candidates.find((c) => c.id === row.candidateId)!;
      return row.subjects.map((s) => ({
        resultId: row.id,
        offeringId: s.subjectOfferingId,
        courseKey:
          s.curriculumSubjectId || s.courseCode?.trim().toUpperCase() || s.subjectOfferingId,
        courseCode: s.courseCode,
        subjectName: s.subjectName,
        credits: s.credits,
        grade: s.status === "WITHHELD" ? null : s.grade,
        gradePoint: s.status === "WITHHELD" ? null : s.gradePoint,
        gradePointAverage: row.gradePointAverage,
        cumulativeGradePointAverage:
          "cumulativeGradePointAverage" in row ? row.cumulativeGradePointAverage : null,
        publishedAt: String(run.publishedAt),
        exam: String(event.name),
        status: s.status,
        academicYearId: String(run.academicYearId),
        classId: String(candidate.classId),
      }));
    })
    .sort(
      (x, y) => x.publishedAt.localeCompare(y.publishedAt) || x.resultId.localeCompare(y.resultId),
    );
}
export type Course = Awaited<ReturnType<typeof publishedCourses>>[number];
export function decorateCourses(courses: Course[], registrations: PlanningDocument[]) {
  const latest = new Map(courses.map((c) => [c.courseKey, c]));
  return courses.map((c) => {
    const eligible = c.status === "FAIL" && latest.get(c.courseKey) === c;
    const entry = registrations.find(
      (r) => r.resultId === c.resultId && r.offeringId === c.offeringId,
    );
    return {
      ...c,
      eligible,
      current: latest.get(c.courseKey) === c,
      registered: eligible && entry?.status === "REGISTERED",
      version: Number(entry?.version ?? 0),
    };
  });
}
