import assert from "node:assert/strict";
import test from "node:test";
import type { RequestContext } from "@school-erp/api";
import { createCampusSetup } from "../campus-setup.service";
import {
  campusSequenceFloor,
  ensureCampusSequence,
  InMemoryCampusSetupRepository,
} from "../campus-setup.repository";

const context: RequestContext = {
  requestId: "request_setup",
  path: "graphql:createCampusSetup",
  method: "POST",
  headers: {},
  query: {},
  params: {},
  body: {},
  tenantContext: { tenantId: "tenant_one", source: "request", resolvedAt: new Date() },
  authContext: {
    source: "request",
    authenticatedAt: new Date(),
    user: { id: "admin", permissions: ["settings.campuses.create"], source: "request" },
  },
};
test("campus sequence initialization is atomic and reconciles existing campus codes", async () => {
  const records = new Map<string, { _id: string; tenantId: string; value: number }>();
  const sequences = {
    async findOneAndUpdate(
      filter: { _id: string },
      update: { $max: { value: number }; $set: { tenantId: string } },
    ) {
      await Promise.resolve();
      const record = records.get(filter._id) ?? {
        _id: filter._id,
        tenantId: update.$set.tenantId,
        value: 0,
      };
      record.value = Math.max(record.value, update.$max.value);
      records.set(filter._id, record);
      return record;
    },
  } as unknown as Parameters<typeof ensureCampusSequence>[0];

  await Promise.all([
    ensureCampusSequence(sequences, "tenant_one", 4),
    ensureCampusSequence(sequences, "tenant_one", 4),
  ]);

  assert.equal(records.size, 1);
  assert.equal(records.get("campus:tenant_one")?.tenantId, "tenant_one");
  assert.equal(records.get("campus:tenant_one")?.value, 4);
  await ensureCampusSequence(sequences, "tenant_one", 6);
  assert.equal(records.get("campus:tenant_one")?.value, 6);
});

test("campus sequence initialization retries a duplicate-key upsert race", async () => {
  const records = new Map<string, { _id: string; tenantId: string; value: number }>();
  let upsertAttempts = 0;
  const sequences = {
    async findOneAndUpdate(
      filter: { _id: string },
      update: { $max?: { value: number }; $set?: { tenantId: string } },
      options?: { upsert?: boolean },
    ) {
      if (options?.upsert) {
        upsertAttempts += 1;
        if (upsertAttempts === 2) {
          const duplicate = new Error("duplicate key") as Error & { code: number };
          duplicate.code = 11000;
          throw duplicate;
        }
      }
      let record = records.get(filter._id);
      if (!record && options?.upsert) {
        record = {
          _id: filter._id,
          tenantId: update.$set?.tenantId ?? "tenant_one",
          value: 0,
        };
        records.set(filter._id, record);
      }
      if (record && update.$max) record.value = Math.max(record.value, update.$max.value);
      return record ?? null;
    },
  } as unknown as Parameters<typeof ensureCampusSequence>[0];

  await Promise.all([
    ensureCampusSequence(sequences, "tenant_one", 4),
    ensureCampusSequence(sequences, "tenant_one", 4),
  ]);

  assert.equal(records.get("campus:tenant_one")?.value, 4);
});

test("campus sequence initialization repairs a colliding legacy row by tenant-specific ID", async () => {
  const records = new Map([
    ["campus:tenant_one", { _id: "campus:tenant_one", tenantId: "", value: 3 }],
  ]);
  const sequences = {
    async findOneAndUpdate(
      filter: { _id: string },
      update: { $max: { value: number }; $set: { tenantId: string } },
    ) {
      const record = records.get(filter._id);
      if (!record) return null;
      record.value = Math.max(record.value, update.$max.value);
      record.tenantId = update.$set.tenantId;
      return record;
    },
  } as unknown as Parameters<typeof ensureCampusSequence>[0];
  await ensureCampusSequence(sequences, "tenant_one", 4);

  assert.equal(records.get("campus:tenant_one")?._id, "campus:tenant_one");
  assert.equal(records.get("campus:tenant_one")?.tenantId, "tenant_one");
  assert.equal(records.get("campus:tenant_one")?.value, 4);
});

test("campus sequence floor follows the largest existing campus code", () => {
  assert.equal(campusSequenceFloor(["CAMP-003", "CAMP-001", "CAMP-004", "CAMP-002"]), 4);
  assert.equal(campusSequenceFloor(["legacy", "CAMP-9", "CAMP-010"]), 10);
});

test("campus setup atomically creates a campus and all selected academic units", async () => {
  const repository = new InMemoryCampusSetupRepository();
  const result = await createCampusSetup(
    context,
    {
      name: "Vidyanagara Campus",
      academicUnits: [
        { name: "CBSE School", type: "SCHOOL", curriculumOrAffiliationId: "CBSE" },
        { name: "PU College", type: "PU", curriculumOrAffiliationId: "KARNATAKA_PUE" },
        {
          name: "Degree College",
          type: "DEGREE",
          curriculumOrAffiliationId: "BENGALURU_UNIVERSITY",
        },
        {
          name: "Diploma College",
          type: "DIPLOMA",
          curriculumOrAffiliationId: "STATE_TECHNICAL_BOARD",
        },
        { name: "Continuing Education", type: "OTHER", curriculumOrAffiliationId: "INDEPENDENT" },
      ],
    },
    { repository },
  );
  assert.equal(
    result.academicUnits.map((unit) => unit.type).join(","),
    "SCHOOL,PU,DEGREE,DIPLOMA,OTHER",
  );
  assert.equal(result.academicUnits.length, 5);
  assert.equal(repository.campuses.size, 1);
  assert.equal(repository.academicUnits.size, 5);
});
test("campus setup rejects duplicate unit combinations before writing", async () => {
  const repository = new InMemoryCampusSetupRepository();
  await assert.rejects(
    () =>
      createCampusSetup(
        context,
        {
          name: "Invalid Campus",
          academicUnits: [
            { name: "CBSE School", type: "SCHOOL", curriculumOrAffiliationId: "CBSE" },
            { name: "Second CBSE School", type: "SCHOOL", curriculumOrAffiliationId: "CBSE" },
          ],
        },
        { repository },
      ),
    /duplicate academic units/,
  );
  assert.equal(repository.campuses.size, 0);
});
test("one campus can own independent CBSE, State Board and ICSE school units", async () => {
  const repository = new InMemoryCampusSetupRepository();
  const result = await createCampusSetup(
    context,
    {
      name: "Multi Board Campus",
      academicUnits: [
        { name: "CBSE Wing", type: "SCHOOL", curriculumOrAffiliationId: "CBSE" },
        { name: "State Board Wing", type: "SCHOOL", curriculumOrAffiliationId: "STATE_BOARD" },
        { name: "ICSE Wing", type: "SCHOOL", curriculumOrAffiliationId: "ICSE" },
      ],
    },
    { repository },
  );
  assert.equal(
    result.academicUnits
      .map((unit) => unit.curriculumOrAffiliationId)
      .sort()
      .join(","),
    "CBSE,ICSE,STATE_BOARD",
  );
  assert.equal(new Set(result.academicUnits.map((unit) => unit.id)).size, 3);
});
