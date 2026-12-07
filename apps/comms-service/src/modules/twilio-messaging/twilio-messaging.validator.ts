import { BadRequestError } from "@school-erp/errors";
import type {
  SaveTwilioMessagingIntegrationInput,
  TwilioChannelConfiguration,
  TwilioMessagingChannel,
  TwilioTestMessageInput,
} from "./twilio-messaging.model";

const accountSidPattern = /^AC[a-f0-9]{32}$/i;
const apiKeySidPattern = /^SK[a-f0-9]{32}$/i;
const messagingServiceSidPattern = /^MG[a-f0-9]{32}$/i;
const contentSidPattern = /^HX[a-f0-9]{32}$/i;
const phonePattern = /^\+[1-9]\d{7,14}$/;

function object(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BadRequestError(`${field} is required`);
  }
  return value as Record<string, unknown>;
}

function string(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new BadRequestError(`${field} is required`);
  }
  const normalized = value.trim();
  if (normalized.length > maxLength) throw new BadRequestError(`${field} is too long`);
  return normalized;
}

function optionalString(value: unknown, field: string, maxLength: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return string(value, field, maxLength);
}

function phone(value: unknown, field: string): string | undefined {
  const normalized = optionalString(value, field, 24);
  if (!normalized) return undefined;
  const digits = normalized.replace(/^whatsapp:/i, "").replace(/[\s().-]/g, "");
  if (!phonePattern.test(digits)) throw new BadRequestError(`${field} must be an E.164 number`);
  return digits;
}

function channelConfig(value: unknown, field: "sms" | "whatsapp"): TwilioChannelConfiguration {
  const input = object(value, field);
  if (typeof input.enabled !== "boolean") {
    throw new BadRequestError(`${field}.enabled must be true or false`);
  }
  const messagingServiceSid = optionalString(
    input.messagingServiceSid,
    `${field}.messagingServiceSid`,
    40,
  );
  if (messagingServiceSid && !messagingServiceSidPattern.test(messagingServiceSid)) {
    throw new BadRequestError(`${field}.messagingServiceSid is invalid`);
  }
  const from = phone(input.from, `${field}.from`);
  const contentTemplateSid = optionalString(
    input.contentTemplateSid,
    `${field}.contentTemplateSid`,
    40,
  );
  if (contentTemplateSid && !contentSidPattern.test(contentTemplateSid)) {
    throw new BadRequestError(`${field}.contentTemplateSid is invalid`);
  }
  if (input.enabled && !messagingServiceSid && !from) {
    throw new BadRequestError(`${field} needs a Messaging Service SID or sender number`);
  }
  return {
    enabled: input.enabled,
    ...(messagingServiceSid ? { messagingServiceSid } : {}),
    ...(from ? { from } : {}),
    ...(contentTemplateSid ? { contentTemplateSid } : {}),
  };
}

export function validateSaveTwilioMessagingIntegration(
  input: unknown,
): SaveTwilioMessagingIntegrationInput {
  const value = object(input, "Twilio integration input");
  const accountSid = string(value.accountSid, "accountSid", 40);
  if (!accountSidPattern.test(accountSid)) throw new BadRequestError("accountSid is invalid");
  const apiKeySid = optionalString(value.apiKeySid, "apiKeySid", 40);
  if (apiKeySid && !apiKeySidPattern.test(apiKeySid)) {
    throw new BadRequestError("apiKeySid is invalid");
  }
  const apiKeySecret = optionalString(value.apiKeySecret, "apiKeySecret", 256);
  if (Boolean(apiKeySid) !== Boolean(apiKeySecret)) {
    throw new BadRequestError(
      "Enter both the API Key SID and secret, or leave both blank to keep the saved key",
    );
  }
  return {
    accountSid,
    ...(apiKeySid ? { apiKeySid } : {}),
    ...(apiKeySecret ? { apiKeySecret } : {}),
    sms: channelConfig(value.sms, "sms"),
    whatsapp: channelConfig(value.whatsapp, "whatsapp"),
  };
}

export function validateTwilioChannel(value: unknown): TwilioMessagingChannel {
  const channel = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (channel !== "SMS" && channel !== "WHATSAPP") {
    throw new BadRequestError("channel must be SMS or WHATSAPP");
  }
  return channel;
}

export function validateTwilioTestMessage(input: unknown): TwilioTestMessageInput {
  const value = object(input, "test message input");
  const channel = validateTwilioChannel(value.channel);
  const to = phone(value.to, "to");
  if (!to) throw new BadRequestError("to is required");
  const body = string(value.body, "body", 1600);
  const contentSid = optionalString(value.contentSid, "contentSid", 40);
  if (contentSid && !contentSidPattern.test(contentSid)) {
    throw new BadRequestError("contentSid is invalid");
  }
  const contentVariables = optionalString(value.contentVariables, "contentVariables", 4000);
  if (contentVariables) {
    try {
      const parsed = JSON.parse(contentVariables) as unknown;
      if (
        !parsed ||
        typeof parsed !== "object" ||
        Array.isArray(parsed) ||
        Object.values(parsed).some((value) => typeof value !== "string")
      ) {
        throw new Error("invalid");
      }
    } catch {
      throw new BadRequestError("contentVariables must be a JSON object");
    }
  }
  return {
    channel,
    to,
    body,
    ...(contentSid ? { contentSid } : {}),
    ...(contentVariables ? { contentVariables } : {}),
  };
}
