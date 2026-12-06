import test from "node:test";
import assert from "node:assert/strict";
import { toIdentityApiRequest, toHttpApiResponse } from "../session-http.adapter";

test("session HTTP adapter maps verified API Gateway JWT claims", () => {
  const request = toIdentityApiRequest({
    rawPath: "/session/me",
    headers: { authorization: "Bearer token" },
    requestContext: {
      requestId: "request_1",
      http: { method: "GET" },
      authorizer: {
        jwt: {
          claims: {
            sub: "user_1",
            email: "teacher@example.edu",
            "custom:tenantId": "tenant_1",
            "custom:role": "TEACHER",
          },
        },
      },
    },
  });

  assert.equal(request.path, "/session/me");
  assert.equal(request.authContext?.user?.id, "user_1");
  assert.equal(request.authContext?.user?.role, "TEACHER");
  assert.equal(request.tenantContext?.tenantId, "tenant_1");
});

test("session HTTP adapter resolves platform role from Cognito group claims", () => {
  const request = toIdentityApiRequest({
    requestContext: {
      http: { method: "GET" },
      authorizer: {
        jwt: {
          claims: {
            sub: "platform_admin_1",
            email: "admin@vebgenix.com",
            "cognito:groups": '["SUPER_ADMIN"]',
          },
        },
      },
    },
  });

  assert.equal(request.authContext?.user?.role, "SUPER_ADMIN");
  assert.equal(request.tenantContext, undefined);
});

test("session HTTP adapter resolves tenant admin from a serialized group claim", () => {
  const request = toIdentityApiRequest({
    requestContext: {
      http: { method: "GET" },
      authorizer: {
        jwt: {
          claims: {
            sub: "tenant_admin_1",
            "cognito:groups": "TENANT_ADMIN,OTHER_GROUP",
          },
        },
      },
    },
  });

  assert.equal(request.authContext?.user?.role, "TENANT_ADMIN");
});

test("session HTTP adapter does not trust a custom tenant-admin role without its Cognito group", () => {
  const request = toIdentityApiRequest({
    requestContext: {
      http: { method: "GET" },
      authorizer: {
        jwt: {
          claims: {
            sub: "forged_admin_1",
            "custom:tenantId": "tenant_1",
            "custom:role": "TENANT_ADMIN",
          },
        },
      },
    },
  });

  assert.equal(request.authContext?.user?.role, undefined);
});

test("session HTTP adapter ignores a non-admin custom role when the user is in the admin group", () => {
  const request = toIdentityApiRequest({
    requestContext: {
      http: { method: "GET" },
      authorizer: {
        jwt: {
          claims: {
            sub: "teacher_1",
            "custom:role": "TEACHER",
            "cognito:groups": '["SUPER_ADMIN"]',
          },
        },
      },
    },
  });

  assert.equal(request.authContext?.user?.role, "SUPER_ADMIN");
});

test("session HTTP adapter serializes API responses for Lambda proxy", () => {
  assert.deepEqual(toHttpApiResponse({ statusCode: 200, body: { ok: true } }), {
    statusCode: 200,
    headers: undefined,
    body: '{"ok":true}',
  });
});
