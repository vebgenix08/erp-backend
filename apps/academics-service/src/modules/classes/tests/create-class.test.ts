import { academicHierarchyFixture } from "../../../testing/academic-hierarchy.fixture";
import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryClassRepository } from "../classes.repository";
import { createClassUseCase } from "../use-cases";
import { createClassContext } from "./fixtures";

test("create class stores a tenant-scoped active record", async () => {
  const repository = new InMemoryClassRepository();
  const result = await createClassUseCase(
    {
      campusId: "campus_1",
      programId: "program_1",
      code: "CLIENT-CODE-MUST-BE-IGNORED",
      name: "First Year B.Sc",
    },
    createClassContext(),
    { repository, ...academicHierarchyFixture() },
  );

  assert.equal(result.code, "CLASS-001");
  assert.equal(result.programId, "program_1");
  assert.equal(result.status, "ACTIVE");
});

test("school and PU classes use standard levels and reject aliases of existing classes", async () => {
  for (const [type, alias, name] of [
    ["SCHOOL", "Grade 5", "Class 5"],
    ["PU", "1st Year", "I PUC"],
  ] as const) {
    const deps = {
      repository: new InMemoryClassRepository(),
      ...academicHierarchyFixture(),
      unitReader: async () => ({ type, status: "ACTIVE", campusId: "campus_1" }),
    };
    const create = (n: string) =>
      createClassUseCase(
        { campusId: "campus_1", programId: "program_1", name: n },
        createClassContext(),
        deps,
      );
    await assert.rejects(create("Semester 3"), /Choose/);
    assert.equal((await create(alias)).name, name);
    await assert.rejects(create(name), /already exists/);
  }
});
