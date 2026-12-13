import assert from "node:assert/strict";
import test from "node:test";
import type { InternalServiceInvoker } from "@school-erp/service-client";
import { PlatformServiceTenantCapabilityAccessRepository } from "../tenant-capability-access.repository";

test("tenant capability access reads the authoritative platform service for one tenant", async () => {
  const calls: Array<{ functionName: string; operation: string; tenantId: string }> = [];
  const invoker: InternalServiceInvoker = {
    invoke: async <TPayload, TResult>(
      functionName: string,
      request: { operation: string; payload: TPayload },
    ) => {
      const payload = request.payload as { tenantId: string };
      calls.push({
        functionName,
        operation: request.operation,
        tenantId: payload.tenantId,
      });
      return ["COMMUNICATIONS", "COMMUNICATIONS", "NOT_A_CAPABILITY"] as TResult;
    },
  };
  const repository = new PlatformServiceTenantCapabilityAccessRepository(
    "platform-service-graphql-dev",
    invoker,
  );

  assert.deepEqual(await repository.listDisabled(" tenant-a "), ["COMMUNICATIONS"]);
  assert.deepEqual(calls, [
    {
      functionName: "platform-service-graphql-dev",
      operation: "LIST_DISABLED_TENANT_CAPABILITIES",
      tenantId: "tenant-a",
    },
  ]);
});

test("tenant capability access rejects a malformed platform response", async () => {
  const invoker: InternalServiceInvoker = {
    invoke: async <TPayload, TResult>(_name: string, request: { payload: TPayload }) => {
      void request.payload;
      return { unexpected: true } as TResult;
    },
  };
  const repository = new PlatformServiceTenantCapabilityAccessRepository("platform-dev", invoker);

  await assert.rejects(
    () => repository.listDisabled("tenant-a"),
    /invalid tenant capability response/,
  );
});

test("tenant capability access requires a configured platform function", () => {
  assert.throws(
    () => new PlatformServiceTenantCapabilityAccessRepository("  "),
    /PLATFORM_FUNCTION_NAME is required/,
  );
});
