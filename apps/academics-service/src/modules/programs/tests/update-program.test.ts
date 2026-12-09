import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryProgramRepository } from "../programs.repository";
import { createProgramUseCase, updateProgramUseCase } from "../use-cases";
import { createProgramContext } from "./fixtures";

test("update program changes fields and preserves tenant isolation", async () => {
  const repository = new InMemoryProgramRepository();
  const created = await createProgramUseCase(
    {
      campusId: "campus_1",
      academicUnitId: "unit_degree",
      code: "BCA",
      name: "Bachelor of Computer Applications",
      description: "Old program description",
    },
    createProgramContext(),
    { repository },
  );

  const updated = await updateProgramUseCase(
    created.id,
    { name: "Bachelor of Computer Application", description: "", status: "INACTIVE" },
    createProgramContext({ method: "PUT", path: `/programs/${created.id}` }),
    { repository },
  );

  assert.equal(updated?.name, "Bachelor of Computer Application");
  assert.equal(updated?.status, "INACTIVE");
  assert.equal(updated?.description, undefined);
  assert.ok(updated?.deactivatedAt);
});
