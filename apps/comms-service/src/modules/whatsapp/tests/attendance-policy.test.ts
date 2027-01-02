import test from "node:test";
import assert from "node:assert/strict";
import {
  parsePolicy,
  resolvePolicy,
  defaultPolicy,
  attendanceDecision,
} from "../attendance-policy";
import { compose } from "../whatsapp";
const policy = parsePolicy({
  ...defaultPolicy,
  campusId: "north",
  mode: "SESSION",
  afternoonStart: "13:10",
  graceMinutes: 10,
});
const scope = {
  day: "2027-01-02",
  kind: "ABSENCE",
  sessionId: "a",
  campusId: "north",
  academicYearId: "y",
  policy,
  search: "",
};
const person = {
  id: "student",
  name: "Aarav",
  phone: "9876543210",
  submitted: "2027-01-02T08:00:00Z",
  start: "13:10",
  end: "14:00",
};
test("campus overrides inherit and invalid checkpoints fail closed", () => {
  assert.equal(resolvePolicy([defaultPolicy, policy], "north"), policy);
  assert.equal(resolvePolicy([policy], "south"), defaultPolicy);
  for (const bad of [
    { mode: "invalid" },
    { graceMinutes: 21 },
    { maxDelayMinutes: -1 },
    { afternoonStart: "" },
    { afternoonStart: "24:00" },
  ])
    assert.throws(() => parsePolicy({ ...policy, ...bad }));
});
test("first, session and period keys suppress only the configured duplicates", () => {
  for (const mode of ["FIRST", "SESSION", "PERIOD"] as const) {
    const rule = { ...scope, policy: { ...policy, mode } };
    const one = compose("t", rule, [person], [])[0]!;
    const two = compose("t", { ...rule, sessionId: "b" }, [person], [])[0]!;
    const morning = compose(
      "t",
      { ...rule, sessionId: "c" },
      [{ ...person, start: "09:00", end: "10:00", submitted: "2027-01-02T04:00:00Z" }],
      [],
    )[0]!;
    assert.equal(one.id === two.id, mode !== "PERIOD");
    assert.equal(one.id === morning.id, mode === "FIRST");
    if (mode === "SESSION") {
      assert.match(one.message, /Afternoon/);
      assert.match(morning.message, /Morning/);
    }
  }
});
test("delayed, unsubmitted, disabled and future entries never trigger ordinary alerts", () => {
  const late = { ...person, submitted: "2027-01-03T05:00:00Z" };
  for (const p of [
    late,
    { ...person, submitted: "" },
    { ...person, submitted: "2027-01-02T03:00:00Z" },
  ])
    assert.equal(compose("t", scope, [p], []).length, 0);
  assert.equal(
    attendanceDecision(
      { ...policy, mode: "OFF" },
      scope.day,
      person.start,
      person.end,
      person.submitted,
      "a",
    ),
    null,
  );
  assert.match(
    compose("t", { ...scope, policy: { ...policy, historical: true } }, [late], [])[0]!.message,
    /Delayed/,
  );
});
