import { BadRequestError } from "@school-erp/errors";
import type { RegisterPushSubscriptionInput } from "./push-notifications.model";

const base64UrlPattern = /^[A-Za-z0-9_-]+$/;

function requiredString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new BadRequestError(`${field} is required`);
  }
  const normalized = value.trim();
  if (normalized.length > maxLength) throw new BadRequestError(`${field} is too long`);
  return normalized;
}

export function validatePushEndpoint(value: unknown): string {
  const endpoint = requiredString(value, "endpoint", 4096);
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new BadRequestError("endpoint must be a valid URL");
  }
  if (url.protocol !== "https:") throw new BadRequestError("endpoint must use HTTPS");
  return url.toString();
}

export function validateRegisterPushSubscription(input: unknown): RegisterPushSubscriptionInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new BadRequestError("push subscription input is required");
  }
  const value = input as Record<string, unknown>;
  if (!value.keys || typeof value.keys !== "object" || Array.isArray(value.keys)) {
    throw new BadRequestError("subscription keys are required");
  }
  const keys = value.keys as Record<string, unknown>;
  const p256dh = requiredString(keys.p256dh, "keys.p256dh", 512);
  const auth = requiredString(keys.auth, "keys.auth", 256);
  if (!base64UrlPattern.test(p256dh) || !base64UrlPattern.test(auth)) {
    throw new BadRequestError("subscription keys must use base64url encoding");
  }
  let expirationTime: Date | undefined;
  if (value.expirationTime !== undefined && value.expirationTime !== null) {
    if (typeof value.expirationTime !== "string") {
      throw new BadRequestError("expirationTime must be an ISO date");
    }
    expirationTime = new Date(value.expirationTime);
    if (Number.isNaN(expirationTime.getTime())) {
      throw new BadRequestError("expirationTime must be an ISO date");
    }
  }
  return {
    endpoint: validatePushEndpoint(value.endpoint),
    keys: { p256dh, auth },
    ...(expirationTime ? { expirationTime } : {}),
  };
}
