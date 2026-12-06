import assert from "node:assert/strict";
import test from "node:test";
import { handleCommsGraphql } from "../../../handlers/graphql";

test("a custom SUPER_ADMIN claim alone cannot read platform delivery events", async () => {
  await assert.rejects(
    () =>
      handleCommsGraphql({
        info: { fieldName: "inviteDeliveryEvents" },
        arguments: { email: "recipient@example.com" },
        identity: {
          sub: "tenant-user",
          claims: { "custom:role": "SUPER_ADMIN" },
        },
      }),
    /platform administrator access is required/i,
  );
});
