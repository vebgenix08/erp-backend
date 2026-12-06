import assert from "node:assert/strict";
import test from "node:test";
import { App, RemovalPolicy, Stack } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import type { EnvironmentConfig } from "../lib/config";
import { CognitoUserPool } from "../lib/constructs/cognito-user-pool";

test("Cognito app client cannot write authorization custom attributes", () => {
  const app = new App();
  const stack = new Stack(app, "CognitoAttributePermissionsTest");
  new CognitoUserPool(stack, "UserPool", {
    config: {
      environment: "dev",
      cognitoEmailMode: "COGNITO",
      removalPolicy: RemovalPolicy.RETAIN,
    } as EnvironmentConfig,
    loginUrl: "https://development.example.test/login",
  });

  const resources = Template.fromStack(stack).findResources("AWS::Cognito::UserPoolClient");
  const client = Object.values(resources)[0] as {
    Properties: { WriteAttributes?: string[] };
  };

  assert.deepEqual(client.Properties.WriteAttributes, []);
  assert.equal(client.Properties.WriteAttributes?.includes("custom:role"), false);
  assert.equal(client.Properties.WriteAttributes?.includes("custom:tenantId"), false);
});
