import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import {
  InMemoryEventPublisher,
  publishParentNotice,
  type ParentNoticeEvent,
} from "@school-erp/events";
import {
  currentGrant,
  correctionAllowed,
  automaticSelection,
  eligibleParents,
  reviewed,
  compose,
  requireAdmin,
  selection,
  whatsAppPhone,
} from "../whatsapp";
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
  assert.ok(absent.message.startsWith("*Attendance notice*\n\nDear Parent or Guardian,"));
  assert.ok(absent.message.includes("Riya was marked *absent*"));
  assert.ok(absent.message.includes("*Date:* 27 Dec 2026\n*Class or subject:* Science"));
  assert.ok(!absent.message.includes(persons[0]!.phone));
  const later = compose("a", { ...scope, kind: "ABSENCE" }, persons, [])[0]!;
  assert.equal(later.id, absent.id);
  assert.ok(later.message.includes("Scheduled class"));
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

const now = new Date("2026-12-27T10:00:00Z");
const linked = {
  _id: "t",
  tenantId: "t",
  enabled: true,
  state: "CONNECTED",
  generation: "g",
  receiptsSince: now,
};
const event: ParentNoticeEvent = {
  id: "notice",
  source: "erp.finance",
  type: "finance.payment.recorded.v1",
  tenantId: "t",
  occurredAt: now.toISOString(),
  data: { day: "2026-12-25", campusId: "c", academicYearId: "y", recordId: "payment-101" },
};
test("automated receipts carry the exact payment ID and the actual backdated payment day", async () => {
  const publisher = new InMemoryEventPublisher();
  const payment = {
    id: "payment-101",
    tenantId: "t",
    campusId: "c",
    academicYearId: "y",
    studentName: "Private",
    amountMinor: 50000,
  };
  await publishParentNotice(
    "finance.payment.recorded.v1",
    payment,
    event.data.day,
    now.toISOString(),
    publisher,
  );
  assert.deepEqual(publisher.events[0]?.data, event.data);
  const selection = automaticSelection(publisher.events[0] as ParentNoticeEvent, linked, now);
  assert.equal(selection?.paymentId, "payment-101");
  assert.equal(selection?.day, "2026-12-25");
  assert.equal(selection?.kind, "RECEIPT");
});
test("no automation for disabled, stale, cross-tenant, disconnected or pre-opt-in events", () => {
  for (const link of [
    null,
    { ...linked, tenantId: "x" },
    { ...linked, enabled: false },
    { ...linked, state: "DISCONNECTED" },
    { ...linked, receiptsSince: new Date(+now + 1) },
  ])
    assert.equal(automaticSelection(event, link, now), null);
  assert.equal(automaticSelection(event, linked, new Date(+now + 3600000)), null);
  assert.throws(() => automaticSelection({ ...event, source: "erp.academics" }, linked, now));
  assert.throws(() => automaticSelection({ ...event, type: "birthday" as never }, linked, now));
});
test("attendance is separately opted in, limited to the submitted class and deduplicated by day", () => {
  const absence = {
    ...event,
    source: "erp.academics",
    type: "academics.attendance.submitted.v1" as const,
  };
  assert.equal(automaticSelection(absence, linked, now), null);
  const first = automaticSelection(absence, { ...linked, absencesSince: now }, now)!;
  assert.equal(first.sessionId, event.data.recordId);
  const rows = compose("t", first, [...persons, { id: "other", name: "Anil", phone: "" }], []);
  assert.equal(eligibleParents(rows, new Set()).length, 1);
  const later = compose("t", { ...first, sessionId: "next" }, persons, []);
  assert.equal(eligibleParents(later, new Set([rows[0]!.id])).length, 0);
  assert.notEqual(compose("t", { ...first, day: "2026-12-26" }, persons, [])[0]?.id, rows[0]?.id);
});

test("links created before access or under a revoked grant are inactive", () => {
  const link = {
    _id: "north",
    tenantId: "north",
    state: "CONNECTED",
    enabled: true,
    grantVersion: "first",
  };
  assert.equal(currentGrant(link, "first"), true);
  assert.equal(currentGrant(link, null), false);
  assert.equal(currentGrant(link, "second"), false);
  assert.equal(currentGrant({ ...link, enabled: false }, "first"), false);
  assert.equal(currentGrant({ ...link, grantVersion: "" }, "first"), false);
});

test("correction requires a sent absence for the same tenant, student and guardian", () => {
  const original = { ...scope, kind: "ABSENCE", sessionId: "lesson", absentStudentId: "student" };
  const person = { ...persons[0]!, detail: "Mathematics" };
  const prior = compose("t", original, [person], [])[0]!;
  const corrected = compose("t", { ...original, correctionVersion: 2 }, [person], [])[0]!;
  assert.notEqual(prior.id, corrected.id);
  assert.match(corrected.message, /Absent.*Present/);
  const job = {
    _id: prior.id,
    tenantId: "t",
    automatic: true,
    state: "SUBMITTED",
    kind: "ABSENCE",
    scope: original,
    recipientHash: createHash("sha256")
      .update(JSON.stringify(["t", prior.phone]))
      .digest("hex"),
  };
  assert.equal(correctionAllowed(job, corrected, "t"), true);
  for (const state of ["FAILED", "UNKNOWN", "QUEUED", "SCHEDULED", "CANCELLED"])
    assert.equal(correctionAllowed({ ...job, state }, corrected, "t"), false);
  assert.equal(correctionAllowed(job, { ...corrected, phone: "changed" }, "t"), false);
  assert.equal(correctionAllowed(job, corrected, "other"), false);
  assert.equal(correctionAllowed(job, { ...corrected, studentId: "other" }, "t"), false);
});
