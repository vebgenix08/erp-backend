import assert from "node:assert/strict";
import test from "node:test";
import { App, RemovalPolicy, Stack } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import type { EnvironmentConfig } from "../lib/config";
import { CognitoUserPool } from "../lib/constructs/cognito-user-pool";

test("Cognito app client allows profile edits but blocks authorization attributes", () => {
  const app = new App();
  const stack = new Stack(app, "CognitoAttributePermissionsTest");
  new CognitoUserPool(stack, "UserPool", {
    config: {
      environment: "prod",
      cognitoEmailMode: "COGNITO_DEFAULT",
      allowedOrigins: ["https://app.vebgenix.com"],
      region: "ap-south-1",
      removalPolicy: RemovalPolicy.RETAIN,
    } as EnvironmentConfig,
  });

  const resources = Template.fromStack(stack).findResources("AWS::Cognito::UserPoolClient");
  const client = Object.values(resources)[0] as {
    Properties: { WriteAttributes?: string[] };
  };
  assert.deepEqual([...client.Properties.WriteAttributes].sort(), [
    "email",
    "family_name",
    "given_name",
    "name",
    "phone_number",
  ]);
  assert.equal(client.Properties.WriteAttributes?.includes("custom:role"), false);
  assert.equal(client.Properties.WriteAttributes?.includes("custom:tenantId"), false);
});
