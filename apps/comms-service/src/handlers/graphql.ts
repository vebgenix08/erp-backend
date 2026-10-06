import type { AuthContext } from "@school-erp/auth";
import { BadRequestError, ForbiddenError, NotFoundError, toGraphqlError } from "@school-erp/errors";
import { listSesDeliveryEvents } from "../modules/delivery-events/delivery-events.service";
import {
  getPushNotificationStatus,
  registerPushSubscription,
  removePushSubscription,
  sendTestPushNotification,
} from "../modules/push-notifications/push-notifications.service";
import { hydrateCommsRuntimeConfig } from "./runtime-config";

interface Event {
  info: { fieldName: string };
  arguments?: Record<string, unknown>;
  identity?: { sub?: string; claims?: Record<string, unknown> } | null;
  request?: { headers?: Record<string, string> };
  source?: string;
  operation?: string;
  payload?: Record<string, unknown>;
}

function claim(claims: Record<string, unknown>, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = claims[name];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function tenantUserContext(event: Event) {
  const claims = event.identity?.claims ?? {};
  const tenantId = claim(claims, "custom:tenantId", "tenantId");
  const userId = event.identity?.sub ?? claim(claims, "sub");
  if (!tenantId || !userId) throw new ForbiddenError("authenticated tenant identity is required");
  const authContext: AuthContext = {
    source: "jwt-claims",
    authenticatedAt: new Date(),
    user: {
      id: userId,
      email: claim(claims, "email"),
      role: claim(claims, "custom:role", "role"),
      permissions: [],
      source: "jwt-claims",
    },
  };
  return { tenantId, userId, authContext };
}

function requiredEndpoint(event: Event): string {
  const endpoint = event.arguments?.endpoint;
  if (typeof endpoint !== "string") throw new BadRequestError("endpoint is required");
  return endpoint;
}

function isSuperAdmin(event: Event) {
  const claims = event.identity?.claims ?? {};
  const groups = claims["cognito:groups"];
  const values = Array.isArray(groups)
    ? groups
    : typeof groups === "string"
      ? groups.split(",")
      : [];
  return claims["custom:role"] === "SUPER_ADMIN" || values.includes("SUPER_ADMIN");
}
export async function handleCommsGraphql(event: Event) {
  switch (event.info.fieldName) {
    case "pushNotificationStatus":
      return getPushNotificationStatus(tenantUserContext(event));
    case "registerPushSubscription":
      return registerPushSubscription(event.arguments?.input, tenantUserContext(event));
    case "removePushSubscription":
      return removePushSubscription(requiredEndpoint(event), tenantUserContext(event));
    case "sendTestPushNotification":
      return sendTestPushNotification(requiredEndpoint(event), tenantUserContext(event));
    case "inviteDeliveryEvents": {
      if (!isSuperAdmin(event))
        throw new ForbiddenError("platform administrator access is required");
      const email = event.arguments?.email;
      if (typeof email !== "string") throw new BadRequestError("email is required");
      return listSesDeliveryEvents(email);
    }
    default:
      throw new NotFoundError(`unsupported comms GraphQL field: ${event.info.fieldName}`);
  }
}
export async function handler(event: Event) {
  try {
    await hydrateCommsRuntimeConfig();
    if (event.source === "erp.internal" && event.operation === "LIST_EMAIL_DELIVERY_EVENTS") {
      const email = event.payload?.email;
      const tenantId = event.payload?.tenantId;
      if (typeof email !== "string") throw new BadRequestError("email is required");
      if (typeof tenantId !== "string" || !tenantId.trim())
        throw new BadRequestError("tenantId is required");
      const limit = Math.min(100, Math.max(1, Number(event.payload?.limit ?? 50)));
      const records = await listSesDeliveryEvents(email, tenantId);
      return { result: records.slice(0, limit) };
    }
    return await handleCommsGraphql(event);
  } catch (error) {
    throw toGraphqlError(error, event.request?.headers?.["x-amzn-trace-id"]);
  }
}
