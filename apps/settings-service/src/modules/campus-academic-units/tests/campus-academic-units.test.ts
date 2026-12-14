import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryCampusAcademicUnitRepository } from "../campus-academic-units.repository";
import { validateAcademicUnitCreateInput } from "../campus-academic-units.validator";

test("academic units are separate tenant and campus scoped records", async () => {
  const repository = new InMemoryCampusAcademicUnitRepository();
  const school = await repository.create("tenant_one", "campus_main", {
    name: "CBSE School",
    type: "SCHOOL",
    curriculumOrAffiliationId: "CBSE",
    affiliationName: "CBSE, New Delhi",
    affiliationNumber: "830123",
  });
  await repository.create("tenant_one", "campus_main", {
    name: "PU College",
    type: "PU",
    curriculumOrAffiliationId: "KARNATAKA_PUE",
  });
  assert.equal(school.code.startsWith("UNIT-"), true);
  assert.equal(school.affiliationName, "CBSE, New Delhi");
  assert.equal(school.affiliationNumber, "830123");
  assert.equal((await repository.list("tenant_one", { campusId: "campus_main" })).length, 2);
  assert.equal((await repository.list("tenant_two", { campusId: "campus_main" })).length, 0);
});

test("academic unit affiliation display fields can be edited or cleared", async () => {
  const repository = new InMemoryCampusAcademicUnitRepository();
  const school = await repository.create("tenant_one", "campus_main", {
    name: "CBSE School",
    type: "SCHOOL",
    curriculumOrAffiliationId: "CBSE",
    affiliationName: "CBSE, New Delhi",
    affiliationNumber: "830123",
  });
  const edited = await repository.update("tenant_one", school.id, {
    affiliationName: "Karnataka State Board",
    affiliationNumber: "",
  });
  assert.equal(edited?.affiliationName, "Karnataka State Board");
  assert.equal(edited?.affiliationNumber, "");
});

test("one campus can have two school units with different curricula", async () => {
  const repository = new InMemoryCampusAcademicUnitRepository();
  await repository.create("tenant_one", "campus_main", {
    name: "CBSE School",
    type: "SCHOOL",
    curriculumOrAffiliationId: "CBSE",
  });
  await repository.create("tenant_one", "campus_main", {
    name: "State School",
    type: "SCHOOL",
    curriculumOrAffiliationId: "STATE_BOARD",
  });
  assert.equal(
    (await repository.list("tenant_one", { campusId: "campus_main", type: "SCHOOL" })).length,
    2,
  );
  await assert.rejects(
    () =>
      repository.create("tenant_one", "campus_main", {
        name: "Duplicate CBSE Unit",
        type: "SCHOOL",
        curriculumOrAffiliationId: "CBSE",
      }),
    /already exists/,
  );
});

test("academic-unit updates reject duplicate affiliations and preserve the original record", async () => {
  const repository = new InMemoryCampusAcademicUnitRepository();
  const cbse = await repository.create("tenant_one", "campus_main", {
    name: "CBSE School",
    type: "SCHOOL",
    curriculumOrAffiliationId: "CBSE",
  });
  const stateBoard = await repository.create("tenant_one", "campus_main", {
    name: "State School",
    type: "SCHOOL",
    curriculumOrAffiliationId: "STATE_BOARD",
  });

  await assert.rejects(
    () =>
      repository.update("tenant_one", stateBoard.id, {
        curriculumOrAffiliationId: "CBSE",
      }),
    /already exists/,
  );
  assert.equal(
    (await repository.getById("tenant_one", stateBoard.id))?.curriculumOrAffiliationId,
    "STATE_BOARD",
  );
  assert.equal(
    (await repository.getById("tenant_one", cbse.id))?.curriculumOrAffiliationId,
    "CBSE",
  );
});

test("diploma and other academic unit types are accepted", () => {
  assert.equal(
    validateAcademicUnitCreateInput({
      name: "Polytechnic",
      type: "DIPLOMA",
      curriculumOrAffiliationId: "STATE_TECHNICAL_BOARD",
    }).type,
    "DIPLOMA",
  );
  assert.equal(
    validateAcademicUnitCreateInput({
      name: "Vocational Centre",
      type: "OTHER",
      curriculumOrAffiliationId: "INDEPENDENT",
    }).type,
    "OTHER",
  );
});

test("academic unit affiliation fields are optional, trimmed, and bounded", () => {
  const valid = validateAcademicUnitCreateInput({
    name: "State School",
    type: "SCHOOL",
    curriculumOrAffiliationId: "STATE_BOARD",
    affiliationName: " Karnataka State Board ",
    affiliationNumber: " KSEAB-2026 ",
  });
  assert.equal(valid.affiliationName, "Karnataka State Board");
  assert.equal(valid.affiliationNumber, "KSEAB-2026");
  let rejectsLongName = false;
  try {
    validateAcademicUnitCreateInput({
      name: "State School",
      type: "SCHOOL",
      curriculumOrAffiliationId: "STATE_BOARD",
      affiliationName: "x".repeat(161),
    });
  } catch (error) {
    rejectsLongName = error instanceof Error && /160 characters or fewer/.test(error.message);
  }
  assert.equal(rejectsLongName, true);
});
