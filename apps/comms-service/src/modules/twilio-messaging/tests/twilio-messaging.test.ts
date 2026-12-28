import test from "node:test";
import assert from "node:assert/strict";
import type { TwilioMessagingContext } from "../twilio-messaging.model";
import { decryptTwilioCredentials, encryptTwilioCredentials } from "../twilio-messaging.crypto";
import { InMemoryTwilioMessagingRepository } from "../twilio-messaging.repository";
import {
  getTwilioMessagingIntegration,
  saveTwilioMessagingIntegration,
  sendTwilioIntegrationTestMessage,
  testTwilioMessagingConnection,
} from "../twilio-messaging.service";
import {
  validateSaveTwilioMessagingIntegration,
  validateTwilioTestMessage,
} from "../twilio-messaging.validator";

const accountSid = `AC${"a".repeat(32)}`;
const apiKeySid = `SK${"b".repeat(32)}`;
const messagingServiceSid = `MG${"c".repeat(32)}`;
const key = "tenant-twilio-encryption-test-key";
const testTime = new Date("2026-12-06T05:00:00.000Z");

function context(tenantId = "tenant-1", role = "ADMIN"): TwilioMessagingContext {
  return {
    tenantId,
    userId: "admin-1",
    authContext: {
      source: "jwt-claims",
      authenticatedAt: testTime,
      user: { id: "admin-1", role, permissions: [], source: "jwt-claims" },
    },
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    accountSid,
    apiKeySid,
    apiKeySecret: "very-secret-twilio-key",
    sms: { enabled: true, messagingServiceSid },
    whatsapp: { enabled: false },
    ...overrides,
  };
}

test("tenant admin credentials are encrypted and isolated by tenant and environment", async () => {
  const repository = new InMemoryTwilioMessagingRepository();
  const dev = {
    repository,
    encryptionKey: async () => key,
    environment: () => "dev",
    now: () => testTime,
  };
  const saved = await saveTwilioMessagingIntegration(input(), context("tenant-1"), dev);
  assert.equal(saved.environment, "Development");
  assert.equal(saved.hasCredentials, true);
  assert.equal(JSON.stringify(saved).includes("very-secret-twilio-key"), false);

  const stored = await repository.get("tenant-1", "dev");
  assert.ok(stored);
  assert.equal(JSON.stringify(stored?.credentials).includes("very-secret-twilio-key"), false);
  assert.deepEqual(decryptTwilioCredentials(stored!.credentials, key, "tenant-1", "dev"), {
    apiKeySid,
    apiKeySecret: "very-secret-twilio-key",
  });
  assert.equal((await getTwilioMessagingIntegration(context("tenant-2"), dev)).configured, false);
  assert.equal(
    (
      await getTwilioMessagingIntegration(context("tenant-1"), {
        ...dev,
        environment: () => "prod",
      })
    ).configured,
    false,
  );
});

test("saved key can be retained while channel settings change", async () => {
  const repository = new InMemoryTwilioMessagingRepository();
  const deps = { repository, encryptionKey: async () => key, environment: () => "dev" };
  await saveTwilioMessagingIntegration(input(), context(), deps);
  await saveTwilioMessagingIntegration(
    {
      accountSid,
      sms: { enabled: false },
      whatsapp: { enabled: false },
    },
    context(),
    deps,
  );
  const saved = await repository.get("tenant-1", "dev");
  assert.deepEqual(decryptTwilioCredentials(saved!.credentials, key, "tenant-1", "dev"), {
    apiKeySid,
    apiKeySecret: "very-secret-twilio-key",
  });
  assert.equal(saved?.sms.enabled, false);
});

test("non-admin roles cannot read or change Twilio credentials", async () => {
  await assert.rejects(
    getTwilioMessagingIntegration(context("tenant-1", "TEACHER"), {
      repository: new InMemoryTwilioMessagingRepository(),
      environment: () => "dev",
    }),
    /Tenant Admin access is required/,
  );
  await assert.rejects(
    saveTwilioMessagingIntegration(input(), context("tenant-1", "ACCOUNTANT"), {
      repository: new InMemoryTwilioMessagingRepository(),
      encryptionKey: async () => key,
      environment: () => "dev",
    }),
    /Tenant Admin access is required/,
  );
});

test("connection check verifies a saved channel without sending a message", async () => {
  const repository = new InMemoryTwilioMessagingRepository();
  const deps = {
    repository,
    encryptionKey: async () => key,
    environment: () => "dev",
    now: () => testTime,
  };
  await saveTwilioMessagingIntegration(input(), context(), deps);
  let verified = false;
  const result = await testTwilioMessagingConnection("SMS", context(), {
    ...deps,
    verify: async (account, channel) => {
      assert.equal(account.credentials.apiKeySecret, "very-secret-twilio-key");
      assert.equal(channel, "SMS");
      verified = true;
    },
  });
  assert.equal(verified, true);
  assert.equal(result.connected, true);
  assert.equal(result.checkedAt, testTime.toISOString());
  assert.equal((await repository.get("tenant-1", "dev"))?.lastVerifiedChannel, "SMS");
});

test("test-message record stores provider ID and masked recipient only", async () => {
  const repository = new InMemoryTwilioMessagingRepository();
  const deps = {
    repository,
    encryptionKey: async () => key,
    environment: () => "dev",
    now: () => testTime,
  };
  await saveTwilioMessagingIntegration(input(), context(), deps);
  let delivered = false;
  const result = await sendTwilioIntegrationTestMessage(
    { channel: "SMS", to: "+919876543210", body: "Test" },
    context(),
    {
      ...deps,
      send: async (account, message) => {
        delivered = true;
        assert.equal(account.accountSid, accountSid);
        assert.equal(message.to, "+919876543210");
        return { messageSid: "SM123", status: "queued" };
      },
    },
  );
  assert.equal(delivered, true);
  assert.deepEqual(result, {
    channel: "SMS",
    messageSid: "SM123",
    status: "queued",
    recipientMasked: "••••3210",
  });
  const stored = await repository.get("tenant-1", "dev");
  assert.equal(stored?.lastTestRecipientMasked, "••••3210");
  assert.equal(JSON.stringify(stored).includes("+919876543210"), false);
});

test("credential encryption is bound to the tenant and environment", () => {
  const encrypted = encryptTwilioCredentials(
    { apiKeySid, apiKeySecret: "secret" },
    key,
    "tenant-1",
    "dev",
  );
  assert.throws(() => decryptTwilioCredentials(encrypted, key, "tenant-2", "dev"));
  assert.throws(() => decryptTwilioCredentials(encrypted, key, "tenant-1", "prod"));
});

test("validation rejects mismatched key pairs and malformed recipients", () => {
  assert.throws(
    () => validateSaveTwilioMessagingIntegration({ ...input(), apiKeySecret: undefined }),
    /Enter both the API Key SID and secret/,
  );
  assert.throws(
    () => validateSaveTwilioMessagingIntegration({ ...input(), apiKeySid: undefined }),
    /Enter both the API Key SID and secret/,
  );
  assert.throws(
    () => validateTwilioTestMessage({ channel: "SMS", to: "9876543210", body: "Test" }),
    /E.164 number/,
  );
  assert.throws(
    () =>
      validateTwilioTestMessage({
        channel: "WHATSAPP",
        to: "+919876543210",
        body: "Test",
        contentVariables: '{"1":5}',
      }),
    /contentVariables must be a JSON object/,
  );
  assert.equal(
    validateSaveTwilioMessagingIntegration(input()).sms.messagingServiceSid,
    messagingServiceSid,
  );
});

test("Twilio cannot bypass WhatsApp access for setup, checks or messages", async () => {
  const deps = {
    whatsAppEnabled: async () => false,
    repository: new InMemoryTwilioMessagingRepository(),
  };
  await assert.rejects(
    saveTwilioMessagingIntegration(
      input({ whatsapp: { enabled: true, messagingServiceSid } }),
      context(),
      deps,
    ),
    /WhatsApp is not enabled/,
  );
  await assert.rejects(
    testTwilioMessagingConnection("WHATSAPP", context(), deps),
    /WhatsApp is not enabled/,
  );
  await assert.rejects(
    sendTwilioIntegrationTestMessage(
      { channel: "whatsapp", to: "+919876543210", body: "Hello" },
      context(),
      deps,
    ),
    /WhatsApp is not enabled/,
  );
});
