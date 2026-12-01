import assert from "node:assert/strict";
import test from "node:test";
import { institutionDate } from "../examinations-date";

test("institutionDate follows the institution calendar across UTC midnight", () => {
  assert.equal(institutionDate(new Date("2026-12-01T18:29:59.999Z")), "2026-12-01");
  assert.equal(institutionDate(new Date("2026-12-01T18:30:00.000Z")), "2026-12-02");
});
