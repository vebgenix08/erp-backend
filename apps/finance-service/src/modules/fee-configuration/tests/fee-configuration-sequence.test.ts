import assert from "node:assert/strict";
import test from "node:test";
import { feeSequenceFilter } from "../fee-configuration.repository";

test("fee sequence upsert uses its tenant-namespaced id as the lookup key", () => {
  assert.deepEqual(feeSequenceFilter("tenant_one", "structure:year_2026"), {
    _id: "tenant_one:structure:year_2026",
  });
  assert.deepEqual(feeSequenceFilter("tenant_two", "structure:year_2026"), {
    _id: "tenant_two:structure:year_2026",
  });
});
