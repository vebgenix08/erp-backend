import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";
import { ownsCurrentSection } from "../class-responsibility";

test("student credential access follows current section ownership and year", async () => {
  const store = new InMemoryPlanningStore();
  const target = {
    academicYearId: "y1",
    campusId: "north",
    classId: "bca",
    sectionId: "a",
    programId: "prog",
  };
  const now = new Date("2026-12-26T07:00:00Z");
  await store.insert("academic_responsibilities", "t1", {
    ...target,
    _id: "r1",
    id: "r1",
    academicLevelId: "bca",
    tenantId: "t1",
    employeeId: "t",
    responsibilityType: "CLASS_TEACHER",
    status: "ACTIVE",
    effectiveFrom: new Date("2026-12-26T04:00:00Z"),
    effectiveUntil: new Date("2027-01-02T00:00:00Z"),
  });
  assert.equal(await ownsCurrentSection("t1", "t", target, store, now), true);
  for (const field of Object.keys(target))
    assert.equal(
      await ownsCurrentSection("t1", "t", { ...target, [field]: "other" }, store, now),
      false,
    );
  assert.equal(await ownsCurrentSection("t1", "other", target, store, now), false);
  assert.equal(await ownsCurrentSection("t2", "t", target, store, now), false);
  assert.equal(
    await ownsCurrentSection("t1", "t", target, store, new Date("2027-01-03T00:00:00Z")),
    false,
  );
});
