import type { RequestContext } from "@school-erp/api";
import { BadRequestError } from "@school-erp/errors";
import { filePermissions } from "./files.permissions";
import { toFileView } from "./files.mapper";
import type { FileRepository } from "./files.repository";
import { fileRepository as defaultRepository } from "./files.repository";
import {
  validateFileCreateUploadInput,
  validateFileDownloadUrlInput,
  validateFileListFilter,
  maximumFileUploadBytes,
} from "./files.validator";
import type {
  FileCreateUploadInput,
  FileDownloadUrlResponse,
  FileRecord,
  FileServiceContext,
  FileUploadUrlResponse,
  FileView,
} from "./files.model";

export interface StorageUrlPort {
  verifyUpload(input: {
    bucket: string;
    storageKey: string;
    contentType: string;
    sizeBytes?: number | undefined;
  }): Promise<void>;
  createUploadUrl(input: {
    bucket: string;
    storageKey: string;
    contentType: string;
    sizeBytes: number;
    maximumFileBytes: number;
    expiresInSeconds: number;
  }): Promise<{ url: string; expiresAt: Date; fields: Record<string, string> }>;
  createDownloadUrl(input: {
    bucket: string;
    storageKey: string;
    expiresInSeconds: number;
  }): Promise<{ url: string; expiresAt: Date }>;
}

export class InMemoryStorageUrlPort implements StorageUrlPort {
  async verifyUpload(): Promise<void> {
    /* In-memory uploads have no external object store. */
  }
  async createUploadUrl(input: {
    bucket: string;
    storageKey: string;
    contentType: string;
    sizeBytes: number;
    maximumFileBytes: number;
    expiresInSeconds: number;
  }) {
    const expiresAt = new Date(Date.now() + input.expiresInSeconds * 1000);
    return {
      url: `https://storage.local/upload/${encodeURIComponent(input.bucket)}/${encodeURIComponent(input.storageKey)}`,
      expiresAt,
      fields: { key: input.storageKey, "Content-Type": input.contentType },
    };
  }

  async createDownloadUrl(input: { bucket: string; storageKey: string; expiresInSeconds: number }) {
    const expiresAt = new Date(Date.now() + input.expiresInSeconds * 1000);
    return {
      url: `https://storage.local/download/${encodeURIComponent(input.bucket)}/${encodeURIComponent(input.storageKey)}`,
      expiresAt,
    };
  }
}

export interface StorageServiceDeps {
  repository?: FileRepository | Promise<FileRepository>;
  urlPort?: StorageUrlPort | undefined;
  bucketPrefix?: string | undefined;
  documentsBucketName?: string | undefined;
  defaultUploadExpiresInSeconds?: number | undefined;
}

function resolveRepository(deps?: StorageServiceDeps): FileRepository | Promise<FileRepository> {
  return deps?.repository ?? defaultRepository();
}

const localUrlPort = new InMemoryStorageUrlPort();

function resolveUrlPort(deps?: StorageServiceDeps): StorageUrlPort {
  return deps?.urlPort ?? localUrlPort;
}

function getTenantId(context: RequestContext | FileServiceContext): string {
  const tenantId = context.tenantContext?.tenantId?.trim();
  if (!tenantId) {
    throw new BadRequestError("tenantId is required");
  }
  return tenantId;
}

function getActorId(context: RequestContext | FileServiceContext): string {
  const userId = context.authContext?.user?.id?.trim();
  if (!userId) {
    throw new BadRequestError("authenticated user is required");
  }
  return userId;
}

function assertPermission(context: RequestContext | FileServiceContext, permission: string): void {
  if (!hasPermission(context, permission)) {
    throw new BadRequestError("permission denied");
  }
}

function hasPermission(context: RequestContext | FileServiceContext, permission: string): boolean {
  const permissions = (context.authContext?.user?.permissions ?? []) as string[];
  return permissions.includes(permission);
}

function isStaffProfilePhoto(record: Pick<FileRecord, "metadata">): boolean {
  return record.metadata?.category === "staff_profile";
}

function isTenantBrandingImage(record: Pick<FileRecord, "metadata">): boolean {
  return record.metadata?.category === "institution_logo";
}

function isPortalProfilePhoto(record: Pick<FileRecord, "metadata">): boolean {
  return record.metadata?.category === "portal_profile";
}

const managedImageContentTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
const maximumManagedImageBytes = 5 * 1024 * 1024;
const managedImageCategories = new Set(["staff_profile", "portal_profile", "institution_logo"]);

function maximumUploadSize(input: FileCreateUploadInput): number {
  return managedImageCategories.has(input.metadata?.category ?? "")
    ? maximumManagedImageBytes
    : maximumFileUploadBytes;
}

function validateManagedImage(input: FileCreateUploadInput): void {
  const category = input.metadata?.category;
  if (
    category !== "staff_profile" &&
    category !== "portal_profile" &&
    category !== "institution_logo"
  )
    return;
  if (!managedImageContentTypes.has(input.contentType.toLowerCase())) {
    throw new BadRequestError("profile and institution images must be PNG, JPEG, or WebP");
  }
  if (
    typeof input.sizeBytes !== "number" ||
    input.sizeBytes <= 0 ||
    input.sizeBytes > maximumManagedImageBytes
  ) {
    throw new BadRequestError("profile and institution images must be 5 MB or smaller");
  }
}

function isOwnedStaffProfilePhoto(
  record: Pick<FileRecord, "metadata" | "createdBy">,
  context: RequestContext | FileServiceContext,
): boolean {
  return isStaffProfilePhoto(record) && record.createdBy === getActorId(context);
}

function isOwnedPortalProfilePhoto(
  record: Pick<FileRecord, "metadata" | "createdBy">,
  context: RequestContext | FileServiceContext,
): boolean {
  return isPortalProfilePhoto(record) && record.createdBy === getActorId(context);
}

function isSelfServiceProfilePhotoUpload(input: FileCreateUploadInput): boolean {
  return (
    input.scopeType === "TENANT" &&
    input.metadata?.category === "staff_profile" &&
    input.contentType.toLowerCase().startsWith("image/") &&
    typeof input.sizeBytes === "number" &&
    input.sizeBytes > 0 &&
    input.sizeBytes <= 5 * 1024 * 1024
  );
}

function isSelfServicePortalProfilePhotoUpload(
  input: FileCreateUploadInput,
  context: RequestContext | FileServiceContext,
): boolean {
  const role = context.authContext?.user?.role?.trim().toUpperCase();
  return (
    (role === "STUDENT" || role === "PARENT") &&
    input.scopeType === "TENANT" &&
    input.metadata?.category === "portal_profile" &&
    input.contentType.toLowerCase().startsWith("image/") &&
    typeof input.sizeBytes === "number" &&
    input.sizeBytes > 0 &&
    input.sizeBytes <= maximumManagedImageBytes
  );
}

function bucketName(tenantId: string, deps?: StorageServiceDeps): string {
  const configured =
    deps?.documentsBucketName?.trim() || runtimeEnv().DOCUMENTS_BUCKET_NAME?.trim();
  if (configured) return configured;
  return `${deps?.bucketPrefix?.trim() || "documents"}-${tenantId}`;
}

function newId(): string {
  return `file_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function storageKey(tenantId: string, input: FileCreateUploadInput): string {
  const normalizedName = input.fileName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-");
  const scope = input.scopeType?.toLowerCase() ?? "tenant";
  const scopeId = input.scopeId?.trim() || tenantId;
  return `${tenantId}/${scope}/${scopeId}/${crypto.randomUUID()}-${normalizedName}`;
}

function runtimeEnv(): Record<string, string | undefined> {
  return (
    (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env ?? {}
  );
}

function ensureAvailable(record: FileRecord): void {
  if (record.status === "DELETED") {
    throw new BadRequestError("file has been deleted");
  }
}

export async function createFileUploadUrl(
  input: unknown,
  context: RequestContext | FileServiceContext,
  deps?: StorageServiceDeps,
): Promise<FileUploadUrlResponse> {
  const payload = validateFileCreateUploadInput(input);
  validateManagedImage(payload);
  const canManageFiles = hasPermission(context, filePermissions.create);
  const selfServicePhoto =
    isSelfServiceProfilePhotoUpload(payload) ||
    isSelfServicePortalProfilePhotoUpload(payload, context);
  if (!canManageFiles && !selfServicePhoto) {
    throw new BadRequestError("permission denied");
  }
  const repository = await resolveRepository(deps);
  const tenantId = getTenantId(context);
  const actorId = getActorId(context);
  const record = await repository.create({
    id: newId(),
    tenantId,
    scopeType: payload.scopeType ?? "TENANT",
    scopeId: payload.scopeId,
    fileName: payload.fileName,
    contentType: payload.contentType,
    sizeBytes: payload.sizeBytes,
    metadata: payload.metadata
      ? {
          ...payload.metadata,
          ...(selfServicePhoto ? { ownerUserId: actorId } : {}),
        }
      : undefined,
    storageKey: storageKey(tenantId, payload),
    bucket: bucketName(tenantId, deps),
    status: "PENDING_UPLOAD",
    createdBy: actorId,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const upload = await resolveUrlPort(deps).createUploadUrl({
    bucket: record.bucket,
    storageKey: record.storageKey,
    contentType: record.contentType,
    sizeBytes: record.sizeBytes!,
    maximumFileBytes: maximumUploadSize(payload),
    expiresInSeconds: deps?.defaultUploadExpiresInSeconds ?? 900,
  });
  return {
    file: toFileView(record) as FileView,
    uploadUrl: upload.url,
    expiresAt: upload.expiresAt.toISOString(),
    fields: upload.fields,
  };
}

export async function completeFileUpload(
  id: string,
  context: RequestContext | FileServiceContext,
  deps?: StorageServiceDeps,
): Promise<FileView | null> {
  const repository = await resolveRepository(deps);
  const tenantId = getTenantId(context);
  const existing = await repository.getById(tenantId, id);
  if (!existing) return null;
  if (
    !hasPermission(context, filePermissions.update) &&
    !isOwnedStaffProfilePhoto(existing, context) &&
    !isOwnedPortalProfilePhoto(existing, context)
  ) {
    throw new BadRequestError("permission denied");
  }
  ensureAvailable(existing);
  await resolveUrlPort(deps).verifyUpload({
    bucket: existing.bucket,
    storageKey: existing.storageKey,
    contentType: existing.contentType,
    sizeBytes: existing.sizeBytes,
  });
  const updated = await repository.update(tenantId, id, {
    status: "AVAILABLE",
    uploadedAt: new Date(),
  });
  return toFileView(updated);
}

export async function getFile(
  id: string,
  context: RequestContext | FileServiceContext,
  deps?: StorageServiceDeps,
): Promise<FileView | null> {
  assertPermission(context, filePermissions.read);
  const repository = await resolveRepository(deps);
  return toFileView(await repository.getById(getTenantId(context), id));
}

export async function listFiles(
  context: RequestContext | FileServiceContext,
  deps?: StorageServiceDeps,
  filter?: unknown,
): Promise<FileView[]> {
  assertPermission(context, filePermissions.read);
  const repository = await resolveRepository(deps);
  return (await repository.list(getTenantId(context), validateFileListFilter(filter))).map(
    (record) => toFileView(record) as FileView,
  );
}

export async function createFileDownloadUrl(
  id: string,
  input: unknown,
  context: RequestContext | FileServiceContext,
  deps?: StorageServiceDeps,
): Promise<FileDownloadUrlResponse | null> {
  const repository = await resolveRepository(deps);
  const existing = await repository.getById(getTenantId(context), id);
  if (!existing) return null;
  if (
    !hasPermission(context, filePermissions.read) &&
    !isStaffProfilePhoto(existing) &&
    !isTenantBrandingImage(existing) &&
    !isOwnedPortalProfilePhoto(existing, context)
  ) {
    throw new BadRequestError("permission denied");
  }
  ensureAvailable(existing);
  const payload = validateFileDownloadUrlInput(input);
  if (existing.status !== "AVAILABLE") throw new BadRequestError("file upload is not complete");
  const download = await resolveUrlPort(deps).createDownloadUrl({
    bucket: existing.bucket,
    storageKey: existing.storageKey,
    expiresInSeconds: payload.expiresInSeconds ?? 900,
  });
  return {
    file: toFileView(existing) as FileView,
    downloadUrl: download.url,
    expiresAt: download.expiresAt.toISOString(),
  };
}

export async function deleteFile(
  id: string,
  context: RequestContext | FileServiceContext,
  deps?: StorageServiceDeps,
): Promise<boolean> {
  const repository = await resolveRepository(deps);
  const existing = await repository.getById(getTenantId(context), id);
  if (!existing) return false;
  if (
    !hasPermission(context, filePermissions.delete) &&
    !isOwnedStaffProfilePhoto(existing, context) &&
    !isOwnedPortalProfilePhoto(existing, context)
  ) {
    throw new BadRequestError("permission denied");
  }
  const updated = await repository.update(getTenantId(context), id, {
    status: "DELETED",
    deletedAt: new Date(),
  });
  return Boolean(updated);
}
