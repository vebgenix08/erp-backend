import type {
  TwilioChannelConfiguration,
  TwilioCredentialBundle,
  TwilioMessagingChannel,
  TwilioTestMessageInput,
} from "./twilio-messaging.model";

export interface TwilioAccountConfiguration {
  accountSid: string;
  credentials: TwilioCredentialBundle;
  sms: TwilioChannelConfiguration;
  whatsapp: TwilioChannelConfiguration;
}

export interface TwilioProviderResponse {
  sid?: string;
  status?: string;
  error_code?: number | null;
}

export class TwilioProviderError extends Error {
  constructor(
    message: string,
    readonly statusCode?: number,
    readonly providerCode?: number,
  ) {
    super(message);
    this.name = "TwilioProviderError";
  }
}

type Fetcher = typeof fetch;

function authorization(credentials: TwilioCredentialBundle): string {
  const encoded = Buffer.from(`${credentials.apiKeySid}:${credentials.apiKeySecret}`).toString(
    "base64",
  );
  return `Basic ${encoded}`;
}

function channelConfiguration(
  account: TwilioAccountConfiguration,
  channel: TwilioMessagingChannel,
): TwilioChannelConfiguration {
  return channel === "SMS" ? account.sms : account.whatsapp;
}

function parsePhone(value: string, channel: TwilioMessagingChannel): string {
  return channel === "WHATSAPP" ? `whatsapp:${value}` : value;
}

async function safeProviderError(response: Response): Promise<TwilioProviderError> {
  let providerCode: number | undefined;
  try {
    const value = (await response.json()) as TwilioProviderResponse;
    providerCode = typeof value.error_code === "number" ? value.error_code : undefined;
  } catch {
    // Keep provider response bodies out of logs and user-facing errors.
  }
  if (response.status === 401 || response.status === 403) {
    return new TwilioProviderError(
      "Twilio rejected the API credentials.",
      response.status,
      providerCode,
    );
  }
  if (response.status === 404) {
    return new TwilioProviderError(
      "Twilio could not find the configured Messaging Service.",
      response.status,
      providerCode,
    );
  }
  if (response.status === 429) {
    return new TwilioProviderError(
      "Twilio is rate-limiting this request. Try again shortly.",
      response.status,
      providerCode,
    );
  }
  return new TwilioProviderError(
    "Twilio could not complete the request.",
    response.status,
    providerCode,
  );
}

export async function verifyTwilioMessagingService(
  account: TwilioAccountConfiguration,
  channel: TwilioMessagingChannel,
  fetcher: Fetcher = fetch,
): Promise<void> {
  const configuration = channelConfiguration(account, channel);
  const sid = configuration.messagingServiceSid?.trim();
  const url = sid
    ? `https://api.twilio.com/2010-04-01/Accounts/${account.accountSid}/Messaging/Services/${sid}.json`
    : `https://api.twilio.com/2010-04-01/Accounts/${account.accountSid}.json`;
  const response = await fetcher(url, {
    method: "GET",
    headers: { Authorization: authorization(account.credentials), Accept: "application/json" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw await safeProviderError(response);
  const service = (await response.json()) as { sid?: unknown };
  if (service.sid !== (sid ?? account.accountSid)) {
    throw new TwilioProviderError(
      sid
        ? "Twilio returned a different Messaging Service."
        : "Twilio returned a different account.",
    );
  }
}

export async function sendTwilioTestMessage(
  account: TwilioAccountConfiguration,
  input: TwilioTestMessageInput,
  fetcher: Fetcher = fetch,
): Promise<{ messageSid: string; status: string }> {
  const configuration = channelConfiguration(account, input.channel);
  if (!configuration.enabled) {
    throw new TwilioProviderError(
      `${input.channel === "SMS" ? "SMS" : "WhatsApp"} is disabled for this tenant.`,
    );
  }

  const form = new URLSearchParams();
  form.set("To", parsePhone(input.to, input.channel));
  if (configuration.messagingServiceSid) {
    form.set("MessagingServiceSid", configuration.messagingServiceSid);
  } else if (configuration.from) {
    form.set("From", parsePhone(configuration.from, input.channel));
  } else {
    throw new TwilioProviderError("Configure a sender or Messaging Service before sending a test.");
  }

  const contentSid = input.contentSid ?? configuration.contentTemplateSid;
  if (contentSid) {
    form.set("ContentSid", contentSid);
    if (input.contentVariables) form.set("ContentVariables", input.contentVariables);
  } else {
    form.set("Body", input.body);
  }

  const response = await fetcher(
    `https://api.twilio.com/2010-04-01/Accounts/${account.accountSid}/Messages.json`,
    {
      method: "POST",
      headers: {
        Authorization: authorization(account.credentials),
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form,
      signal: AbortSignal.timeout(12_000),
    },
  );
  if (!response.ok) throw await safeProviderError(response);

  const result = (await response.json()) as TwilioProviderResponse;
  if (typeof result.sid !== "string" || !result.sid.trim()) {
    throw new TwilioProviderError("Twilio accepted the request without returning a message ID.");
  }
  return { messageSid: result.sid, status: result.status ?? "queued" };
}
