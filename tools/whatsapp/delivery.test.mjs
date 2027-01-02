import test from "node:test";
import assert from "node:assert/strict";
import { deliver, hasGrant, stillAbsent } from "./delivery.mjs";
const link = { enabled: true, tenantId: "one", generation: "link1", state: "CONNECTED" };
const job = {
  ...link,
  expiresAt: new Date(Date.now() + 20000),
  kind: "ABSENCE",
  payload: { phone: "919876543210", message: "Attendance" },
};
test("does not use another tenant, stale connection or expired queue item", async () => {
  for (const change of [{ tenantId: "two" }, { generation: "old" }, { expiresAt: new Date(0) }]) {
    assert.equal(
      await deliver({ ...job, ...change }, link, { sendMessage: () => assert.fail() }),
      "CANCELLED",
    );
  }
});
test("rejects disabled modules even when a connection was previously active", async () => {
  for (const enabled of [undefined, false])
    assert.equal(
      await deliver(job, { ...link, enabled }, { sendMessage: () => assert.fail() }),
      "CANCELLED",
    );
});
test("receipts require a PDF and one recipient", async () => {
  const calls = [];
  const socket = {
    sendMessage: async (...data) => {
      calls.push(data);
      return { key: { id: "1" } };
    },
  };
  assert.equal(await deliver({ ...job, kind: "RECEIPT" }, link, socket), "FAILED");
  assert.equal(
    await deliver(
      {
        ...job,
        kind: "RECEIPT",
        payload: { ...job.payload, pdf: { base64: "JVBERi0=", fileName: "receipt.pdf" } },
      },
      link,
      socket,
    ),
    "SUBMITTED",
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "919876543210@s.whatsapp.net");
  assert.equal(calls[0][1].document.toString(), "%PDF-");
});
test("an uncertain submission is never automatically retried", async () => {
  let calls = 0;
  assert.equal(
    await deliver(job, link, {
      sendMessage: async () => {
        calls++;
        throw Error();
      },
    }),
    "UNKNOWN",
  );
  assert.equal(calls, 1);
});

test("automatic work is cancelled after opt-out or re-enabling, including jobs already claimed", async () => {
  const createdAt = new Date();
  const candidate = { ...job, automatic: true, createdAt };
  const socket = { sendMessage: async () => ({ key: { id: "one" } }) };
  for (const current of [
    link,
    { ...link, absencesSince: new Date(+createdAt + 1) },
    { ...link, receiptsSince: createdAt },
  ])
    assert.equal(await deliver(candidate, current, socket), "CANCELLED");
  assert.equal(
    await deliver(candidate, { ...link, absencesSince: createdAt }, socket),
    "SUBMITTED",
  );
});

test("missing, revoked, reissued or cross-tenant access cannot deliver queued messages", () => {
  const updatedAt = new Date();
  const row = { ...link, grantVersion: updatedAt.toISOString() };
  const grant = { tenantId: link.tenantId, featureCode: "WHATSAPP", status: "ENABLED", updatedAt };
  assert.equal(hasGrant(row, [grant]), true);
  assert.equal(hasGrant(link, [grant]), false);
  for (const records of [
    [],
    [{ ...grant, tenantId: "south" }],
    [{ ...grant, status: "DISABLED" }],
    [{ ...grant, updatedAt: new Date(0) }],
    [grant, { ...grant, featureCode: "COMMUNICATIONS", status: "DISABLED" }],
  ])
    assert.equal(hasGrant(row, records), false);
});

test("preflight blocks corrections, changed contacts and revoked policies", async () => {
  const candidate = {
    ...job,
    automatic: true,
    scope: {
      sessionId: "s",
      absentStudentId: "a",
      campusId: "c",
      academicYearId: "y",
      day: "2027-01-02",
    },
  };
  let absent = true,
    phone = "9876543210";
  const db = {
    collection: (name) => ({
      findOne: async (filter) => {
        assert.equal(filter.tenantId, "one");
        if (name === "academics_students") return { guardian: { phone } };
        if (name === "attendance_sessions") {
          assert.deepEqual(filter.students, { $elemMatch: { studentId: "a", status: "ABSENT" } });
          return absent;
        }
        return true;
      },
    }),
  };
  assert.equal(await stillAbsent(candidate, link, db), true);
  assert.equal(await stillAbsent(candidate, { ...link, policyVersion: 1 }, db), false);
  absent = false;
  assert.equal(await stillAbsent(candidate, link, db), false);
  absent = true;
  phone = "9876543211";
  assert.equal(await stillAbsent(candidate, link, db), false);
});
test("submission persists the provider reference once without retry on uncertainty", async () => {
  const ids = [];
  assert.equal(
    await deliver(job, link, { sendMessage: async () => ({ key: { id: "ref" } }) }, (id) =>
      ids.push(id),
    ),
    "SUBMITTED",
  );
  assert.deepEqual(ids, ["ref"]);
  assert.equal(
    await deliver(job, link, {
      sendMessage: async () => {
        throw Error("timeout");
      },
    }),
    "UNKNOWN",
  );
});
