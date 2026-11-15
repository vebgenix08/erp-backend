import assert from "node:assert/strict";
import test from "node:test";
import { indiaCalendarDate, indiaDayBounds, paymentDateBoundary } from "../../../lib/india-date";

test("finance dashboard day follows India local calendar date", () => {
  assert.equal(indiaCalendarDate(new Date("2026-11-15T20:00:00.000Z")), "2026-11-16");
  assert.equal(indiaCalendarDate(new Date("2026-11-15T17:00:00.000Z")), "2026-11-15");
});

test("date-only payment filters use inclusive India calendar dates", () => {
  const { start, end } = indiaDayBounds("2026-11-16");
  assert.equal(start.toISOString(), "2026-11-15T18:30:00.000Z");
  assert.equal(end.toISOString(), "2026-11-16T18:30:00.000Z");
  assert.equal(paymentDateBoundary("2026-11-16", "from").toISOString(), start.toISOString());
  assert.equal(paymentDateBoundary("2026-11-16", "to").toISOString(), end.toISOString());
});
