import { getCollection } from "@school-erp/mongodb";
import { ValidationError } from "@school-erp/errors";
import type { ApplicationRecord } from "./application.model";

export function portraitReferences(app: Pick<ApplicationRecord, "documents" | "customFields">) {
  const fields = new Map<string, string>();
  for (const document of app.documents ?? []) {
    if (document.fileId) fields.set(document.fileId, document.documentType);
  }
  for (const [key, value] of Object.entries(app.customFields ?? {})) {
    if (
      value &&
      typeof value === "object" &&
      "fileId" in value &&
      typeof value.fileId === "string" &&
      !fields.has(value.fileId)
    )
      fields.set(value.fileId, key);
  }
  return [...fields]
    .filter(
      ([, label]) =>
        !/father|mother|guardian|parent|family|signature|certificate/i.test(label) &&
        (/photograph|photo|portrait|picture/i.test(label) || /^application[.]/i.test(label)),
    )
    .map(([fileId, label]) => ({ fileId, label }));
}
export async function applicationPortraits(payload?: Record<string, unknown>) {
  const tenantId = payload?.tenantId;
  const ids = payload?.applicationIds;
  if (
    typeof tenantId !== "string" ||
    !tenantId.trim() ||
    !Array.isArray(ids) ||
    ids.length > 100 ||
    ids.some((id) => typeof id !== "string" || !id)
  )
    throw new ValidationError([{ field: "applicationIds", message: "Invalid application list." }]);
  const collection = await getCollection<ApplicationRecord & { _id: string }>(
    "admissions_applications",
  );
  const apps = await collection
    .find(
      { tenantId, _id: { $in: ids }, status: "CONFIRMED" },
      { projection: { campusId: 1, documents: 1, customFields: 1, templateId: 1 } },
    )
    .toArray();
  return apps.map((app) => ({
    id: app._id,
    campusId: app.campusId,
    templateId: app.templateId,
    refs: portraitReferences(app),
  }));
}
