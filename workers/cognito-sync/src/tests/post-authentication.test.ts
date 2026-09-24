import test from "node:test";
import assert from "node:assert/strict";
import { handlePostAuthentication } from "../index";

test("tenant administrator login completes the platform bootstrap", async () => {
  const calls: string[] = [];
  const event = {
    userName: "admin@example.com",
    request: {
      userAttributes: {
        sub: "auth-user-1",
        email: "Admin@Example.com",
        "custom:tenantId": "tenant_1",
        "custom:role": "TENANT_ADMIN",
      },
    },
  };

  const result = await handlePostAuthentication(event, {
    completeBootstrap: async (tenantId) => {
      calls.push(`bootstrap:${tenantId}`);
      return null;
    },
  });

  assert.equal(result, event);
  assert.deepEqual(calls, ["bootstrap:tenant_1"]);
});

test("staff login avoids synchronous post-authentication database work", async () => {
  const calls: string[] = [];
  await handlePostAuthentication(
    {
      userName: "teacher@example.com",
      request: {
        userAttributes: {
          email: "teacher@example.com",
          "custom:tenantId": "tenant_1",
          "custom:role": "TEACHER",
        },
      },
    },
    {
      completeBootstrap: async () => {
        calls.push("bootstrap");
        return null;
      },
    },
  );
  assert.deepEqual(calls, []);
});

test("platform-only login performs no tenant writes", async () => {
  let called = false;
  const event = {
    request: { userAttributes: { email: "platform@example.com", "custom:role": "SUPER_ADMIN" } },
  };
  await handlePostAuthentication(event, {
    completeBootstrap: async () => {
      called = true;
      return null;
    },
  });
  assert.equal(called, false);
});
