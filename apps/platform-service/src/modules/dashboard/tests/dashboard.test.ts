import test from "node:test";
import assert from "node:assert/strict";
import { DashboardRepository } from "../dashboard.repository";

test("dashboard summary aggregates platform counts", async () => {
  const repository = new DashboardRepository({
    tenants: Promise.resolve({
      list: async () =>
        [
          { status: "ACTIVE" },
          { status: "SUSPENDED" },
          { status: "INACTIVE", deletedAt: new Date() },
        ] as any,
    } as any),
    featureFlags: Promise.resolve({
      list: async () => [{ isEnabled: true }, { isEnabled: false }] as any,
    } as any),
    auditLogs: Promise.resolve({
      list: async () => [{}, {}, {}] as any,
    } as any),
    bootstraps: Promise.resolve({
      list: async () => [{}, {}] as any,
    } as any),
  });

  const result = await repository.getSummary();
  assert.equal(result.tenantCount, 2);
  assert.equal(result.activeTenantCount, 1);
  assert.equal(result.suspendedTenantCount, 1);
  assert.equal(result.bootstrapCount, 2);
  assert.equal(result.activeFeatureFlagCount, 1);
  assert.equal(result.auditLogCount, 3);
});

test("dashboard creates data repositories when the summary is requested", async () => {
  const loaded: string[] = [];
  const repository = new DashboardRepository({
    tenants: { list: async () => [] } as any,
    createFeatureFlags: async () => {
      loaded.push("features");
      return { list: async () => [] } as any;
    },
    createAuditLogs: async () => {
      loaded.push("audit");
      return { list: async () => [] } as any;
    },
    createBootstraps: async () => {
      loaded.push("bootstraps");
      return { list: async () => [] } as any;
    },
  });

  await repository.getSummary();
  assert.equal(loaded.join(","), "features,audit,bootstraps");
});
