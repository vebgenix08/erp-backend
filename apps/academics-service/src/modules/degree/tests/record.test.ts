import test from "node:test";
import assert from "node:assert/strict";
import { decorateCourses, publishedCourses, type Course } from "../published";
import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";
test("later published attempts close a prior backlog without changing its marks", () => {
  const first = { courseKey: "CS101", resultId: "1", offeringId: "A", status: "FAIL" } as Course;
  const second = { ...first, resultId: "2", status: "PASS" as const };
  const rows = decorateCourses([first, second], []);
  assert.equal(rows[0]?.status, "FAIL");
  assert.ok(!rows.some((r) => r.eligible));
  assert.ok(decorateCourses([first], [])[0]?.eligible);
  assert.ok(
    !decorateCourses([first, { ...second, status: "WITHHELD" }], []).some((r) => r.eligible),
  );
});
test("a student keeps two published years and only current published credits count", async () => {
  const store = new InMemoryPlanningStore();
  for (let i = 1; i <= 3; i++) {
    const id = String(i),
      base = {
        id,
        _id: id,
        tenantId: "t",
        campusId: "c",
        studentId: "student",
        academicYearId: "year" + id,
        programId: "p",
        eventId: id,
        resultVersion: 1,
        status: "ACTIVE",
      };
    await store.insert("examination_events", "t", {
      ...base,
      name: "Semester " + i,
      status: "RESULTS_PUBLISHED",
    });
    await store.insert("examination_candidates", "t", { ...base, classId: "class" + id });
    await store.insert("examination_result_runs", "t", {
      ...base,
      status: i === 3 ? "APPROVED" : "PUBLISHED",
      publishedAt: "202" + i + "-05-01T00:00:00Z",
    });
    await store.insert("examination_results", "t", {
      ...base,
      runId: id,
      candidateId: id,
      status: "PASS",
      gradePointAverage: 6 + i,
      subjects: [
        {
          subjectName: "Mathematics " + id,
          courseCode: "M" + id,
          curriculumSubjectId: "subject" + id,
          subjectOfferingId: id,
          credits: 4,
          gradePoint: 6 + i,
          status: "PASS",
        },
      ],
    });
  }
  const rows = await publishedCourses(store, "t", "student", "p", "c");
  assert.equal(rows.length, 2);
  assert.equal(rows[1]?.cumulativeGradePointAverage, 7.5);
  assert.equal((await publishedCourses(store, "t", "student", "other", "c")).length, 0);
});
