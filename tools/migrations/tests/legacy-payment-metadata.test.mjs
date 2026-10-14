import assert from "node:assert/strict";
import test from "node:test";
import { legacyPaymentMetadata, missingMetadataFilter } from "../legacy-payment-metadata.mjs";

test("maps legacy payment remarks and reference numbers to new payment fields", () => {
  assert.deepEqual(legacyPaymentMetadata({ remarks: "Bus fee paid", referenceNumber: "UTR-123" }), {
    reference: "UTR-123",
    note: "Bus fee paid",
  });
});

test("does not replace metadata already present in the new ERP", () => {
  assert.deepEqual(
    legacyPaymentMetadata(
      { remarks: "Old note", referenceNumber: "UTR-123" },
      { note: "Reviewed note", reference: "Verified ref" },
    ),
    {},
  );
});

test("keeps fallback support for source note/reference fields", () => {
  assert.deepEqual(legacyPaymentMetadata({ note: "Note", reference: "Ref" }), {
    note: "Note",
    reference: "Ref",
  });
});

test("filters each update to fields that remain empty", () => {
  assert.deepEqual(missingMetadataFilter({ note: "x", reference: "y" }), {
    $and: [
      { $or: [{ note: { $exists: false } }, { note: null }, { note: "" }] },
      { $or: [{ reference: { $exists: false } }, { reference: null }, { reference: "" }] },
    ],
  });
});
