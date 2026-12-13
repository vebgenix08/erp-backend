import type { NumberingPolicyRecord, NumberingPolicyView } from "./numbering.model";
export function numberingSample(
  record: Pick<NumberingPolicyRecord, "format" | "prefix" | "separator" | "padding" | "nextNumber">,
) {
  const format =
    record.format || [record.prefix, "{SEQUENCE}"].filter(Boolean).join(record.separator);
  return format
    .replaceAll("{SEQUENCE}", String(record.nextNumber).padStart(record.padding, "0"))
    .replaceAll("{YEAR}", "2026")
    .replaceAll("{MONTH}", "07")
    .replaceAll("{ACADEMIC_YEAR}", "2026-27")
    .replaceAll("{ACADEMIC_YEAR_SHORT}", "26-27")
    .replaceAll("{CAMPUS_CODE}", "MAIN")
    .replaceAll("{CLASS_CODE}", "C10");
}
export function toNumberingPolicyView(record: NumberingPolicyRecord): NumberingPolicyView {
  return {
    ...record,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    sample: numberingSample(record),
  };
}
