import assert from "node:assert/strict";
import test from "node:test";
import { highestTrailingSequence } from "../numbering-engine.repository";

test("finds the largest migrated sequence across historical number formats", () => {
  assert.equal(
    highestTrailingSequence([
      "ADM/2026-2027/000001",
      "ADM/26-27/0667",
      "FEE_26-27_RCP_000293",
      "unsequenced",
      null,
    ]),
    667,
  );
});
