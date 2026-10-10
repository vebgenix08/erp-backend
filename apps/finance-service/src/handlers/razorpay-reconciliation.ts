import { reconcileRazorpayOrders } from "../modules/razorpay-gateway/razorpay-gateway.service";
import { hydrateFinanceRuntimeConfig } from "./runtime-config";

export async function handler() {
  await hydrateFinanceRuntimeConfig();
  const environment = (
    globalThis as unknown as {
      process?: { env?: Record<string, string | undefined> };
    }
  ).process?.env;
  const staleAfterMinutes = Number(environment?.RAZORPAY_RECONCILIATION_AGE_MINUTES ?? 10);
  const expireAfterHours = Number(environment?.RAZORPAY_ORDER_EXPIRY_HOURS ?? 24);
  return reconcileRazorpayOrders({
    staleAfterMinutes: Number.isFinite(staleAfterMinutes) ? staleAfterMinutes : 10,
    expireAfterHours: Number.isFinite(expireAfterHours) ? expireAfterHours : 24,
    limit: 100,
  });
}
