import test from "node:test";
import assert from "node:assert/strict";
import { recipientPhone } from "../message-recipients";
test("parent notices never use a personal student phone as a fallback", () => {
  const student = { phone: "student", guardian: { phone: "parent" } };
  for (const kind of ["RECEIPT", "ABSENCE"]) {
    assert.equal(recipientPhone(student, kind), "parent");
    assert.equal(recipientPhone({ ...student, guardian: {} }, kind), "");
  }
  assert.equal(recipientPhone({ ...student, guardian: {} }, "BIRTHDAY"), "student");
});
