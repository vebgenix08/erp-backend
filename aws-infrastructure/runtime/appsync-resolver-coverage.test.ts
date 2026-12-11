import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { App, Duration, Stack, aws_lambda as lambda, aws_logs as logs } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import type { EnvironmentConfig } from "../lib/config";
import { AppSyncStack } from "../lib/stacks/appsync-stack";

function schemaRootFields(schema: string, typeName: "Query" | "Mutation") {
  const body =
    schema.match(new RegExp(`^type\\s+${typeName}\\s+\\{([\\s\\S]*?)^\\}`, "m"))?.[1] ?? "";
  return [...body.matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(|:)/gm)].map(([, name]) => name!);
}

test("AppSync stack registers a resolver for every Query and Mutation schema field", () => {
  const app = new App();
  const env = { account: "123456789012", region: "ap-south-1" };
  const supportStack = new Stack(app, "ResolverCoverageSupport", { env });
  const serviceFunction = new lambda.Function(supportStack, "Service", {
    runtime: lambda.Runtime.NODEJS_22_X,
    handler: "index.handler",
    code: lambda.Code.fromInline("exports.handler = async () => null;"),
    timeout: Duration.seconds(10),
  });
  const stack = new AppSyncStack(app, "ResolverCoverage", {
    env,
    config: {
      environment: "dev",
      accountId: env.account,
      region: env.region,
      graphqlApiName: "graphql-api-resolver-coverage",
      appSyncWafEnabled: false,
      logRetentionDays: logs.RetentionDays.ONE_WEEK,
    } as EnvironmentConfig,
    userPoolId: "ap-south-1_testpool",
    platformGraphqlFunction: serviceFunction,
    identityGraphqlFunction: serviceFunction,
    settingsGraphqlFunction: serviceFunction,
    academicsGraphqlFunction: serviceFunction,
    admissionsGraphqlFunction: serviceFunction,
    financeGraphqlFunction: serviceFunction,
    commsGraphqlFunction: serviceFunction,
  });
  const schema = readFileSync(
    path.resolve(process.cwd(), "../graphql-api/generated/schema.graphql"),
    "utf8",
  );
  const resolvers = Template.fromStack(stack).findResources("AWS::AppSync::Resolver");
  const registered = new Set(
    Object.values(resolvers).map(
      (resource) => `${resource.Properties?.TypeName}:${resource.Properties?.FieldName}` as string,
    ),
  );
  const missing = (["Query", "Mutation"] as const).flatMap((typeName) =>
    schemaRootFields(schema, typeName)
      .filter((fieldName) => !registered.has(`${typeName}:${fieldName}`))
      .map((fieldName) => `${typeName}:${fieldName}`),
  );

  assert.deepEqual(missing, []);
});
