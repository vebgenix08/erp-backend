import assert from "node:assert/strict";
import test from "node:test";
import { customizeAdminInvite, type CognitoCustomMessageEvent } from "../custom-message";

function event(overrides: Partial<CognitoCustomMessageEvent> = {}): CognitoCustomMessageEvent {
  return {
    triggerSource: "CustomMessage_AdminCreateUser",
    request: {
      userAttributes: { name: "Ananya Rao", email: "ananya@example.com" },
      usernameParameter: "{username}",
      codeParameter: "{####}",
    },
    response: {},
    ...overrides,
  };
}

test("admin invite greets by the employee name and preserves Cognito placeholders", () => {
  const result = customizeAdminInvite(event(), "https://dev.example.com/login");

  assert.equal(result.response.emailSubject, "Your Vebgenix ERP account is ready");
  assert.match(result.response.emailMessage ?? "", /Respected Ananya Rao,/);
  assert.match(result.response.emailMessage ?? "", /\{username\}/);
  assert.match(result.response.emailMessage ?? "", /\{####\}/);
  assert.match(result.response.emailMessage ?? "", /https:\/\/dev\.example\.com\/login/);
  assert.doesNotMatch(result.response.emailMessage ?? "", /Dear ananya@example\.com/);
});

test("admin invite safely escapes names and uses a neutral fallback when a name is absent", () => {
  const named = customizeAdminInvite(
    event({
      request: {
        userAttributes: { name: "<Ananya & Co>" },
        usernameParameter: "{username}",
        codeParameter: "{####}",
      },
    }),
    "https://dev.example.com/login",
  );
  assert.match(named.response.emailMessage ?? "", /Respected &lt;Ananya &amp; Co&gt;,/);

  const unnamed = customizeAdminInvite(
    event({
      request: {
        userAttributes: { email: "person@example.com" },
        usernameParameter: "{username}",
        codeParameter: "{####}",
      },
    }),
    "https://dev.example.com/login",
  );
  assert.match(unnamed.response.emailMessage ?? "", /Respected there,/);
  assert.doesNotMatch(unnamed.response.emailMessage ?? "", /Respected person@example\.com/);
});

test("other Cognito message events pass through unchanged", () => {
  const original = event({ triggerSource: "CustomMessage_ForgotPassword" });

  assert.equal(customizeAdminInvite(original, "https://dev.example.com/login"), original);
  assert.equal(original.response.emailMessage, undefined);
});
