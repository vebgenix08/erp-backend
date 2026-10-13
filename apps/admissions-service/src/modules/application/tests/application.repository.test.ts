import test from "node:test";
import assert from "node:assert/strict";
import { removeLegacyApplicationNumberIndex } from "../application.repository";

test("application repository initialization tolerates a not-yet-created collection", async () => {
  const dropped: string[] = [];
  const collection = {
    async indexes() {
      throw Object.assign(new Error("namespace does not exist"), {
        code: 26,
        codeName: "NamespaceNotFound",
      });
    },
    async dropIndex(name: string) {
      dropped.push(name);
    },
  };

  await removeLegacyApplicationNumberIndex(collection);

  assert.deepEqual(dropped, []);
});

test("application repository removes the legacy number index once when present", async () => {
  const dropped: string[] = [];
  const collection = {
    async indexes() {
      return [
        { name: "_id_" },
        { name: "tenantId_1_applicationNumber_1" },
        { name: "uq_tenant_application_number" },
      ];
    },
    async dropIndex(name: string) {
      dropped.push(name);
    },
  };

  await removeLegacyApplicationNumberIndex(collection);

  assert.deepEqual(dropped, ["tenantId_1_applicationNumber_1"]);
});

test("application repository does not drop indexes when the legacy index is absent", async () => {
  const dropped: string[] = [];
  const collection = {
    async indexes() {
      return [{ name: "_id_" }, { name: "uq_tenant_application_number" }];
    },
    async dropIndex(name: string) {
      dropped.push(name);
    },
  };

  await removeLegacyApplicationNumberIndex(collection);

  assert.deepEqual(dropped, []);
});
