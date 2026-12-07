import type { AuthContext } from "@school-erp/auth";

export type TwilioMessagingChannel = "SMS" | "WHATSAPP";

export interface TwilioChannelConfiguration {
  enabled: boolean;
  messagingServiceSid?: string;
  from?: string;
  contentTemplateSid?: string;
}

export interface TwilioCredentialBundle {
  apiKeySid: string;
  apiKeySecret: string;
}

export interface EncryptedTwilioCredentials {
  version: 1;
  iv: string;
  authTag: string;
  ciphertext: string;
}

export interface TwilioMessagingIntegrationRecord {
  id: string;
  tenantId: string;
  environment: string;
  accountSid: string;
  sms: TwilioChannelConfiguration;
  whatsapp: TwilioChannelConfiguration;
  credentials: EncryptedTwilioCredentials;
  createdBy: string;
  updatedBy: string;
  createdAt: Date;
  updatedAt: Date;
  lastVerifiedAt?: Date;
  lastVerifiedChannel?: TwilioMessagingChannel;
  lastVerificationMessage?: string;
  lastTestAt?: Date;
  lastTestChannel?: TwilioMessagingChannel;
  lastTestMessageSid?: string;
  lastTestStatus?: string;
  lastTestRecipientMasked?: string;
}

export interface TwilioMessagingIntegrationView {
  configured: boolean;
  environment: "Development" | "Production" | "Local";
  accountSid?: string;
  hasCredentials: boolean;
  sms: TwilioChannelConfiguration;
  whatsapp: TwilioChannelConfiguration;
  updatedAt?: string;
  lastVerifiedAt?: string;
  lastVerifiedChannel?: TwilioMessagingChannel;
  lastVerificationMessage?: string;
  lastTestAt?: string;
  lastTestChannel?: TwilioMessagingChannel;
  lastTestMessageSid?: string;
  lastTestStatus?: string;
  lastTestRecipientMasked?: string;
}

export interface SaveTwilioMessagingIntegrationInput {
  accountSid: string;
  apiKeySid?: string;
  apiKeySecret?: string;
  sms: TwilioChannelConfiguration;
  whatsapp: TwilioChannelConfiguration;
}

export interface TwilioMessagingContext {
  tenantId: string;
  userId: string;
  authContext: AuthContext;
}

export interface TwilioConnectionTestResult {
  channel: TwilioMessagingChannel;
  connected: boolean;
  message: string;
  checkedAt: string;
}

export interface TwilioTestMessageInput {
  channel: TwilioMessagingChannel;
  to: string;
  body: string;
  contentSid?: string;
  contentVariables?: string;
}

export interface TwilioTestMessageResult {
  channel: TwilioMessagingChannel;
  messageSid: string;
  status: string;
  recipientMasked: string;
}
