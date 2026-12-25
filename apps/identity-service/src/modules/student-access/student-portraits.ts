import { getCollection } from "@school-erp/mongodb";
import { ValidationError } from "@school-erp/errors";
import type { PortalAccountRecord } from "./student-access.model";
export async function studentPortraits(tenantId: string, ids: unknown) {
  if (!Array.isArray(ids) || ids.length > 100 || ids.some((id) => typeof id !== "string" || !id))
    throw new ValidationError([{ field: "studentIds", message: "Invalid student list." }]);
  const collection = await getCollection<PortalAccountRecord & { _id: string }>(
    "identity_portal_accounts",
  );
  const rows = await collection
    .find(
      {
        tenantId,
        accountType: "STUDENT",
        studentIds: { $in: ids },
        status: "ACTIVE",
        profilePhotoFileId: { $exists: true },
      },
      { projection: { studentIds: 1, cognitoSubject: 1, profilePhotoFileId: 1 } },
    )
    .toArray();
  return rows.flatMap((row) =>
    row.studentIds.length === 1 && ids.includes(row.studentIds[0]) && row.profilePhotoFileId
      ? [
          {
            studentId: row.studentIds[0],
            fileId: row.profilePhotoFileId,
            owner: row.cognitoSubject,
          },
        ]
      : [],
  );
}
