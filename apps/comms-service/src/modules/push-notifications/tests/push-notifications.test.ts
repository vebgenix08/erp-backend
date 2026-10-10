import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryPushSubscriptionRepository } from "../push-notifications.repository";
import {
  getPushNotificationStatus,
  registerPushSubscription,
  removePushSubscription,
  sendTestPushNotification,
} from "../push-notifications.service";
import type { PushNotificationServiceContext } from "../push-notifications.model";

const endpoint = "https://push.example.test/subscriptions/device-1";
const configuration = async () => ({
  publicKey: "public-key",
  privateKey: "private-key",
  subject: "mailto:notifications@example.test",
});
const context = (tenantId: string, userId: string): PushNotificationServiceContext => ({
  tenantId,
  userId,
  authContext: {
    source: "jwt-claims",
    authenticatedAt: new Date("2026-10-06T10:00:00.000Z"),
    user: { id: userId, permissions: [], source: "jwt-claims" },
  },
});

test("a browser endpoint is reassigned to the latest authenticated account", async () => {
  const repository = new InMemoryPushSubscriptionRepository();
  const input = { endpoint, keys: { p256dh: "abc_123", auth: "def-456" } };
  await registerPushSubscription(input, context("tenant-1", "user-1"), {
    repository,
    configuration,
  });
  await registerPushSubscription(input, context("tenant-2", "user-2"), {
    repository,
    configuration,
  });
  assert.equal(
    (await getPushNotificationStatus(context("tenant-1", "user-1"), { repository, configuration }))
      .deviceCount,
    0,
  );
  assert.equal(
    (await getPushNotificationStatus(context("tenant-2", "user-2"), { repository, configuration }))
      .deviceCount,
    1,
  );
});

test("test delivery records success and removes an expired endpoint", async () => {
  const repository = new InMemoryPushSubscriptionRepository();
  const userContext = context("tenant-1", "user-1");
  await registerPushSubscription(
    { endpoint, keys: { p256dh: "abc_123", auth: "def-456" } },
    userContext,
    { repository, configuration },
  );
  const delivered = await sendTestPushNotification(endpoint, userContext, {
    repository,
    configuration,
    provider: { send: async () => undefined },
  });
  assert.deepEqual(delivered, { delivered: 1, failed: 0, removed: 0 });
  const expired = Object.assign(new Error("gone"), { statusCode: 410 });
  const removed = await sendTestPushNotification(endpoint, userContext, {
    repository,
    configuration,
    provider: { send: async () => Promise.reject(expired) },
  });
  assert.deepEqual(removed, { delivered: 0, failed: 0, removed: 1 });
  assert.equal(
    (await getPushNotificationStatus(userContext, { repository, configuration })).subscribed,
    false,
  );
});

test("a user can remove only their own browser subscription", async () => {
  const repository = new InMemoryPushSubscriptionRepository();
  const owner = context("tenant-1", "user-1");
  await registerPushSubscription(
    { endpoint, keys: { p256dh: "abc_123", auth: "def-456" } },
    owner,
    { repository, configuration },
  );
  await removePushSubscription(endpoint, context("tenant-1", "user-2"), {
    repository,
    configuration,
  });
  assert.equal(
    (await getPushNotificationStatus(owner, { repository, configuration })).subscribed,
    true,
  );
  await removePushSubscription(endpoint, owner, { repository, configuration });
  assert.equal(
    (await getPushNotificationStatus(owner, { repository, configuration })).subscribed,
    false,
  );
});
