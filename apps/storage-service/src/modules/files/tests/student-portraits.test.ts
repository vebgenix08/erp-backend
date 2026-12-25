import test from "node:test";
import assert from "node:assert/strict";
import type { FileRecord } from "../files.model";
import { candidatePhoto } from "../student-portraits";

test("choose the student's own directory, admission or student profile photo only", () => {
  const row = {
    studentId: "learner",
    application: { fileId: "admission", campusId: "campus" },
    portal: { fileId: "portal", owner: "student-user" },
  };
  const profile = {
    tenantId: "tenant",
    scopeType: "TENANT",
    contentType: "image/jpeg",
    status: "AVAILABLE",
    id: "portal",
    createdBy: "student-user",
    metadata: { category: "portal_profile", ownerUserId: "student-user" },
    fileName: "portrait.jpg",
    storageKey: "portrait",
    bucket: "images",
    createdAt: new Date(),
    updatedAt: new Date(),
  } satisfies FileRecord;
  const admission = {
    ...profile,
    id: "admission",
    scopeType: "CAMPUS" as const,
    scopeId: "campus",
    metadata: { category: "admission_application", documentLabel: "Student photograph" },
  };
  const directory = {
    ...profile,
    id: "directory",
    scopeType: "STUDENT" as const,
    scopeId: "learner",
    metadata: { documentType: "PHOTOGRAPH" },
  };
  assert.equal(candidatePhoto(row, [profile, admission, directory], "tenant")?.id, "directory");
  assert.equal(candidatePhoto(row, [profile, admission], "tenant")?.id, "admission");
  assert.equal(candidatePhoto(row, [profile], "tenant")?.id, "portal");
  assert.equal(
    candidatePhoto(
      row,
      [
        { ...profile, createdBy: "parent" },
        { ...admission, scopeId: "other" },
        { ...directory, scopeId: "sibling" },
        { ...directory, tenantId: "other" },
        { ...directory, status: "DELETED" },
        { ...directory, contentType: "application/pdf" },
      ],
      "tenant",
    ),
    undefined,
  );
});
