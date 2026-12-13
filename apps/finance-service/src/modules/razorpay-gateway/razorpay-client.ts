import { createHmac, timingSafeEqual } from "node:crypto";
import { BadRequestError } from "@school-erp/errors";
import type { RazorpayCredentials } from "./razorpay-gateway.model";

export interface RazorpayOrderResponse {
  id: string;
  amount: number;
  currency: string;
  receipt?: string | null;
  status: string;
}

export interface RazorpayPaymentResponse {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
  captured: boolean;
  created_at: number;
  method?: string;
  bank?: string | null;
  error_code?: string;
  error_description?: string;
  error_source?: string;
  error_step?: string;
  error_reason?: string;
}

export interface RazorpayApi {
  createOrder(input: {
    amount: number;
    currency: "INR";
    receipt: string;
    notes: Record<string, string>;
  }): Promise<RazorpayOrderResponse>;
  fetchPayment(paymentId: string): Promise<RazorpayPaymentResponse>;
  fetchOrderPayments(orderId: string): Promise<RazorpayPaymentResponse[]>;
  testConnection(): Promise<void>;
}

export class RazorpayHttpClient implements RazorpayApi {
  constructor(private readonly credentials: RazorpayCredentials) {}

  private async request<T>(path: string, init?: RequestInit) {
    const response = await fetch(`https://api.razorpay.com/v1${path}`, {
      ...init,
      headers: {
        authorization: `Basic ${btoa(`${this.credentials.keyId}:${this.credentials.keySecret}`)}`,
        "content-type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const nested = payload.error as { description?: string } | undefined;
      throw new BadRequestError(nested?.description || "Razorpay rejected the request");
    }
    return payload as T;
  }

  createOrder(input: {
    amount: number;
    currency: "INR";
    receipt: string;
    notes: Record<string, string>;
  }) {
    return this.request<RazorpayOrderResponse>("/orders", {
      method: "POST",
      body: JSON.stringify({ ...input, payment_capture: 1 }),
    });
  }

  fetchPayment(paymentId: string) {
    return this.request<RazorpayPaymentResponse>(`/payments/${encodeURIComponent(paymentId)}`);
  }

  async fetchOrderPayments(orderId: string) {
    const response = await this.request<{ items?: RazorpayPaymentResponse[] }>(
      `/orders/${encodeURIComponent(orderId)}/payments`,
    );
    return response.items ?? [];
  }

  async testConnection() {
    await this.request("/orders?count=1");
  }
}

function verifyHmac(payload: string, signature: string, secret: string) {
  if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = new TextEncoder().encode(
    createHmac("sha256", secret).update(payload).digest("hex"),
  );
  const received = new TextEncoder().encode(signature.toLowerCase());
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export function verifyRazorpayCheckoutSignature(
  orderId: string,
  paymentId: string,
  signature: string,
  secret: string,
) {
  return verifyHmac(`${orderId}|${paymentId}`, signature, secret);
}

export function verifyRazorpayWebhookSignature(rawBody: string, signature: string, secret: string) {
  return verifyHmac(rawBody, signature, secret);
}
