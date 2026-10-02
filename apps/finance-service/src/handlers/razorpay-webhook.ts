import { ValidationError, toErrorResponse } from "@school-erp/errors";
import { processRazorpayWebhook } from "../modules/razorpay-gateway/razorpay-gateway.service";
import { hydrateFinanceRuntimeConfig } from "./runtime-config";

interface RazorpayWebhookEvent {
  body?: string | null;
  headers?: Record<string, string | undefined>;
  isBase64Encoded?: boolean;
  pathParameters?: { webhookKey?: string };
  requestContext?: { requestId?: string };
}

function header(event: RazorpayWebhookEvent, name: string) {
  const match = Object.entries(event.headers ?? {}).find(
    ([key]) => key.toLowerCase() === name.toLowerCase(),
  );
  return match?.[1]?.trim();
}

function rawBody(event: RazorpayWebhookEvent) {
  if (!event.body) return "";
  if (!event.isBase64Encoded) return event.body;
  const binary = atob(event.body);
  return new TextDecoder().decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)));
}

export async function handler(event: RazorpayWebhookEvent) {
  const traceId = event.requestContext?.requestId;
  try {
    await hydrateFinanceRuntimeConfig();
    const webhookKey = event.pathParameters?.webhookKey?.trim();
    const signature = header(event, "x-razorpay-signature");
    const eventId = header(event, "x-razorpay-event-id");
    const body = rawBody(event);
    const issues = [
      ...(!webhookKey ? [{ field: "webhookKey", message: "webhook key is required" }] : []),
      ...(!signature ? [{ field: "x-razorpay-signature", message: "signature is required" }] : []),
      ...(!eventId ? [{ field: "x-razorpay-event-id", message: "event id is required" }] : []),
      ...(!body ? [{ field: "body", message: "request body is required" }] : []),
    ];
    if (issues.length) throw new ValidationError(issues);
    const result = await processRazorpayWebhook(webhookKey!, eventId!, signature!, body);
    return {
      statusCode: 200,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
      body: JSON.stringify(result),
    };
  } catch (error) {
    const response = toErrorResponse(error, traceId);
    return {
      statusCode: response.statusCode,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
      body: JSON.stringify(response.body),
    };
  }
}
