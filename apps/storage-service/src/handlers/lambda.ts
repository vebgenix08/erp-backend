import { hallTicketPortraits } from "../modules/files/student-portraits";
import type { RequestContext } from "@school-erp/api";
import { filePermissions } from "../modules/files/files.permissions";
import { createS3StorageUrlPort } from "../modules/files/s3-storage-url.port";
import { createStorageApp } from "../app";
import { hydrateStorageRuntimeConfig } from "./runtime-config";
import { fileRepository } from "../modules/files/files.repository";
import { hydrateConfiguredAuthorization } from "@school-erp/service-client";

interface HttpApiEvent {
  source?: string;
  operation?: string;
  payload?: Record<string, unknown>;
  rawPath?: string;
  rawQueryString?: string;
  headers?: Record<string, string | undefined>;
  body?: string | null;
  isBase64Encoded?: boolean;
  requestContext?: {
    requestId?: string;
    http?: { method?: string; path?: string };
    authorizer?: { jwt?: { claims?: Record<string, string | undefined> } };
  };
}

function parseQuery(raw?: string): Record<string, string> {
  if (!raw) return {};
  return Object.fromEntries(new URLSearchParams(raw));
}

function parseBody(event: HttpApiEvent): unknown {
  if (!event.body) return undefined;
  const text = event.isBase64Encoded
    ? decodeURIComponent(
        Array.from(
          atob(event.body),
          (character) => `%${character.charCodeAt(0).toString(16).padStart(2, "0")}`,
        ).join(""),
      )
    : event.body;
  return JSON.parse(text);
}

function claims(event: HttpApiEvent): Record<string, string | undefined> {
  return event.requestContext?.authorizer?.jwt?.claims ?? {};
}

export async function handler(event: HttpApiEvent) {
  try {
    await hydrateStorageRuntimeConfig();
    if (event.source === "erp.internal" && event.operation === "HALL_TICKET_PORTRAITS")
      return { result: await hallTicketPortraits(event.payload) };
    if (event.source === "erp.internal" && event.operation === "GET_FILE_METADATA") {
      const tenantId = event.payload?.tenantId;
      const fileId = event.payload?.fileId;
      if (typeof tenantId !== "string" || typeof fileId !== "string") {
        return { error: "tenantId and fileId are required" };
      }
      const file = await (await fileRepository()).getById(tenantId.trim(), fileId.trim());
      if (!file || file.status !== "AVAILABLE") return { result: null };
      return {
        result: {
          id: file.id,
          bucket: file.bucket,
          storageKey: file.storageKey,
          contentType: file.contentType,
        },
      };
    }
    if (event.source === "erp.internal" && event.operation === "VERIFY_PORTAL_PROFILE_PHOTO") {
      const tenantId = event.payload?.tenantId;
      const fileId = event.payload?.fileId;
      const userId = event.payload?.userId;
      if (
        typeof tenantId !== "string" ||
        typeof fileId !== "string" ||
        typeof userId !== "string"
      ) {
        return { error: "tenantId, fileId and userId are required" };
      }
      const file = await (await fileRepository()).getById(tenantId.trim(), fileId.trim());
      return {
        result: Boolean(
          file?.status === "AVAILABLE" &&
            file.metadata?.category === "portal_profile" &&
            file.metadata.ownerUserId === userId.trim() &&
            file.createdBy === userId.trim(),
        ),
      };
    }
    const identity = claims(event);
    const tenantId = identity["custom:tenantId"]?.trim();
    const userId = identity.sub?.trim();
    if (!tenantId || !userId) {
      return {
        statusCode: 403,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "tenant identity is required" }),
      };
    }
    const role = identity["custom:role"] || identity["cognito:groups"];
    const permissions = role?.includes("TENANT_ADMIN") ? Object.values(filePermissions) : [];
    const router = createStorageApp({
      urlPort: createS3StorageUrlPort(),
      documentsBucketName: runtimeEnv().DOCUMENTS_BUCKET_NAME,
    });
    const requestContext: RequestContext = {
      requestId: event.requestContext?.requestId ?? `storage_${crypto.randomUUID()}`,
      method: (event.requestContext?.http?.method ?? "GET") as RequestContext["method"],
      path: event.rawPath ?? event.requestContext?.http?.path ?? "/",
      headers: event.headers ?? {},
      query: parseQuery(event.rawQueryString),
      body: parseBody(event),
      params: {},
      tenantContext: { tenantId, source: "jwt-claims", resolvedAt: new Date() },
      authContext: {
        source: "jwt-claims",
        authenticatedAt: new Date(),
        user: {
          id: userId,
          email: identity.email,
          role,
          permissions,
          source: "jwt-claims",
        },
      },
    };
    await hydrateConfiguredAuthorization(requestContext);
    const response = await router.handle(requestContext);
    return {
      statusCode: response.statusCode,
      headers: {
        "content-type": "application/json",
        ...(response.headers as Record<string, string> | undefined),
      },
      body: response.body === undefined ? "" : JSON.stringify(response.body),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "internal error";
    return {
      statusCode: 500,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message }),
    };
  }
}

function runtimeEnv(): Record<string, string | undefined> {
  return (
    (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env ?? {}
  );
}
