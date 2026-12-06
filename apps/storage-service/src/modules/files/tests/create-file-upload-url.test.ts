import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryFileRepository } from "../files.repository";
import type { StorageUrlPort } from "../files.service";
import {
  completeFileUploadUseCase,
  createFileDownloadUrlUseCase,
  createFileUploadUrlUseCase,
  deleteFileUseCase,
} from "../use-cases";
import { createStorageContext } from "./fixtures";

test("create file upload url stores pending metadata", async () => {
  const repository = new InMemoryFileRepository();
  const result = await createFileUploadUrlUseCase(
    {
      tenantId: "tenant_1",
      fileName: "admission-form.pdf",
      contentType: "application/pdf",
      sizeBytes: 2048,
      scopeType: "TENANT",
      metadata: {
        documentType: "IDENTITY",
        documentLabel: "Identity proof",
      },
    },
    createStorageContext(),
    { repository },
  );

  assert.equal(result.file.status, "PENDING_UPLOAD");
  assert.equal(result.file.metadata?.documentType, "IDENTITY");
  assert.match(result.uploadUrl, /https:\/\/storage\.local\/upload\//);
});

test("file uploads require an exact declared size under the server limit", async () => {
  const repository = new InMemoryFileRepository();
  const context = createStorageContext();
  await assert.rejects(
    createFileUploadUrlUseCase(
      { fileName: "missing-size.pdf", contentType: "application/pdf" },
      context,
      { repository },
    ),
    /sizeBytes is required and must be positive/,
  );
  await assert.rejects(
    createFileUploadUrlUseCase(
      {
        fileName: "oversized.pdf",
        contentType: "application/pdf",
        sizeBytes: 100 * 1024 * 1024 + 1,
      },
      context,
      { repository },
    ),
    /Files must be 100 MB or smaller/,
  );
});

test("signed upload policy uses a smaller limit for profile photos", async () => {
  const repository = new InMemoryFileRepository();
  const limits: number[] = [];
  const urlPort: StorageUrlPort = {
    async verifyUpload() {},
    async createUploadUrl(input) {
      limits.push(input.maximumFileBytes);
      return {
        url: "https://storage.test/upload",
        expiresAt: new Date(Date.now() + 900_000),
        fields: {},
      };
    },
    async createDownloadUrl() {
      return { url: "https://storage.test/download", expiresAt: new Date() };
    },
  };

  await createFileUploadUrlUseCase(
    { fileName: "course-notes.pdf", contentType: "application/pdf", sizeBytes: 2048 },
    createStorageContext(),
    { repository, urlPort },
  );
  await createFileUploadUrlUseCase(
    {
      fileName: "teacher.png",
      contentType: "image/png",
      sizeBytes: 2048,
      metadata: { category: "staff_profile" },
    },
    createStorageContext(),
    { repository, urlPort },
  );

  assert.deepEqual(limits, [100 * 1024 * 1024, 5 * 1024 * 1024]);
});

test("staff can manage only their own profile photo without general file permissions", async () => {
  const repository = new InMemoryFileRepository();
  const staffContext = createStorageContext();
  staffContext.authContext!.user!.id = "teacher-user";
  staffContext.authContext!.user!.role = "TEACHER";
  staffContext.authContext!.user!.permissions = [];

  const created = await createFileUploadUrlUseCase(
    {
      fileName: "portrait.png",
      contentType: "image/png",
      sizeBytes: 2048,
      scopeType: "TENANT",
      metadata: { category: "staff_profile", employeeId: "employee-1" },
    },
    staffContext,
    { repository },
  );
  assert.equal(created.file.metadata?.ownerUserId, "teacher-user");

  const completed = await completeFileUploadUseCase(created.file.id, staffContext, { repository });
  assert.equal(completed?.status, "AVAILABLE");
  const download = await createFileDownloadUrlUseCase(created.file.id, {}, staffContext, {
    repository,
  });
  assert.match(download?.downloadUrl ?? "", /storage\.local\/download/);
  assert.equal(await deleteFileUseCase(created.file.id, staffContext, { repository }), true);

  await assert.rejects(
    createFileUploadUrlUseCase(
      {
        fileName: "records.pdf",
        contentType: "application/pdf",
        sizeBytes: 2048,
        scopeType: "TENANT",
      },
      staffContext,
      { repository },
    ),
    /permission denied/,
  );
});

test("student and parent accounts can manage only their own portal profile photos", async () => {
  const repository = new InMemoryFileRepository();
  const studentContext = createStorageContext();
  studentContext.authContext!.user!.id = "student-user";
  studentContext.authContext!.user!.role = "STUDENT";
  studentContext.authContext!.user!.permissions = [];

  const created = await createFileUploadUrlUseCase(
    {
      fileName: "portal-photo.png",
      contentType: "image/png",
      sizeBytes: 2048,
      scopeType: "TENANT",
      metadata: { category: "portal_profile" },
    },
    studentContext,
    { repository },
  );
  assert.equal(created.file.metadata?.ownerUserId, "student-user");
  await completeFileUploadUseCase(created.file.id, studentContext, { repository });
  const ownDownload = await createFileDownloadUrlUseCase(created.file.id, {}, studentContext, {
    repository,
  });
  assert.match(ownDownload?.downloadUrl ?? "", /storage\.local\/download/);

  const otherParent = createStorageContext();
  otherParent.authContext!.user!.id = "parent-user";
  otherParent.authContext!.user!.role = "PARENT";
  otherParent.authContext!.user!.permissions = [];
  await assert.rejects(
    createFileDownloadUrlUseCase(created.file.id, {}, otherParent, { repository }),
    /permission denied/,
  );
  await assert.rejects(
    deleteFileUseCase(created.file.id, otherParent, { repository }),
    /permission denied/,
  );

  const parentPhoto = await createFileUploadUrlUseCase(
    {
      fileName: "parent-photo.webp",
      contentType: "image/webp",
      sizeBytes: 4096,
      scopeType: "TENANT",
      metadata: { category: "portal_profile" },
    },
    otherParent,
    { repository },
  );
  assert.equal(parentPhoto.file.metadata?.ownerUserId, "parent-user");
  await completeFileUploadUseCase(parentPhoto.file.id, otherParent, { repository });
  const parentDownload = await createFileDownloadUrlUseCase(parentPhoto.file.id, {}, otherParent, {
    repository,
  });
  assert.match(parentDownload?.downloadUrl ?? "", /storage\.local\/download/);
  await assert.rejects(
    createFileDownloadUrlUseCase(parentPhoto.file.id, {}, studentContext, { repository }),
    /permission denied/,
  );
  assert.equal(await deleteFileUseCase(parentPhoto.file.id, otherParent, { repository }), true);

  const staffContext = createStorageContext();
  staffContext.authContext!.user!.role = "TEACHER";
  staffContext.authContext!.user!.permissions = [];
  await assert.rejects(
    createFileUploadUrlUseCase(
      {
        fileName: "portal-photo.png",
        contentType: "image/png",
        sizeBytes: 2048,
        scopeType: "TENANT",
        metadata: { category: "portal_profile" },
      },
      staffContext,
      { repository },
    ),
    /permission denied/,
  );
});

test("profile photo self service rejects oversized images", async () => {
  const repository = new InMemoryFileRepository();
  const staffContext = createStorageContext();
  staffContext.authContext!.user!.permissions = [];

  await assert.rejects(
    createFileUploadUrlUseCase(
      {
        fileName: "portrait.png",
        contentType: "image/png",
        sizeBytes: 5 * 1024 * 1024 + 1,
        scopeType: "TENANT",
        metadata: { category: "staff_profile" },
      },
      staffContext,
      { repository },
    ),
    /5 MB or smaller/,
  );
});

test("managed profile and institution images reject unsafe content types", async () => {
  const repository = new InMemoryFileRepository();
  const context = createStorageContext();

  for (const category of ["staff_profile", "portal_profile", "institution_logo"]) {
    await assert.rejects(
      createFileUploadUrlUseCase(
        {
          fileName: "image.svg",
          contentType: "image/svg+xml",
          sizeBytes: 2048,
          scopeType: "TENANT",
          metadata: { category },
        },
        context,
        { repository },
      ),
      /PNG, JPEG, or WebP/,
    );
  }
});
