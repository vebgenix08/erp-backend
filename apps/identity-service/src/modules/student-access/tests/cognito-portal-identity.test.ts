import test from "node:test";
import assert from "node:assert/strict";
import { portalCognitoUsername } from "../../../handlers/cognito-portal-identity";

test("portal login IDs map to deterministic Cognito email usernames", () => {
  assert.equal(portalCognitoUsername(" TBL-S12345 "), "tbl-s12345@login.vebgenix.internal");
  assert.equal(portalCognitoUsername("TBL-P54321"), "tbl-p54321@login.vebgenix.internal");
});
