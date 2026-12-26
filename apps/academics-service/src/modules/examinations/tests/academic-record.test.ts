import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";
import { enrichAcademicResults, catalogueCourseCode } from "../academic-record";

const course = (courseCode: string, credits: number, gradePoint: number) => ({
  courseCode,
  curriculumSubjectId: courseCode,
  subjectOfferingId: courseCode,
  subjectName: courseCode,
  credits,
  gradePoint,
  status: "PASS" as const,
  components: [],
});
const makeRow = (eventId: string, version: number, subjects: ReturnType<typeof course>[]) => ({
  tenantId: "institution",
  eventId,
  studentId: "student",
  candidateId: "candidate",
  programId: "science",
  runId: eventId + version,
  resultVersion: version,
  status: "PASS" as const,
  gradePointAverage: 8,
  subjects,
});
const run = (eventId: string, resultVersion: number, date: string) => ({
  tenantId: "institution",
  eventId,
  resultVersion,
  id: eventId + resultVersion,
  campusId: "main",
  status: "PUBLISHED" as const,
  publishedAt: date,
  schemeId: "scheme",
  schemeVersion: 1,
});
test("CGPA weights credits across years and excludes old versions, future, draft, unrelated and repeated courses", async () => {
  const store = new InMemoryPlanningStore();
  const current = makeRow("second", 1, [course("MA", 4, 9), course("CS", 2, 6)]);
  for (const [i, [event, version, date]] of (
    [
      ["first", 1, "2025-01-01"],
      ["first", 2, "2025-02-01"],
      ["future", 1, "2028-02-01"],
      ["draft", 1, "2025-04-01"],
      ["other", 1, "2025-03-01"],
      ["campus", 1, "2025-04-01"],
    ] as const
  ).entries()) {
    const meta = run(event, version, date);
    await store.insert("examination_result_runs", "institution", {
      ...meta,
      _id: meta.id,
      ...(event === "draft" ? { status: "APPROVED" } : {}),
      ...(event === "campus" ? { campusId: "other" } : {}),
    });
    const record = makeRow(event, version, [
      course("MA", 4, 4),
      course("DS", 3, version === 2 ? 8 : 1),
    ]);
    await store.insert("examination_results", "institution", {
      ...record,
      _id: String(i),
      id: String(i),
      ...(event === "other" ? { programId: "commerce" } : {}),
    });
  }
  const [result] = await enrichAcademicResults(
    store,
    "institution",
    "main",
    [current],
    [run("second", 1, "2026-01-01")],
  );
  assert.equal(result?.cumulativeGradePointAverage, 8);
  const incomplete = makeRow("second", 1, [course("MA", 0, 8)]);
  const [invalid] = await enrichAcademicResults(
    store,
    "institution",
    "main",
    [incomplete],
    [run("second", 1, "2026-01-01")],
  );
  assert.equal(invalid?.cumulativeGradePointAverage, undefined);
});
test("suppresses a historical partial grade only on the withheld subject without mutating it", async () => {
  const old = {
    ...course("BCA201", 4, 7),
    grade: "B+",
    percentage: 63.33,
    status: "WITHHELD" as const,
  };
  const row = {
    ...makeRow("second", 1, []),
    subjects: [old, course("BCA202", 3, 9)],
    status: "WITHHELD" as const,
  };
  const [result] = await enrichAcademicResults(
    new InMemoryPlanningStore(),
    "institution",
    "main",
    [row],
    [run("second", 1, "2026-01-01")],
  );
  const subject = result?.subjects[0];
  if (subject?.status !== "WITHHELD") throw new Error("Expected a withheld course");
  assert.equal(subject.gradePoint, undefined);
  assert.equal(subject.percentage, undefined);
  assert.equal(subject.grade, undefined);
  assert.equal(result?.subjects[1]?.gradePoint, 9);
  assert.equal(old.grade, "B+");
});

test("historical results use the local code first and catalogue as fallback", async () => {
  const store = new InMemoryPlanningStore();
  for (const id of ["a", "b"]) {
    await store.insert("subject_offerings", "institution", {
      _id: id,
      id,
      tenantId: "institution",
      campusId: "main",
      curriculumSubjectId: id,
    });
    await store.insert("curriculum_subjects", "institution", {
      _id: id,
      id,
      tenantId: "institution",
      subjectCatalogueId: id,
      ...(id === "a" ? { localSubjectCode: "CH101" } : {}),
    });
    await store.insert("subject_catalogue", "institution", {
      _id: id,
      id,
      tenantId: "institution",
      code: "SC" + id,
    });
  }
  const row = makeRow("first", 1, []);
  const legacy = {
    ...row,
    subjects: ["a", "b"].map((subjectOfferingId) => ({
      subjectOfferingId,
      subjectName: "Science",
      status: "PASS" as const,
      components: [],
    })),
  };
  const [loaded] = await enrichAcademicResults(store, "institution", "main", [legacy], []);
  assert.deepEqual(
    loaded?.subjects.map((s) => (s as { courseCode?: string }).courseCode),
    ["CH101", "SCb"],
  );
});

test("document course codes exclude generated catalogue identifiers only", () => {
  const id = "subject_catalogue_3a797ffa-63b0-4b64-bf1f-1a56c2d981b2";
  assert.equal(catalogueCourseCode({ id, code: "SUB-D981B2" }), "");
  assert.equal(catalogueCourseCode({ id, code: "SUB-000001" }), "SUB-000001");
  assert.equal(catalogueCourseCode({ id, code: " PHY 101 " }), "PHY 101");
});
