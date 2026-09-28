import { ValidationError } from "@school-erp/errors";
import type { TeacherDepartmentWorkspaceInput } from "./teacher-department.model";

export function validateTeacherDepartmentInput(value: unknown): TeacherDepartmentWorkspaceInput {
  const input =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const errors: Array<{ field: string; message: string }> = [];
  const optional = (field: string) => {
    const raw = input[field];
    if (raw === undefined || raw === null || raw === "") return undefined;
    if (typeof raw !== "string" || !raw.trim()) {
      errors.push({ field, message: `${field} must be a non-empty string` });
      return undefined;
    }
    return raw.trim();
  };
  const academicYearId = optional("academicYearId");
  const responsibilityId = optional("responsibilityId");
  const campusId = optional("campusId");
  const date = optional("date");
  const dateFrom = optional("dateFrom");
  const dateTo = optional("dateTo");
  for (const [field, candidate] of [
    ["date", date],
    ["dateFrom", dateFrom],
    ["dateTo", dateTo],
  ] as const) {
    if (candidate && !/^\d{4}-\d{2}-\d{2}$/.test(candidate)) {
      errors.push({ field, message: `${field} must use YYYY-MM-DD` });
    }
  }
  if (dateFrom && dateTo && dateFrom > dateTo) {
    errors.push({ field: "dateTo", message: "dateTo must be on or after dateFrom" });
  }
  if (errors.length) throw new ValidationError(errors);
  return {
    ...(academicYearId ? { academicYearId } : {}),
    ...(responsibilityId ? { responsibilityId } : {}),
    ...(campusId ? { campusId } : {}),
    ...(date ? { date } : {}),
    ...(dateFrom ? { dateFrom } : {}),
    ...(dateTo ? { dateTo } : {}),
  };
}
