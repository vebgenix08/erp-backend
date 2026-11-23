import { ValidationError } from "@school-erp/errors";
import type {
  ExaminationApprovalRole,
  ExaminationPassRule,
  ExaminationRoundingMode,
  ExaminationScoringModel,
  ExaminationSchemeComponent,
  ExaminationSchemeStatus,
} from "./examination-schemes.model";

const object = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown, field: string) => {
  const result = typeof value === "string" ? value.trim() : "";
  if (!result) throw new ValidationError([{ field, message: `${field} is required` }]);
  return result;
};
const optionalText = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;
const number = (value: unknown, field: string, minimum: number, maximum: number) => {
  const result = Number(value);
  if (!Number.isFinite(result) || result < minimum || result > maximum) {
    throw new ValidationError([
      { field, message: `${field} must be between ${minimum} and ${maximum}` },
    ]);
  }
  return result;
};
const boolean = (value: unknown, field: string, defaultValue: boolean) => {
  if (value === undefined) return defaultValue;
  if (typeof value !== "boolean")
    throw new ValidationError([{ field, message: `${field} must be true or false` }]);
  return value;
};
const oneOf = <Value extends string>(value: unknown, field: string, values: readonly Value[]) => {
  if (typeof value !== "string" || !values.includes(value as Value))
    throw new ValidationError([{ field, message: `${field} is invalid` }]);
  return value as Value;
};

function components(value: unknown): ExaminationSchemeComponent[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new ValidationError([
      { field: "components", message: "add between 1 and 100 result components" },
    ]);
  const codes = new Set<string>();
  const ids = new Set<string>();
  const result = value.map((item, index) => {
    const row = object(item);
    const field = `components.${index}`;
    const code = text(row.code, `${field}.code`).toLocaleUpperCase();
    const id = optionalText(row.id) ?? `component-${index + 1}`;
    if (codes.has(code) || ids.has(id))
      throw new ValidationError([
        { field: "components", message: "component codes and ids must be unique" },
      ]);
    codes.add(code);
    ids.add(id);
    const maximumMarks = number(row.maximumMarks, `${field}.maximumMarks`, 0.01, 1000000);
    const passingMarks = number(row.passingMarks, `${field}.passingMarks`, 0, maximumMarks);
    const weightagePercentage = number(
      row.weightagePercentage,
      `${field}.weightagePercentage`,
      0,
      100,
    );
    return {
      id,
      code,
      name: text(row.name, `${field}.name`),
      maximumMarks,
      passingMarks,
      weightagePercentage,
      mandatory: boolean(row.mandatory, `${field}.mandatory`, true),
    };
  });
  const totalWeight = result.reduce((sum, item) => sum + item.weightagePercentage, 0);
  if (Math.abs(totalWeight - 100) > 0.01)
    throw new ValidationError([
      { field: "components", message: "component weightages must total exactly 100%" },
    ]);
  return result;
}

function gradeBands(value: unknown, scoringModel: ExaminationScoringModel) {
  if (scoringModel === "PASS_FAIL" && (value === undefined || value === null)) return [];
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new ValidationError([
      { field: "gradeBands", message: "add at least one grade band for this scoring model" },
    ]);
  const codes = new Set<string>();
  const rows = value.map((item, index) => {
    const row = object(item);
    const field = `gradeBands.${index}`;
    const id = optionalText(row.id) ?? `grade-${index + 1}`;
    const code = text(row.code, `${field}.code`).toLocaleUpperCase();
    if (codes.has(code))
      throw new ValidationError([{ field: "gradeBands", message: "grade codes must be unique" }]);
    codes.add(code);
    const minimumPercentage = number(row.minimumPercentage, `${field}.minimumPercentage`, 0, 100);
    const maximumPercentage = number(row.maximumPercentage, `${field}.maximumPercentage`, 0, 100);
    if (maximumPercentage < minimumPercentage)
      throw new ValidationError([
        { field: `${field}.maximumPercentage`, message: "maximum cannot be below minimum" },
      ]);
    const gradePoint =
      row.gradePoint === undefined || row.gradePoint === null
        ? undefined
        : number(row.gradePoint, `${field}.gradePoint`, 0, 100);
    return {
      id,
      code,
      label: text(row.label, `${field}.label`),
      minimumPercentage,
      maximumPercentage,
      ...(gradePoint === undefined ? {} : { gradePoint }),
    };
  });
  const ordered = [...rows].sort((left, right) => left.minimumPercentage - right.minimumPercentage);
  if (ordered[0]?.minimumPercentage !== 0 || ordered.at(-1)?.maximumPercentage !== 100)
    throw new ValidationError([
      { field: "gradeBands", message: "grade bands must cover the full 0–100% result range" },
    ]);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1]!;
    const current = ordered[index]!;
    if (current.minimumPercentage < previous.maximumPercentage)
      throw new ValidationError([
        { field: "gradeBands", message: "grade percentage bands cannot overlap" },
      ]);
    if (current.minimumPercentage - previous.maximumPercentage > 0.02)
      throw new ValidationError([
        { field: "gradeBands", message: "grade percentage bands cannot leave a result gap" },
      ]);
  }
  return rows;
}

export function validateSaveExaminationScheme(value: unknown) {
  const input = object(value);
  const scoringModel = oneOf(input.scoringModel, "scoringModel", [
    "MARKS",
    "CREDITS",
    "PASS_FAIL",
  ] as const) as ExaminationScoringModel;
  const resultAggregation = oneOf(
    input.resultAggregation ?? (scoringModel === "CREDITS" ? "CREDIT_WEIGHTED" : "EQUAL_SUBJECT"),
    "resultAggregation",
    ["EQUAL_SUBJECT", "TOTAL_MARKS", "CREDIT_WEIGHTED"] as const,
  );
  const approvalRoles = Array.isArray(input.approvalRoles)
    ? input.approvalRoles.map((role, index) =>
        oneOf(role, `approvalRoles.${index}`, [
          "PRINCIPAL",
          "VICE_PRINCIPAL",
          "DEAN",
          "HOD",
          "ACADEMIC_COORDINATOR",
          "TENANT_ADMIN",
        ] as const),
      )
    : [];
  if (approvalRoles.length === 0 || new Set(approvalRoles).size !== approvalRoles.length)
    throw new ValidationError([
      { field: "approvalRoles", message: "choose one or more unique result approver roles" },
    ]);
  const componentRows = components(input.components);
  const passRule = oneOf(input.passRule, "passRule", [
    "OVERALL",
    "EACH_COMPONENT",
  ] as const) as ExaminationPassRule;
  if (passRule === "EACH_COMPONENT" && componentRows.some((item) => !item.mandatory))
    throw new ValidationError([
      {
        field: "passRule",
        message: "each-component pass rules require every component to be mandatory",
      },
    ]);
  const gradeRows = gradeBands(input.gradeBands, scoringModel);
  if (scoringModel === "CREDITS" && gradeRows.some((band) => band.gradePoint === undefined))
    throw new ValidationError([
      { field: "gradeBands", message: "credit-based results require a grade point on every band" },
    ]);
  const decimalPlaces = Number(input.decimalPlaces ?? 0);
  if (!Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 4)
    throw new ValidationError([
      { field: "decimalPlaces", message: "decimalPlaces must be a whole number from 0 to 4" },
    ]);
  return {
    ...(optionalText(input.id) ? { id: optionalText(input.id)! } : {}),
    campusId: text(input.campusId, "campusId"),
    academicYearId: text(input.academicYearId, "academicYearId"),
    ...(optionalText(input.academicUnitId)
      ? { academicUnitId: optionalText(input.academicUnitId)! }
      : {}),
    ...(optionalText(input.programId) ? { programId: optionalText(input.programId)! } : {}),
    name: text(input.name, "name"),
    scoringModel,
    resultAggregation,
    passRule,
    overallPassPercentage: number(
      input.overallPassPercentage ?? 0,
      "overallPassPercentage",
      0,
      100,
    ),
    decimalPlaces,
    roundingMode: oneOf(input.roundingMode ?? "HALF_UP", "roundingMode", [
      "HALF_UP",
      "HALF_EVEN",
      "DOWN",
      "UP",
    ] as const) as ExaminationRoundingMode,
    components: componentRows,
    gradeBands: gradeRows,
    approvalRoles: approvalRoles as ExaminationApprovalRole[],
    moderationRequired: boolean(input.moderationRequired, "moderationRequired", true),
    absentTreatment: oneOf(input.absentTreatment ?? "WITHHOLD", "absentTreatment", [
      "ZERO",
      "WITHHOLD",
    ] as const),
    exemptTreatment: oneOf(input.exemptTreatment ?? "WITHHOLD", "exemptTreatment", [
      "EXCLUDE",
      "ZERO",
      "WITHHOLD",
    ] as const),
    ...(input.expectedVersion === undefined
      ? {}
      : {
          expectedVersion: number(input.expectedVersion, "expectedVersion", 1, 2147483647),
        }),
  };
}

export function validateExaminationSchemePage(value: unknown) {
  const input = object(value);
  const status =
    input.status === undefined
      ? undefined
      : (oneOf(input.status, "status", [
          "DRAFT",
          "ACTIVE",
          "INACTIVE",
        ] as const) as ExaminationSchemeStatus);
  const page = Number(input.page ?? 1);
  const pageSize = Number(input.pageSize ?? 25);
  if (!Number.isInteger(page) || page < 1)
    throw new ValidationError([{ field: "page", message: "page must be a positive integer" }]);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100)
    throw new ValidationError([{ field: "pageSize", message: "pageSize must be from 1 to 100" }]);
  return {
    ...(optionalText(input.campusId) ? { campusId: optionalText(input.campusId)! } : {}),
    ...(optionalText(input.academicYearId)
      ? { academicYearId: optionalText(input.academicYearId)! }
      : {}),
    ...(optionalText(input.programId) ? { programId: optionalText(input.programId)! } : {}),
    ...(optionalText(input.search) ? { search: optionalText(input.search)! } : {}),
    ...(status ? { status } : {}),
    page,
    pageSize,
  };
}
