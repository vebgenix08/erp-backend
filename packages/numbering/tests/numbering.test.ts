import assert from "node:assert/strict";
import test from "node:test";
import { formatNumber } from "../src";

test("formats a configurable document number", () => {
  assert.equal(
    formatNumber({ format: "STU/{YEAR}/{SEQUENCE}", padding: 6 }, 1, {
      at: new Date("2026-07-28T00:00:00Z"),
    }),
    "STU/2026/000001",
  );
});

test("formats academic year and campus tokens", () => {
  assert.equal(
    formatNumber({ format: "RCP/{CAMPUS_CODE}/{ACADEMIC_YEAR}/{SEQUENCE}", padding: 5 }, 42, {
      campusCode: "MAIN",
      academicYearCode: "26-27",
    }),
    "RCP/MAIN/26-27/00042",
  );
});

test("formats short academic year receipt numbers in the established format", () => {
  assert.equal(
    formatNumber({ format: "RCP/{ACADEMIC_YEAR_SHORT}/{SEQUENCE}", padding: 6 }, 4, {
      academicYearCode: "2026-2027",
    }),
    "RCP/26-27/000004",
  );
  assert.equal(
    formatNumber({ format: "RCP/{ACADEMIC_YEAR_SHORT}/{SEQUENCE}", padding: 6 }, 5, {
      academicYearCode: "2026-27",
    }),
    "RCP/26-27/000005",
  );
});
