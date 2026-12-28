import { BadRequestError, ForbiddenError } from "@school-erp/errors";
import type {
  TwilioConnectionTestResult,
  TwilioMessagingChannel,
  TwilioMessagingContext,
  TwilioMessagingIntegrationRecord,
  TwilioMessagingIntegrationView,
  TwilioTestMessageInput,
  TwilioTestMessageResult,
} from "./twilio-messaging.model";
import { decryptTwilioCredentials, encryptTwilioCredentials } from "./twilio-messaging.crypto";
import { loadTwilioCredentialEncryptionKey } from "./twilio-messaging-key";
import {
  twilioMessagingRepository,
  type TwilioMessagingRepository,
} from "./twilio-messaging.repository";
import {
  sendTwilioTestMessage as sendThroughTwilio,
  verifyTwilioMessagingService,
  type TwilioAccountConfiguration,
} from "./twilio-messaging.provider";
import {
  validateSaveTwilioMessagingIntegration,
  validateTwilioChannel,
  validateTwilioTestMessage,
} from "./twilio-messaging.validator";

import { tenantWhatsAppEnabled } from "../whatsapp/whatsapp";

interface Dependencies {
  whatsAppEnabled?: typeof tenantWhatsAppEnabled;
  repository?: TwilioMessagingRepository;
  encryptionKey?: () => Promise<string>;
  verify?: typeof verifyTwilioMessagingService;
  send?: typeof sendThroughTwilio;
  now?: () => Date;
  environment?: () => string;
}

async function checkWhatsApp(tenantId: string, deps: Dependencies) {
  if (!(await (deps.whatsAppEnabled ?? tenantWhatsAppEnabled)(tenantId)))
    throw new ForbiddenError("WhatsApp is not enabled for this institution.");
}

function requireTenantAdmin(context: TwilioMessagingContext) {
  const role = context.authContext.user?.role?.trim().toUpperCase();
  if (role !== "ADMIN" && role !== "TENANT_ADMIN") {
    throw new ForbiddenError("Tenant Admin access is required to manage Twilio messaging");
  }
  if (!context.tenantId.trim() || !context.userId.trim()) {
    throw new ForbiddenError("authenticated tenant identity is required");
  }
}

function currentEnvironment(): string {
  const env = (globalThis as unknown as { process?: { env?: Record<string, string> } }).process
    ?.env;
  return (env?.STAGE ?? env?.environment ?? "local").trim().toLowerCase();
}

function environmentLabel(value: string): TwilioMessagingIntegrationView["environment"] {
  if (value === "prod" || value === "production") return "Production";
  if (value === "dev" || value === "development") return "Development";
  return "Local";
}

function maskPhone(value: string): string {
  return `••••${value.slice(-4)}`;
}

function view(
  record: TwilioMessagingIntegrationRecord | null,
  environment: string,
): TwilioMessagingIntegrationView {
  return {
    configured: Boolean(record),
    environment: environmentLabel(environment),
    ...(record ? { accountSid: record.accountSid } : {}),
    hasCredentials: Boolean(record?.credentials),
    sms: record?.sms ?? { enabled: false },
    whatsapp: record?.whatsapp ?? { enabled: false },
    ...(record?.updatedAt ? { updatedAt: record.updatedAt.toISOString() } : {}),
    ...(record?.lastVerifiedAt ? { lastVerifiedAt: record.lastVerifiedAt.toISOString() } : {}),
    ...(record?.lastVerifiedChannel ? { lastVerifiedChannel: record.lastVerifiedChannel } : {}),
    ...(record?.lastVerificationMessage
      ? { lastVerificationMessage: record.lastVerificationMessage }
      : {}),
    ...(record?.lastTestAt ? { lastTestAt: record.lastTestAt.toISOString() } : {}),
    ...(record?.lastTestChannel ? { lastTestChannel: record.lastTestChannel } : {}),
    ...(record?.lastTestMessageSid ? { lastTestMessageSid: record.lastTestMessageSid } : {}),
    ...(record?.lastTestStatus ? { lastTestStatus: record.lastTestStatus } : {}),
    ...(record?.lastTestRecipientMasked
      ? { lastTestRecipientMasked: record.lastTestRecipientMasked }
      : {}),
  };
}

async function accountConfiguration(
  record: TwilioMessagingIntegrationRecord,
  deps: Dependencies,
): Promise<TwilioAccountConfiguration> {
  const key = await (deps.encryptionKey ?? loadTwilioCredentialEncryptionKey)();
  return {
    accountSid: record.accountSid,
    credentials: decryptTwilioCredentials(
      record.credentials,
      key,
      record.tenantId,
      record.environment,
    ),
    sms: record.sms,
    whatsapp: record.whatsapp,
  };
}

export async function getTwilioMessagingIntegration(
  context: TwilioMessagingContext,
  deps: Dependencies = {},
): Promise<TwilioMessagingIntegrationView> {
  requireTenantAdmin(context);
  const environment = (deps.environment ?? currentEnvironment)();
  const record = await (deps.repository ?? (await twilioMessagingRepository())).get(
    context.tenantId,
    environment,
  );
  const result = view(record, environment);
  if (
    record?.whatsapp &&
    (record.whatsapp.enabled || Object.keys(record.whatsapp).length > 1) &&
    !(await (deps.whatsAppEnabled ?? tenantWhatsAppEnabled)(context.tenantId))
  ) {
    result.whatsapp = { enabled: false };
  }
  return result;
}

export async function saveTwilioMessagingIntegration(
  input: unknown,
  context: TwilioMessagingContext,
  deps: Dependencies = {},
): Promise<TwilioMessagingIntegrationView> {
  requireTenantAdmin(context);
  const parsed = validateSaveTwilioMessagingIntegration(input);
  if (
    parsed.whatsapp.enabled ||
    parsed.whatsapp.from ||
    parsed.whatsapp.messagingServiceSid ||
    parsed.whatsapp.contentTemplateSid
  )
    await checkWhatsApp(context.tenantId, deps);
  const repository = deps.repository ?? (await twilioMessagingRepository());
  const environment = (deps.environment ?? currentEnvironment)();
  const existing = await repository.get(context.tenantId, environment);
  let credentials: { apiKeySid: string; apiKeySecret: string };

  if (parsed.apiKeySid && parsed.apiKeySecret) {
    credentials = { apiKeySid: parsed.apiKeySid, apiKeySecret: parsed.apiKeySecret };
  } else {
    if (!existing) throw new BadRequestError("Enter the Twilio API Key SID and secret to connect");
    if (existing.accountSid !== parsed.accountSid) {
      throw new BadRequestError("Enter a new API key when changing the Twilio Account SID");
    }
    const key = await (deps.encryptionKey ?? loadTwilioCredentialEncryptionKey)();
    credentials = decryptTwilioCredentials(
      existing.credentials,
      key,
      existing.tenantId,
      existing.environment,
    );
  }

  const key = await (deps.encryptionKey ?? loadTwilioCredentialEncryptionKey)();
  const now = (deps.now ?? (() => new Date()))();
  const record: TwilioMessagingIntegrationRecord = {
    id: existing?.id ?? `twilio_integration_${environment}_${context.tenantId}`,
    tenantId: context.tenantId,
    environment,
    accountSid: parsed.accountSid,
    sms: parsed.sms,
    whatsapp: parsed.whatsapp,
    credentials: encryptTwilioCredentials(credentials, key, context.tenantId, environment),
    createdBy: existing?.createdBy ?? context.userId,
    updatedBy: context.userId,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    ...(existing?.lastVerifiedAt ? { lastVerifiedAt: existing.lastVerifiedAt } : {}),
    ...(existing?.lastVerifiedChannel ? { lastVerifiedChannel: existing.lastVerifiedChannel } : {}),
    ...(existing?.lastVerificationMessage
      ? { lastVerificationMessage: existing.lastVerificationMessage }
      : {}),
    ...(existing?.lastTestAt ? { lastTestAt: existing.lastTestAt } : {}),
    ...(existing?.lastTestChannel ? { lastTestChannel: existing.lastTestChannel } : {}),
    ...(existing?.lastTestMessageSid ? { lastTestMessageSid: existing.lastTestMessageSid } : {}),
    ...(existing?.lastTestStatus ? { lastTestStatus: existing.lastTestStatus } : {}),
    ...(existing?.lastTestRecipientMasked
      ? { lastTestRecipientMasked: existing.lastTestRecipientMasked }
      : {}),
  };
  await repository.save(record);
  return view(record, environment);
}

export async function testTwilioMessagingConnection(
  channelValue: unknown,
  context: TwilioMessagingContext,
  deps: Dependencies = {},
): Promise<TwilioConnectionTestResult> {
  requireTenantAdmin(context);
  const channel: TwilioMessagingChannel = validateTwilioChannel(channelValue);
  if (channel === "WHATSAPP") await checkWhatsApp(context.tenantId, deps);
  const repository = deps.repository ?? (await twilioMessagingRepository());
  const environment = (deps.environment ?? currentEnvironment)();
  const record = await repository.get(context.tenantId, environment);
  if (!record) throw new BadRequestError("Save Twilio credentials before checking the connection");
  const channelConfig = channel === "SMS" ? record.sms : record.whatsapp;
  if (!channelConfig.enabled) throw new BadRequestError(`${channel} is disabled for this tenant`);

  const now = (deps.now ?? (() => new Date()))();
  try {
    await (deps.verify ?? verifyTwilioMessagingService)(
      await accountConfiguration(record, deps),
      channel,
    );
    await repository.save({
      ...record,
      lastVerifiedAt: now,
      lastVerifiedChannel: channel,
      lastVerificationMessage: "Connection verified with Twilio.",
      updatedAt: now,
    });
    return {
      channel,
      connected: true,
      message: "Connection verified with Twilio.",
      checkedAt: now.toISOString(),
    };
  } catch (error) {
    const message =
      error instanceof Error && error.message.startsWith("Add a Messaging Service")
        ? error.message
        : error instanceof Error && error.message.startsWith("Twilio ")
          ? error.message
          : "Could not verify this channel. Check its Twilio credentials and Messaging Service.";
    await repository.save({
      ...record,
      lastVerifiedAt: now,
      lastVerifiedChannel: channel,
      lastVerificationMessage: message,
      updatedAt: now,
    });
    return { channel, connected: false, message, checkedAt: now.toISOString() };
  }
}

export async function sendTwilioIntegrationTestMessage(
  input: unknown,
  context: TwilioMessagingContext,
  deps: Dependencies = {},
): Promise<TwilioTestMessageResult> {
  requireTenantAdmin(context);
  const parsed: TwilioTestMessageInput = validateTwilioTestMessage(input);
  if (parsed.channel === "WHATSAPP") await checkWhatsApp(context.tenantId, deps);
  const repository = deps.repository ?? (await twilioMessagingRepository());
  const environment = (deps.environment ?? currentEnvironment)();
  const record = await repository.get(context.tenantId, environment);
  if (!record) throw new BadRequestError("Save Twilio credentials before sending a test message");
  const result = await (deps.send ?? sendThroughTwilio)(
    await accountConfiguration(record, deps),
    parsed,
  );
  const now = (deps.now ?? (() => new Date()))();
  await repository.save({
    ...record,
    lastTestAt: now,
    lastTestChannel: parsed.channel,
    lastTestMessageSid: result.messageSid,
    lastTestStatus: result.status,
    lastTestRecipientMasked: maskPhone(parsed.to),
    updatedAt: now,
  });
  return {
    channel: parsed.channel,
    messageSid: result.messageSid,
    status: result.status,
    recipientMasked: maskPhone(parsed.to),
  };
}
