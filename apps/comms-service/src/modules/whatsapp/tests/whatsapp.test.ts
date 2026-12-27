import test from "node:test";
import assert from "node:assert/strict";
import { reviewed, compose, requireAdmin, selection, whatsAppPhone } from "../whatsapp";
const scope = selection({ campusId: "c", academicYearId: "y", kind: "RECEIPT", day: "2026-12-27" });
const persons = [{ id: "student", name: "Riya", phone: "9876543210" }];
const payments = [{ id: "p", studentId: "student", amount: 12500, receipt: "RCP/27/001" }];
test("receipt previews bind payment, tenant, student and phone", () => {
  const row = compose("a", scope, persons, payments)[0]!;
  assert.ok(row.message.includes("125.00"));
  assert.ok(!row.recipient.includes("9876"));
  assert.notEqual(row.key, compose("b", scope, persons, payments)[0]?.key);
  assert.notEqual(
    row.key,
    compose("a", scope, [{ ...persons[0]!, phone: "9876543211" }], payments)[0]?.key,
  );
  assert.equal(compose("a", scope, [], payments).length, 0);
});
test("invalid phones, dates and non-admin access are rejected", () => {
  assert.equal(whatsAppPhone("abc"), "");
  assert.equal(whatsAppPhone("+91 98765 43210"), "919876543210");
  assert.throws(() => selection({ ...scope, day: "2026-02-30" }));
  assert.throws(() =>
    requireAdmin({
      userId: "u",
      tenantId: "t",
      authContext: { user: { role: "TEACHER" } },
    } as never),
  );
});
test("daily absence and birthday notices have separate scopes", () => {
  const absent = compose(
    "a",
    { ...scope, kind: "ABSENCE" },
    [{ ...persons[0]!, detail: "Science" }],
    [],
  )[0]!;
  const birthday = compose("a", { ...scope, kind: "BIRTHDAY" }, persons, [])[0]!;
  assert.notEqual(absent.id, birthday.id);
  assert.match(absent.message, /Science/);
  assert.match(birthday.message, /Happy birthday/);
});

test("bulk submission requires a fresh, reviewed, unique set of valid recipients", () => {
  const rows = compose("tenant", scope, persons, payments),
    key = rows[0]!.key;
  assert.equal(reviewed(rows, [key])[0]?.paymentId, "p");
  for (const keys of [[], [key, key], [key, "stale"], new Array(101).fill(key), null])
    assert.throws(() => reviewed(rows, keys));
  assert.throws(() => reviewed([{ ...rows[0]!, ready: false }], [key]));
});
