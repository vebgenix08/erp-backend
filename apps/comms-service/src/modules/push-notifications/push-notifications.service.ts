import { createHash, randomUUID } from "node:crypto";
import { BadRequestError, ForbiddenError } from "@school-erp/errors";
import type {
  PushNotificationDeliveryResult,
  PushNotificationServiceContext,
  PushNotificationStatus,
  RegisterPushSubscriptionInput,
  WebPushConfiguration,
} from "./push-notifications.model";
import {
  pushSubscriptionRepository,
  type PushSubscriptionRepository,
} from "./push-notifications.repository";
import {
  validatePushEndpoint,
  validateRegisterPushSubscription,
} from "./push-notifications.validator";
import { loadWebPushConfiguration } from "./web-push-config";
import { webPushProvider, type WebPushFailure, type WebPushProvider } from "./web-push.provider";

interface Dependencies {
  repository?: PushSubscriptionRepository;
  configuration?: () => Promise<WebPushConfiguration | null>;
  provider?: WebPushProvider;
  now?: () => Date;
}

function identity(context: PushNotificationServiceContext) {
  const tenantId = context.tenantId.trim();
  const userId = context.userId.trim();
  if (!tenantId || !userId || !context.authContext?.user) {
    throw new ForbiddenError("authenticated tenant identity is required");
  }
  return { tenantId, userId };
}

export function hashPushEndpoint(endpoint: string): string {
  return createHash("sha256").update(endpoint).digest("hex");
}

async function status(
  context: PushNotificationServiceContext,
  repository: PushSubscriptionRepository,
  configuration: WebPushConfiguration | null,
): Promise<PushNotificationStatus> {
  const { tenantId, userId } = identity(context);
  const devices = await repository.listForUser(tenantId, userId);
  return {
    configured: Boolean(configuration),
    subscribed: devices.length > 0,
    deviceCount: devices.length,
    ...(configuration ? { publicKey: configuration.publicKey } : {}),
  };
}

export async function getPushNotificationStatus(
  context: PushNotificationServiceContext,
  deps: Dependencies = {},
) {
  return status(
    context,
    deps.repository ?? (await pushSubscriptionRepository()),
    await (deps.configuration ?? loadWebPushConfiguration)(),
  );
}

export async function registerPushSubscription(
  input: unknown,
  context: PushNotificationServiceContext,
  deps: Dependencies = {},
) {
  const { tenantId, userId } = identity(context);
  const parsed: RegisterPushSubscriptionInput = validateRegisterPushSubscription(input);
  const repository = deps.repository ?? (await pushSubscriptionRepository());
  const configuration = await (deps.configuration ?? loadWebPushConfiguration)();
  if (!configuration) throw new BadRequestError("Web Push is not configured");
  const now = (deps.now ?? (() => new Date()))();
  await repository.claim({
    id: `push_${randomUUID()}`,
    tenantId,
    userId,
    endpoint: parsed.endpoint,
    endpointHash: hashPushEndpoint(parsed.endpoint),
    keys: parsed.keys,
    ...(parsed.expirationTime ? { expirationTime: parsed.expirationTime } : {}),
    createdAt: now,
    updatedAt: now,
    failureCount: 0,
  });
  return status(context, repository, configuration);
}

export async function removePushSubscription(
  endpointValue: unknown,
  context: PushNotificationServiceContext,
  deps: Dependencies = {},
) {
  const { tenantId, userId } = identity(context);
  const endpoint = validatePushEndpoint(endpointValue);
  const repository = deps.repository ?? (await pushSubscriptionRepository());
  await repository.removeForUser(tenantId, userId, hashPushEndpoint(endpoint));
  return status(context, repository, await (deps.configuration ?? loadWebPushConfiguration)());
}

export async function sendTestPushNotification(
  endpointValue: unknown,
  context: PushNotificationServiceContext,
  deps: Dependencies = {},
): Promise<PushNotificationDeliveryResult> {
  const { tenantId, userId } = identity(context);
  const endpoint = validatePushEndpoint(endpointValue);
  const repository = deps.repository ?? (await pushSubscriptionRepository());
  const configuration = await (deps.configuration ?? loadWebPushConfiguration)();
  if (!configuration) throw new BadRequestError("Web Push is not configured");
  const record = (await repository.listForUser(tenantId, userId)).find(
    (item) => item.endpointHash === hashPushEndpoint(endpoint),
  );
  if (!record) throw new BadRequestError("This device is not registered for notifications");
  try {
    await (deps.provider ?? webPushProvider).send(configuration, record, {
      title: "Vebgenix notifications are enabled",
      body: "This device can now receive educational ERP updates.",
      url: "/",
      tag: "push-notification-test",
    });
    await repository.markSuccessful(tenantId, record.id, (deps.now ?? (() => new Date()))());
    return { delivered: 1, failed: 0, removed: 0 };
  } catch (error) {
    const statusCode = (error as WebPushFailure).statusCode;
    if (statusCode === 404 || statusCode === 410) {
      await repository.removeById(tenantId, record.id);
      return { delivered: 0, failed: 0, removed: 1 };
    }
    await repository.markFailed(tenantId, record.id);
    return { delivered: 0, failed: 1, removed: 0 };
  }
}
