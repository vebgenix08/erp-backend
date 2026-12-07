import assert from "node:assert/strict";
import test from "node:test";
import { ForbiddenError, ValidationError } from "@school-erp/errors";
import { handleSettingsGraphql } from "../graphql";

test("platform campus counts require the verified SUPER_ADMIN Cognito group", async () => {
  let error: unknown;
  try {
    await handleSettingsGraphql({
      info: { fieldName: "platformTenantCampusCounts" },
      arguments: { tenantIds: ["tenant-1"] },
      identity: {
        claims: { "custom:role": "SUPER_ADMIN", "cognito:groups": ["TENANT_ADMIN"] },
      },
    });
  } catch (caught) {
    error = caught;
  }
  assert.equal(error instanceof ForbiddenError, true);
});

test("platform campus counts return only requested tenant IDs", async () => {
  let requestedIds: string[] = [];
  const result = await handleSettingsGraphql(
    {
      info: { fieldName: "platformTenantCampusCounts" },
      arguments: { tenantIds: ["tenant-1", "tenant-2"] },
      identity: { claims: { "cognito:groups": '["SUPER_ADMIN"]' } },
    },
    {
      getActiveCampusCounts: async (tenantIds) => {
        requestedIds = tenantIds;
        return tenantIds.map((tenantId) => ({
          tenantId,
          activeCampusCount: tenantId === "tenant-1" ? 6 : 0,
        }));
      },
    },
  );

  assert.equal(requestedIds.join(","), "tenant-1,tenant-2");
  assert.equal(
    JSON.stringify(result),
    JSON.stringify([
      { tenantId: "tenant-1", activeCampusCount: 6 },
      { tenantId: "tenant-2", activeCampusCount: 0 },
    ]),
  );
});

test("platform campus counts validate the tenant ID list before querying", async () => {
  let error: unknown;
  try {
    await handleSettingsGraphql({
      info: { fieldName: "platformTenantCampusCounts" },
      arguments: { tenantIds: ["tenant-1", " "] },
      identity: { claims: { "cognito:groups": ["SUPER_ADMIN"] } },
    });
  } catch (caught) {
    error = caught;
  }
  assert.equal(error instanceof ValidationError, true);
});
