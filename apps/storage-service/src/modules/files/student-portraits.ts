import { getCollection } from "@school-erp/mongodb";
import { BadRequestError } from "@school-erp/errors";
import type { FileRecord } from "./files.model";
import { createS3StorageUrlPort } from "./s3-storage-url.port";
type Reference = {
  studentId: string;
  application?: { campusId: string; fileId: string };
  portal?: { owner: string; fileId: string };
};
const image = (file: FileRecord) =>
  file.status === "AVAILABLE" &&
  ["image/png", "image/jpeg", "image/webp"].includes(file.contentType.toLowerCase());
export function candidatePhoto(row: Reference, files: FileRecord[], tenantId: string) {
  const available = files.filter((f) => f.tenantId === tenantId && image(f));
  const directory = available.find(
    (file) =>
      file.scopeType === "STUDENT" &&
      file.scopeId === row.studentId &&
      file.metadata?.documentType === "PHOTOGRAPH",
  );
  if (directory) return directory;
  const application = row.application;
  const uploaded =
    application &&
    available.find(
      (file) =>
        file.id === application.fileId &&
        file.scopeType === "CAMPUS" &&
        file.scopeId === application.campusId &&
        file.metadata?.category === "admission_application" &&
        !/parent|father|mother|guardian|family|signature/i.test(file.metadata.documentLabel ?? ""),
    );
  if (uploaded) return uploaded;
  const portal = row.portal;
  return (
    portal &&
    available.find(
      (file) =>
        file.id === portal.fileId &&
        file.scopeType === "TENANT" &&
        file.metadata?.category === "portal_profile" &&
        file.createdBy === portal.owner &&
        file.metadata.ownerUserId === portal.owner,
    )
  );
}
export async function hallTicketPortraits(payload?: Record<string, unknown>) {
  const tenantId = payload?.tenantId;
  const rows = payload?.rows as Reference[] | undefined;
  if (
    typeof tenantId !== "string" ||
    !tenantId.trim() ||
    !Array.isArray(rows) ||
    rows.length > 100 ||
    rows.some((r) => !r || typeof r.studentId !== "string" || !r.studentId)
  )
    throw new BadRequestError("Invalid portrait request.");
  const ids = rows
    .flatMap((r) => [r.portal?.fileId, r.application?.fileId])
    .filter((id): id is string => typeof id === "string" && !!id);
  const collection = await getCollection<FileRecord & { _id: string }>("storage_files");
  const files = await collection
    .find({
      tenantId,
      status: "AVAILABLE",
      $or: [
        {
          scopeType: "STUDENT",
          scopeId: { $in: rows.map((r) => r.studentId) },
          "metadata.documentType": "PHOTOGRAPH",
        },
        { _id: { $in: ids } },
      ],
    })
    .sort({ uploadedAt: -1, createdAt: -1 })
    .toArray();
  const storage = createS3StorageUrlPort();
  return Promise.all(
    rows.map(async (row) => {
      const file = candidatePhoto(row, files, tenantId);
      if (!file) return { studentId: row.studentId };
      const { url } = await storage.createDownloadUrl({
        bucket: file.bucket,
        storageKey: file.storageKey,
        expiresInSeconds: 600,
      });
      return { studentId: row.studentId, url };
    }),
  );
}
