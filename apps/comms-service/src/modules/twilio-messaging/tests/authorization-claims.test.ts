import assert from "node:assert/strict";
import test from "node:test";
import type { InternalServiceInvoker, InternalServiceRequest } from "@school-erp/service-client";
import { createTwilioMessagingContext } from "../../../handlers/graphql";
import { getTwilioMessagingIntegration } from "../twilio-messaging.service";

test("Twilio admin checks use database role assignments instead of Cognito role claims", async () => {
  const environment = (
    globalThis as unknown as { process: { env: Record<string, string | undefined> } }
  ).process.env;
  const previousFunctionName = environment.IDENTITY_FUNCTION_NAME;
  environment.IDENTITY_FUNCTION_NAME = "identity-service-graphql-dev";

  const invoker: InternalServiceInvoker = {
    async invoke<TPayload, TResult>(
      _functionName: string,
      _request: InternalServiceRequest<TPayload>,
    ) {
      return {
        userId: "employee-1",
        principalId: "principal-1",
        role: "TEACHER",
        roles: [],
        permissions: [],
        scopes: [],
      } as TResult;
    },
  };

  try {
    const context = await createTwilioMessagingContext(
      {
        info: { fieldName: "twilioMessagingIntegration" },
        identity: {
          sub: "principal-1",
          claims: {
            "custom:tenantId": "tenant-1",
            "custom:role": "TENANT_ADMIN",
          },
        },
      },
      invoker,
    );

    assert.equal(context.authContext.user?.role, "TEACHER");
    await assert.rejects(
      () => getTwilioMessagingIntegration(context),
      /tenant admin access is required/i,
    );
  } finally {
    if (previousFunctionName === undefined) delete environment.IDENTITY_FUNCTION_NAME;
    else environment.IDENTITY_FUNCTION_NAME = previousFunctionName;
  }
});
