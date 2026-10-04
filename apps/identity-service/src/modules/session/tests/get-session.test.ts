import test from "node:test";
import assert from "node:assert/strict";
import { createSessionContext } from "./fixtures";
import { getSessionUseCase } from "../use-cases";

test("get session returns auth and tenant snapshots", async () => {
  const activations: Array<{ tenantId: string; email: string }> = [];
  const portalActivations: Array<{ tenantId: string; principalId: string }> = [];
  const result = await getSessionUseCase(createSessionContext(), {
    employeeLoginActivator: async (tenantId, email) => {
      activations.push({ tenantId, email });
    },
    employeeResolver: async () => ({
      fullName: "Ananya Rao",
      profilePhotoFileId: "file-profile-1",
    }),
    portalLoginActivator: async (tenantId, principalId) => {
      portalActivations.push({ tenantId, principalId });
    },
  });
  assert.equal(result.user.id, "user_test_1");
  assert.equal(result.tenant?.tenantId, "tenant_test_1");
  assert.equal(result.user.fullName, "Ananya Rao");
  assert.equal(result.user.profilePhotoFileId, "file-profile-1");
  assert.deepEqual(activations, [{ tenantId: "tenant_test_1", email: "user@example.com" }]);
  assert.deepEqual(portalActivations, [{ tenantId: "tenant_test_1", principalId: "user_test_1" }]);
});

test("get session bootstraps a tenant administrator before resolving authorization", async () => {
  const context = createSessionContext();
  context.authContext!.user!.role = "TENANT_ADMIN";
  const bootstrapped: string[] = [];

  await getSessionUseCase(context, {
    employeeLoginActivator: async () => undefined,
    employeeResolver: async () => null,
    portalLoginActivator: async () => undefined,
    tenantAdminBootstrapper: async (requestContext) => {
      bootstrapped.push(requestContext.authContext!.user!.id);
    },
  });

  assert.deepEqual(bootstrapped, ["user_test_1"]);
});

test("get session resolves independent session data concurrently", async () => {
  let releaseActivation!: () => void;
  const activationBlocker = new Promise<void>((resolve) => {
    releaseActivation = resolve;
  });
  let activationStarted = false;
  let employeeResolutionStarted = false;

  const pendingSession = getSessionUseCase(createSessionContext(), {
    repository: {
      getSelectedTenant: async () => null,
      saveSelectedTenant: async (_userId, tenant) => tenant,
      deleteSelectedTenant: async () => undefined,
    },
    employeeLoginActivator: async () => {
      activationStarted = true;
      await activationBlocker;
    },
    employeeResolver: async () => {
      employeeResolutionStarted = true;
      return null;
    },
    portalLoginActivator: async () => undefined,
  });

  assert.equal(activationStarted, true);
  assert.equal(employeeResolutionStarted, true);
  releaseActivation();
  await pendingSession;
});
