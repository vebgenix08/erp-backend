import { BadRequestError } from "@school-erp/errors";
import type {
  NumberingPolicyInput,
  NumberingReset,
  NumberingScope,
  NumberingStream,
} from "./numbering.model";
const streams: NumberingStream[] = [
  "ENQUIRY",
  "APPLICATION",
  "ADMISSION",
  "STUDENT_REGISTRATION",
  "CLASS_REGISTER",
  "ROLL_NUMBER",
  "EMPLOYEE",
  "FEE_ORDER",
  "INVOICE",
  "PAYMENT",
  "RECEIPT",
  "BONAFIDE_CERTIFICATE",
  "STUDY_CERTIFICATE",
  "TRANSFER_CERTIFICATE",
  "STUDENT_ID_CARD",
];
const scopes: NumberingScope[] = [
  "TENANT",
  "CAMPUS",
  "ACADEMIC_YEAR",
  "PROGRAM",
  "CLASS",
  "SECTION",
];
const resets: NumberingReset[] = ["NEVER", "ACADEMIC_YEAR", "CALENDAR_YEAR", "MONTHLY"];
export function validateNumberingPolicy(input: unknown): NumberingPolicyInput {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new BadRequestError("numbering policy input is required");
  const v = input as Record<string, unknown>;
  const stream = String(v.stream ?? "").toUpperCase() as NumberingStream;
  const scope = String(v.scope ?? "").toUpperCase() as NumberingScope;
  const reset = String(v.reset ?? "").toUpperCase() as NumberingReset;
  const name = String(v.name ?? "").trim();
  const prefix = String(v.prefix ?? "")
    .trim()
    .toUpperCase();
  const separator = String(v.separator ?? "-");
  const padding = Number(v.padding);
  const format = String(v.format ?? [prefix, "{SEQUENCE}"].filter(Boolean).join(separator))
    .trim()
    .toUpperCase();
  if (!streams.includes(stream)) throw new BadRequestError("numbering stream is invalid");
  if (!name) throw new BadRequestError("name is required");
  if (!scopes.includes(scope)) throw new BadRequestError("scope is invalid");
  if (!resets.includes(reset)) throw new BadRequestError("reset rule is invalid");
  if (!Number.isInteger(padding) || padding < 1 || padding > 12)
    throw new BadRequestError("padding must be between 1 and 12");
  if (prefix && !/^[A-Z0-9]{1,12}$/.test(prefix))
    throw new BadRequestError("prefix must contain up to 12 letters or numbers");
  if (!["-", "/", "", "_"].includes(separator)) throw new BadRequestError("separator is invalid");
  if (!format.includes("{SEQUENCE}")) throw new BadRequestError("format must include {SEQUENCE}");
  if (format.length > 80 || !/^[A-Z0-9_/{}/.-]+$/.test(format))
    throw new BadRequestError("format contains unsupported characters");
  const unknown = [...format.matchAll(/\{([^}]+)\}/g)]
    .map((m) => m[1])
    .filter(
      (token) =>
        ![
          "SEQUENCE",
          "YEAR",
          "MONTH",
          "ACADEMIC_YEAR",
          "ACADEMIC_YEAR_SHORT",
          "CAMPUS_CODE",
          "CLASS_CODE",
        ].includes(token ?? ""),
    );
  if (unknown.length) throw new BadRequestError(`unsupported numbering token: ${unknown[0]}`);
  if (stream === "STUDENT_REGISTRATION" && scope === "CLASS" && !format.includes("{CLASS_CODE}"))
    throw new BadRequestError(
      "class-scoped student registration numbers must include {CLASS_CODE}",
    );
  return {
    stream,
    name,
    format,
    prefix,
    separator,
    padding,
    scope,
    reset,
    active: v.active !== false,
  };
}
