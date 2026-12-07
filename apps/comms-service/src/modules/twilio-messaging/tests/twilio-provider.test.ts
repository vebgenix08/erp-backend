import test from "node:test";
import assert from "node:assert/strict";
import { sendTwilioTestMessage, verifyTwilioMessagingService } from "../twilio-messaging.provider";
import type { TwilioAccountConfiguration } from "../twilio-messaging.provider";

const serviceSid = `MG${"c".repeat(32)}`;
const account: TwilioAccountConfiguration = {
  accountSid: `AC${"a".repeat(32)}`,
  credentials: { apiKeySid: `SK${"b".repeat(32)}`, apiKeySecret: "secret-value" },
  sms: { enabled: true, messagingServiceSid: serviceSid },
  whatsapp: {
    enabled: true,
    messagingServiceSid: serviceSid,
    contentTemplateSid: `HX${"d".repeat(32)}`,
  },
};

test("connection verification uses API-key auth and makes no send request", async () => {
  let method = "";
  let requestUrl = "";
  const fetcher: typeof fetch = async (input, init) => {
    method = init?.method ?? "GET";
    requestUrl = String(input);
    const authorization = new Headers(init?.headers).get("Authorization");
    assert.equal(
      Buffer.from(authorization!.replace("Basic ", ""), "base64").toString(),
      `${account.credentials.apiKeySid}:secret-value`,
    );
    return new Response(JSON.stringify({ sid: serviceSid }), { status: 200 });
  };
  await verifyTwilioMessagingService(account, "SMS", fetcher);
  assert.equal(method, "GET");
  assert.match(requestUrl, /Messaging\/Services\/MG/);
});

test("connection verification supports a direct sender without a Messaging Service", async () => {
  let requestUrl = "";
  const directSenderAccount: TwilioAccountConfiguration = {
    ...account,
    sms: { enabled: true, from: "+15551234567" },
  };
  const fetcher: typeof fetch = async (input) => {
    requestUrl = String(input);
    return new Response(JSON.stringify({ sid: account.accountSid }), { status: 200 });
  };
  await verifyTwilioMessagingService(directSenderAccount, "SMS", fetcher);
  assert.match(requestUrl, /\/Accounts\/AC[a-f0-9]{32}\.json$/);
});

test("WhatsApp test uses the configured template and namespaced phone numbers", async () => {
  let requestBody = "";
  const fetcher: typeof fetch = async (_input, init) => {
    requestBody = String(init?.body ?? "");
    return new Response(JSON.stringify({ sid: "SM123", status: "queued" }), { status: 201 });
  };
  const result = await sendTwilioTestMessage(
    account,
    { channel: "WHATSAPP", to: "+919876543210", body: "Test" },
    fetcher,
  );
  const form = new URLSearchParams(requestBody);
  assert.equal(form.get("To"), "whatsapp:+919876543210");
  assert.equal(form.get("MessagingServiceSid"), serviceSid);
  assert.equal(form.get("ContentSid"), account.whatsapp.contentTemplateSid);
  assert.equal(form.has("Body"), false);
  assert.deepEqual(result, { messageSid: "SM123", status: "queued" });
});

test("provider errors do not surface Twilio response text", async () => {
  const fetcher: typeof fetch = async () =>
    new Response(
      JSON.stringify({ message: "secret credential leaked by provider", error_code: 20003 }),
      {
        status: 401,
      },
    );
  await assert.rejects(verifyTwilioMessagingService(account, "SMS", fetcher), (error: Error) => {
    assert.equal(error.message, "Twilio rejected the API credentials.");
    assert.equal(error.message.includes("secret credential"), false);
    return true;
  });
});
