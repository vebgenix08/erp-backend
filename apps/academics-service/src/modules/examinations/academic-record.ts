import type { PlanningStore, PlanningDocument } from "../planning-store/planning-store.repository";
import type { ExaminationSchemeRecord } from "./examination-schemes.model";
import type {
  ExaminationResultRecord,
  ExaminationResultRunRecord,
  ExaminationSubjectResult,
} from "./examination-results.model";

// The catalogue assigns SUB- plus the final six characters of its UUID.
// Only an institution's actual course codes belong on academic documents.
export function catalogueCourseCode(item: { id: string; code?: unknown }) {
  const value = typeof item.code === "string" ? item.code.trim() : "";
  return item.id.startsWith("subject_catalogue_") &&
    value.toUpperCase() === "SUB-" + item.id.slice(-6).toUpperCase()
    ? ""
    : value;
}

export function round(
  value: number,
  places: number,
  mode: ExaminationSchemeRecord["roundingMode"],
) {
  const scale = 10 ** places;
  const scaled = value * scale;
  if (mode === "DOWN") return Math.trunc(scaled) / scale;
  if (mode === "UP") return (scaled < 0 ? Math.floor(scaled) : Math.ceil(scaled)) / scale;
  const floor = Math.floor(scaled);
  const fraction = scaled - floor;
  if (mode === "HALF_EVEN" && Math.abs(fraction - 0.5) < 1e-9)
    return (floor % 2 === 0 ? floor : floor + 1) / scale;
  return Math.round(scaled) / scale;
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
function subjects(row: PlanningDocument) {
  return Array.isArray(row.subjects) ? (row.subjects as ExaminationSubjectResult[]) : [];
}
type HistoryRow = Pick<
  ExaminationResultRecord,
  | "studentId"
  | "candidateId"
  | "eventId"
  | "runId"
  | "resultVersion"
  | "gradePointAverage"
  | "programId"
  | "subjects"
  | "status"
>;
type Run = Pick<
  ExaminationResultRunRecord,
  | "id"
  | "eventId"
  | "resultVersion"
  | "campusId"
  | "status"
  | "publishedAt"
  | "decimalPlaces"
  | "roundingMode"
  | "schemeId"
  | "schemeVersion"
>;

export async function enrichAcademicResults<T extends HistoryRow>(
  store: PlanningStore,
  tenantId: string,
  campusId: string,
  rows: T[],
  runs: Run[],
  knownHistory?: PlanningDocument[],
): Promise<Array<T & { cumulativeGradePointAverage?: number }>> {
  if (!rows.length) return [];
  const creditRows = rows.filter(
    (r) =>
      Number.isFinite(r.gradePointAverage) &&
      r.status !== "WITHHELD" &&
      runs.some((run) => run.id === r.runId && run.status === "PUBLISHED" && run.publishedAt),
  );
  const ids = [...new Set(creditRows.map((r) => r.studentId))];
  const history = ids.length
    ? (
        knownHistory ??
        (await store.list("examination_results", tenantId, { studentId: { $in: ids } }))
      ).filter((r) => ids.includes(String(r.studentId)) && r.tenantId === tenantId)
    : [];
  const priorRunIds = [
    ...new Set(
      history.map((r) => text(r.runId)).filter((id) => id && !runs.some((run) => run.id === id)),
    ),
  ];
  const previous = priorRunIds.length
    ? await store.list("examination_result_runs", tenantId, {
        id: { $in: priorRunIds },
        campusId,
        status: "PUBLISHED",
      })
    : [];
  const published = new Map(
    [...runs, ...(previous as unknown as Run[])]
      .filter((run) => run.campusId === campusId && run.status === "PUBLISHED" && run.publishedAt)
      .map((run) => [run.id, run]),
  );
  const relevant = history.filter((r) => published.has(text(r.runId)));
  const missing = [
    ...new Set(
      [...rows.flatMap((r) => r.subjects), ...relevant.flatMap(subjects)]
        .filter((s) => !s.courseCode || !s.curriculumSubjectId)
        .map((s) => s.subjectOfferingId)
        .filter(Boolean),
    ),
  ];
  const candidatesNeeded = ids.length
    ? [
        ...new Set(
          [...creditRows, ...relevant]
            .filter((r) => !r.programId)
            .map((r) => text(r.candidateId))
            .filter(Boolean),
        ),
      ]
    : [];
  const [offerings, candidates] = await Promise.all([
    missing.length
      ? store.list("subject_offerings", tenantId, { id: { $in: missing }, campusId })
      : [],
    candidatesNeeded.length
      ? store.list("examination_candidates", tenantId, { id: { $in: candidatesNeeded }, campusId })
      : [],
  ]);
  const curriculumIds = [
    ...new Set(offerings.map((o) => text(o.curriculumSubjectId)).filter(Boolean)),
  ];
  const curricula = curriculumIds.length
    ? await store.list("curriculum_subjects", tenantId, { id: { $in: curriculumIds } })
    : [];
  const catalogueIds = [
    ...new Set(
      curricula
        .filter((c) => !text(c.localSubjectCode))
        .map((c) => text(c.subjectCatalogueId))
        .filter(Boolean),
    ),
  ];
  const catalogue = catalogueIds.length
    ? await store.list("subject_catalogue", tenantId, { id: { $in: catalogueIds } })
    : [];
  const codes = new Map(catalogue.map((c) => [c.id, catalogueCourseCode(c)]));
  const curriculum = new Map(curricula.map((c) => [c.id, c]));
  const offering = new Map(
    offerings.map((o) => [o.id, curriculum.get(text(o.curriculumSubjectId))]),
  );
  const studentPrograms = new Map(candidates.map((c) => [c.id, c]));
  function resolve(s: ExaminationSubjectResult) {
    const reference = offering.get(s.subjectOfferingId);
    const courseCode =
      s.courseCode ||
      text(reference?.localSubjectCode) ||
      codes.get(text(reference?.subjectCatalogueId));
    const curriculumSubjectId = s.curriculumSubjectId || reference?.id;
    const resolved = {
      ...s,
      ...(courseCode ? { courseCode } : {}),
      ...(curriculumSubjectId ? { curriculumSubjectId } : {}),
    };
    // Older publications may contain a grade based on the scored components alone.
    // Preserve the original marks and published record for the audit trail.
    if (resolved.status === "WITHHELD") {
      delete resolved.percentage;
      delete resolved.grade;
      delete resolved.gradePoint;
    }
    return resolved;
  }
  function program(row: HistoryRow) {
    const candidate = studentPrograms.get(row.candidateId);
    return (
      text(row.programId) ||
      (candidate && candidate.studentId === row.studentId && candidate.eventId === row.eventId
        ? text(candidate.programId)
        : "")
    );
  }
  const byStudent = new Map<string, HistoryRow[]>();
  for (const doc of relevant) {
    const studentId = text(doc.studentId);
    const group = byStudent.get(studentId) ?? [];
    group.push({ ...(doc as unknown as HistoryRow), subjects: subjects(doc).map(resolve) });
    byStudent.set(studentId, group);
  }
  return rows.map((row) => {
    const current = { ...row, subjects: row.subjects.map(resolve) };
    const target = published.get(row.runId);
    const programId = program(current);
    if (
      !programId ||
      !target?.publishedAt ||
      !Number.isFinite(current.gradePointAverage) ||
      current.status === "WITHHELD"
    )
      return current;
    // Reconstruct the published record as of this issue. Later corrections cannot alter an earlier statement.
    const latest = new Map<string, HistoryRow>();
    for (const entry of [...(byStudent.get(row.studentId) ?? []), current]) {
      const run = published.get(entry.runId);
      if (
        !run?.publishedAt ||
        run.publishedAt > target.publishedAt ||
        run.eventId !== entry.eventId ||
        entry.resultVersion !== run.resultVersion
      )
        continue;
      if (!program(entry) && entry.subjects.some((s) => (s.credits ?? 0) > 0)) return current;
      if (program(entry) !== programId) continue;
      const existing = latest.get(entry.eventId);
      if (!existing || existing.resultVersion < entry.resultVersion)
        latest.set(entry.eventId, entry);
    }
    if (latest.get(current.eventId)?.runId !== target.id) return current;
    const ordered = [...latest.values()].sort(
      (a, b) =>
        published.get(a.runId)!.publishedAt!.localeCompare(published.get(b.runId)!.publishedAt!) ||
        a.eventId.localeCompare(b.eventId),
    );
    const courses = new Map<string, ExaminationSubjectResult>();
    for (const entry of ordered) {
      if (entry.status === "WITHHELD" && entry.subjects.some((s) => (s.credits ?? 0) > 0))
        return current;
      if (!Number.isFinite(entry.gradePointAverage)) {
        if (entry.subjects.some((s) => (s.credits ?? 0) > 0)) return current;
        continue;
      }
      if (!entry.subjects.length) return current;
      const seen = new Set<string>();
      for (const subject of entry.subjects) {
        const key = subject.curriculumSubjectId || subject.courseCode?.trim().toUpperCase();
        if (
          !key ||
          seen.has(key) ||
          subject.status === "WITHHELD" ||
          !Number.isFinite(subject.credits) ||
          !(Number(subject.credits) > 0) ||
          !Number.isFinite(subject.gradePoint)
        )
          return current;
        seen.add(key);
        courses.set(key, subject);
      }
    }
    let credits = 0,
      points = 0;
    for (const course of courses.values()) {
      credits += course.credits!;
      points += course.credits! * course.gradePoint!;
    }
    if (!credits) return current;
    return {
      ...current,
      cumulativeGradePointAverage: round(
        points / credits,
        target.decimalPlaces ?? 2,
        target.roundingMode ?? "HALF_UP",
      ),
    };
  });
}
