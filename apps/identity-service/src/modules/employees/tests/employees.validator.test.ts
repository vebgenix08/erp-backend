import assert from "node:assert/strict";
import test from "node:test";
import { validateEmployeeCreate, validateEmployeeUpdate } from "../employees.validator";

const createInput = {
  fullName: "Riya Menon",
  staffCategory: "TEACHING",
  staffType: "TEACHER",
  employmentType: "FULL_TIME",
  primaryCampusId: "campus_1",
  campusIds: ["campus_1"],
  joiningDate: "2026-06-01T00:00:00.000Z",
  loginEnabled: false,
  roleIds: [],
  scopeType: "CAMPUS",
};

test("employee date of birth accepts a real calendar date without shifting its day", () => {
  const employee = validateEmployeeCreate({ ...createInput, dateOfBirth: "2000-02-29" });
  assert.equal(employee.dateOfBirth?.toISOString(), "2000-02-29T00:00:00.000Z");
});

test("employee date of birth rejects impossible calendar dates", () => {
  assert.throws(() => validateEmployeeCreate({ ...createInput, dateOfBirth: "2001-02-29" }));
  assert.throws(() => validateEmployeeUpdate({ dateOfBirth: "2026-13-01" }));
});

test("employee date of birth can be cleared from the edit form", () => {
  assert.equal(validateEmployeeUpdate({ dateOfBirth: null }).dateOfBirth, null);
});
