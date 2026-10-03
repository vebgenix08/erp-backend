import { createRouter } from "@school-erp/api";
import { registerFinanceRoutes } from "./routes";
import { configuredAuthorizationMiddleware } from "@school-erp/service-client";
export function createFinanceApp() {
  const router = createRouter();
  router.use(configuredAuthorizationMiddleware());
  return registerFinanceRoutes(router);
}
export const financeApp = createFinanceApp();
