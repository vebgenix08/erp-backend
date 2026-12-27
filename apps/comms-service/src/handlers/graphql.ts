import { scheduleParentNotices, releaseWhatsApp, whatsApp } from "../modules/whatsapp/whatsapp";
import type { AuthContext } from "@school-erp/auth";
import {
  hydrateConfiguredAuthorization,
  type InternalServiceInvoker,
} from "@school-erp/service-client";
import type { RequestContext } from "@school-erp/api";
import { BadRequestError, ForbiddenError, NotFoundError, toGraphqlError } from "@school-erp/errors";
import { listSesDeliveryEvents } from "../modules/delivery-events/delivery-events.service";
import {
  getPushNotificationStatus,
  registerPushSubscription,
  removePushSubscription,
  sendTestPushNotification,
} from "../modules/push-notifications/push-notifications.service";
import {
  getTwilioMessagingIntegration,
  saveTwilioMessagingIntegration,
  sendTwilioIntegrationTestMessage,
  testTwilioMessagingConnection,
} from "../modules/twilio-messaging/twilio-messaging.service";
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
  const rawGroups = claims["cognito:groups"];
  const groups = Array.isArray(rawGroups)
    ? rawGroups.filter((group): group is string => typeof group === "string")
    : typeof rawGroups === "string"
      ? rawGroups.split(",").map((group) => group.trim())
      : [];
  const role =
    claim(claims, "custom:role", "role") ??
    (groups.includes("TENANT_ADMIN")
      ? "TENANT_ADMIN"
      : groups.includes("ADMIN")
        ? "ADMIN"
        : undefined);
  if (!tenantId || !userId) throw new ForbiddenError("authenticated tenant identity is required");
  const authContext: AuthContext = {
    source: "jwt-claims",
    authenticatedAt: new Date(),
    user: {
      id: userId,
      email: claim(claims, "email"),
      role,
      permissions: [],
      source: "jwt-claims",
    },
  };
  return { tenantId, userId, authContext };
}

export async function createTwilioMessagingContext(event: Event, invoker?: InternalServiceInvoker) {
  const { tenantId, userId, authContext } = tenantUserContext(event);
  const context: RequestContext = {
    requestId: event.request?.headers?.["x-amzn-trace-id"] ?? `gql_${crypto.randomUUID()}`,
    path: `graphql:${event.info.fieldName}`,
    method: "POST",
    headers: event.request?.headers ?? {},
    query: {},
    body: event.arguments ?? {},
    params: {},
    tenantContext: { tenantId, source: "jwt-claims", resolvedAt: new Date() },
    authContext,
  };
  await hydrateConfiguredAuthorization(context, invoker);
  return { tenantId, userId, authContext: context.authContext! };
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
  return values.includes("SUPER_ADMIN");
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
    case "whatsAppLink":
    case "whatsAppPreview":
    case "setWhatsAppEnabled":
    case "setWhatsAppAutomation":
    case "connectWhatsApp":
    case "disconnectWhatsApp":
    case "queueWhatsAppBatch":
    case "queueWhatsApp":
      return whatsApp(
        event.info.fieldName,
        event.arguments ?? {},
        await createTwilioMessagingContext(event),
      );
    case "twilioMessagingIntegration":
      return getTwilioMessagingIntegration(await createTwilioMessagingContext(event));
    case "saveTwilioMessagingIntegration":
      return saveTwilioMessagingIntegration(
        event.arguments?.input,
        await createTwilioMessagingContext(event),
      );
    case "testTwilioMessagingConnection":
      return testTwilioMessagingConnection(
        event.arguments?.channel,
        await createTwilioMessagingContext(event),
      );
    case "sendTwilioIntegrationTestMessage":
      return sendTwilioIntegrationTestMessage(
        event.arguments?.input,
        await createTwilioMessagingContext(event),
      );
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
    if ("Records" in event && Array.isArray(event.Records)) {
      for (const record of event.Records) {
        if (
          record.eventSource !== "aws:sqs" ||
          !record.eventSourceARN?.endsWith(":whatsapp-dispatch-dev")
        )
          throw new BadRequestError("Unknown dispatch source.");
        const message = JSON.parse(record.body);
        if (message?.type) await scheduleParentNotices(message);
        else await releaseWhatsApp(message);
      }
      return;
    }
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
