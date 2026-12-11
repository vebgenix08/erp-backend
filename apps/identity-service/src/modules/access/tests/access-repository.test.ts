import assert from "node:assert/strict";
import test from "node:test";
import type { CollectionAdapter } from "@school-erp/mongodb";
import { MongoAccessRepository } from "../access.repository";

interface TestBinding extends Record<string, unknown> {
  _id: string;
  id: string;
  tenantId: string;
  roleId: string;
  permission: string;
  createdAt: Date;
  updatedAt: Date;
}

test("concurrent Mongo role permission reconciliation tolerates unique-key races", async () => {
  const records = new Map<string, TestBinding>();
  const keyOf = (value: { tenantId: string; roleId: string; permission: string }) =>
    `${value.tenantId}\u0000${value.roleId}\u0000${value.permission}`;
  const bindings = {
    name: "identity_role_permissions",
    findMany: async (filter: Partial<TestBinding>) =>
      [...records.values()].filter(
        (record) =>
          record.tenantId === filter.tenantId &&
          (filter.roleId === undefined || record.roleId === filter.roleId),
      ),
    findOne: async (filter: Partial<TestBinding>) => records.get(keyOf(filter as never)) ?? null,
    findOneAndUpdate: async (
      filter: Pick<TestBinding, "tenantId" | "roleId" | "permission">,
      update: { $setOnInsert: TestBinding },
      options?: { upsert?: boolean },
    ) => {
      const key = keyOf(filter);
      const existing = records.get(key);
      if (existing) return existing;
      if (!options?.upsert) return null;

      // Let concurrent upserts observe the same missing permission.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (records.has(key)) throw Object.assign(new Error("duplicate key"), { code: 11000 });

      const value = update.$setOnInsert;
      records.set(key, value);
      return value;
    },
  } as unknown as CollectionAdapter<TestBinding>;
  const repository = new MongoAccessRepository({} as never, bindings as never);
  const permissions = ["settings.campuses.read", "settings.dashboard.read"];

  await Promise.all(
    Array.from({ length: 8 }, () =>
      repository.ensureRolePermissions("tenant-1", "tenant-admin-role", permissions),
    ),
  );

  const stored = await repository.listRolePermissions("tenant-1");
  assert.deepEqual(
    stored
      .filter((binding) => binding.roleId === "tenant-admin-role")
      .map((b) => b.permission)
      .sort(),
    permissions.sort(),
  );
});
