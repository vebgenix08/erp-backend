import assert from "node:assert/strict";
import test from "node:test";
import { hasTrustedTenantAdminGroup } from "../../../handlers/graphql";

test("custom tenant-admin claim cannot trigger first-admin bootstrap", () => {
  assert.equal(
    hasTrustedTenantAdminGroup({
      info: { fieldName: "identityUsers" },
      identity: {
        sub: "user-1",
        claims: { "custom:role": "TENANT_ADMIN", "custom:tenantId": "tenant-1" },
      },
    }),
    false,
  );
});

test("server-managed tenant-admin group can trigger first-admin bootstrap", () => {
  assert.equal(
    hasTrustedTenantAdminGroup({
      info: { fieldName: "identityUsers" },
      identity: {
        sub: "tenant-admin-1",
        claims: { "cognito:groups": ["TENANT_ADMIN"] },
      },
    }),
    true,
  );
});
