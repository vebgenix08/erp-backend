import test from "node:test";
import assert from "node:assert/strict";
import {
  InMemoryNumberingRepository,
  ensureDefaultNumberingPolicies,
} from "../numbering.repository";
import { numberingSample } from "../numbering.mapper";
import { validateNumberingPolicy } from "../numbering.validator";
test("creates one default policy per numbering stream without duplicates", async () => {
  const repo = new InMemoryNumberingRepository();
  const first = await ensureDefaultNumberingPolicies(repo, "tenant_1");
  const second = await ensureDefaultNumberingPolicies(repo, "tenant_1");
  assert.equal(first.length, 15);
  assert.equal(second.length, 15);
  assert.equal(new Set(second.map((v) => v.stream)).size, 15);
  assert.equal(
    second.find((v) => v.stream === "STUDY_CERTIFICATE")?.format,
    "STU/{YEAR}/{SEQUENCE}",
  );
  assert.equal(second.find((v) => v.stream === "CLASS_REGISTER")?.active, false);
  assert.equal(
    second.find((v) => v.stream === "RECEIPT")?.format,
    "RCP/{ACADEMIC_YEAR_SHORT}/{SEQUENCE}",
  );
});

test("accepts and previews short academic-year tokens for receipt numbers", () => {
  const policy = validateNumberingPolicy({
    stream: "RECEIPT",
    name: "Receipt number",
    format: "RCP/{ACADEMIC_YEAR_SHORT}/{SEQUENCE}",
    prefix: "RCP",
    separator: "/",
    padding: 6,
    scope: "ACADEMIC_YEAR",
    reset: "ACADEMIC_YEAR",
  });
  assert.equal(numberingSample({ ...policy, nextNumber: 49 }), "RCP/26-27/000049");
});
test("isolates policies by tenant", async () => {
  const repo = new InMemoryNumberingRepository();
  await ensureDefaultNumberingPolicies(repo, "tenant_1");
  assert.equal((await repo.list("tenant_2")).length, 0);
});
