import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const environment = process.argv.find((value) => value === "dev" || value === "prod");
const reconcile = process.argv.includes("--reconcile");
if (!environment) {
  console.error("Usage: node tools/deploy/appsync-ownership.mjs <dev|prod> [--reconcile]");
  process.exit(2);
}

const awsExecutable = "aws";
const region = process.env.AWS_REGION?.trim();
const profile = process.env.AWS_PROFILE?.trim();
const stackName = `appsync-${environment}`;
const templatePath = path.resolve("aws-infrastructure", "cdk.out", `${stackName}.template.json`);

function aws(args) {
  const command = [
    ...args,
    ...(region ? ["--region", region] : []),
    ...(profile ? ["--profile", profile] : []),
    "--output",
    "json",
  ];
  const result = spawnSync(awsExecutable, command, { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(result.stderr?.trim() || `AWS CLI failed: aws ${command.join(" ")}`);
  }
  return result.stdout ? JSON.parse(result.stdout) : undefined;
}

const stackResources = aws([
  "cloudformation",
  "list-stack-resources",
  "--stack-name",
  stackName,
  "--query",
  "StackResourceSummaries[?ResourceType=='AWS::AppSync::Resolver'].PhysicalResourceId",
]);
const owned = new Set();
let apiId;
for (const physicalId of stackResources) {
  const match = String(physicalId).match(
    /apis\/([^/]+)\/types\/(Query|Mutation|Subscription)\/resolvers\/(.+)$/,
  );
  if (!match) continue;
  apiId ??= match[1];
  owned.add(`${match[2]}:${match[3]}`);
}
if (!apiId)
  throw new Error(`${stackName} has no CloudFormation-owned resolver to identify its API`);

const template = JSON.parse(readFileSync(templatePath, "utf8"));
const desired = new Set(
  Object.values(template.Resources ?? {})
    .filter((resource) => resource.Type === "AWS::AppSync::Resolver")
    .map((resource) => `${resource.Properties.TypeName}:${resource.Properties.FieldName}`),
);
const schema = readFileSync(path.resolve("graphql-api", "generated", "schema.graphql"), "utf8");
const missingSchemaResolvers = ["Query", "Mutation"].flatMap((typeName) => {
  const body = schema.match(new RegExp(`^type ${typeName} \\{([\\s\\S]*?)^\\}`, "m"))?.[1] ?? "";
  const fields = [...body.matchAll(/^  ([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(|:)/gm)].map(
    ([, name]) => name,
  );
  return fields
    .filter((fieldName) => !desired.has(`${typeName}:${fieldName}`))
    .map((fieldName) => `${typeName}:${fieldName}`);
});
if (missingSchemaResolvers.length) {
  throw new Error(
    `GraphQL operations are missing AppSync resolvers from the synthesized stack: ${missingSchemaResolvers.join(", ")}`,
  );
}
const requiredExaminationResolvers = [
  "Query:examinationEventPage",
  "Query:examinationEventWorkspace",
  "Query:generateExaminationOperationsReport",
  "Query:examinationResultsWorkspace",
  "Query:examinationResultRunHistory",
  "Query:teacherSectionExaminationWorkspace",
  "Query:examinationSchemePage",
  "Query:examinationRosterWorkspace",
  "Query:examinationLogisticsWorkspace",
  "Query:examinationAttendanceWorkspace",
  "Query:examinationMarksWorkspace",
  "Query:examinationEvaluatorQueue",
  "Query:examinationMarkReviewQueue",
  "Mutation:saveExaminationEvent",
  "Mutation:deleteExaminationEvent",
  "Mutation:transitionExaminationEvent",
  "Mutation:saveExaminationScheme",
  "Mutation:transitionExaminationScheme",
  "Mutation:freezeExaminationRoster",
  "Mutation:amendExaminationRoster",
  "Mutation:saveExaminationLogistics",
  "Mutation:generateExaminationSeating",
  "Mutation:saveExaminationAttendance",
  "Mutation:saveExaminationMarks",
  "Mutation:submitExaminationMarkSheet",
  "Mutation:reviewExaminationMarkSheet",
  "Mutation:calculateExaminationResults",
  "Mutation:approveExaminationResults",
  "Mutation:publishExaminationResults",
  "Mutation:openExaminationCorrection",
  "Mutation:decideExaminationCorrection",
  "Mutation:applyExaminationCorrection",
];
const missingExaminationResolvers = requiredExaminationResolvers.filter((key) => !desired.has(key));
if (missingExaminationResolvers.length) {
  throw new Error(
    `formal examination AppSync resolvers are missing from the synthesized stack: ${missingExaminationResolvers.join(", ")}`,
  );
}
const live = [];
for (const typeName of ["Query", "Mutation", "Subscription"]) {
  const resolvers = aws([
    "appsync",
    "list-resolvers",
    "--api-id",
    apiId,
    "--type-name",
    typeName,
    "--query",
    "resolvers[].{fieldName:fieldName,typeName:typeName}",
  ]);
  for (const resolver of resolvers) live.push(`${resolver.typeName}:${resolver.fieldName}`);
}

const unownedDesired = live.filter((key) => !owned.has(key) && desired.has(key)).sort();
const unmanagedUnexpected = live.filter((key) => !owned.has(key) && !desired.has(key)).sort();
const missing = [...desired].filter((key) => !live.includes(key)).sort();

if (reconcile) {
  for (const key of unownedDesired) {
    const separator = key.indexOf(":");
    const typeName = key.slice(0, separator);
    const fieldName = key.slice(separator + 1);
    aws([
      "appsync",
      "delete-resolver",
      "--api-id",
      apiId,
      "--type-name",
      typeName,
      "--field-name",
      fieldName,
    ]);
    console.log(`Removed unowned resolver for CDK adoption: ${key}`);
  }
}

console.log(
  JSON.stringify(
    {
      stackName,
      apiId,
      desired: desired.size,
      live: live.length,
      owned: owned.size,
      unownedDesired,
      unmanagedUnexpected,
      missing,
      reconciled: reconcile ? unownedDesired.length : 0,
    },
    null,
    2,
  ),
);

if ((!reconcile && unownedDesired.length) || unmanagedUnexpected.length || missing.length) {
  process.exit(1);
}
