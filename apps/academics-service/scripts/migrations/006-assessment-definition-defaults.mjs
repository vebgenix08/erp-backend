import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { MongoClient } from "mongodb";

const secretId = process.env.MONGODB_SECRET_NAME?.trim();
if (!secretId) throw new Error("MONGODB_SECRET_NAME is required");
const region = process.env.AWS_REGION?.trim();
if (!region) throw new Error("AWS_REGION is required");
const stage = process.env.STAGE?.trim();
if (!stage) throw new Error("STAGE is required");
const apply = process.env.APPLY_MIGRATION === "true";

const secret = await new SecretsManagerClient({ region }).send(
  new GetSecretValueCommand({ SecretId: secretId }),
);
if (!secret.SecretString) throw new Error("MongoDB secret value is empty");
const trimmed = secret.SecretString.trim();
const parsed =
  trimmed.startsWith("mongodb://") || trimmed.startsWith("mongodb+srv://")
    ? { uri: trimmed }
    : JSON.parse(trimmed);
const uri = parsed.uri ?? parsed.mongodbUri ?? parsed.MONGODB_URI;
if (typeof uri !== "string" || !uri.trim()) {
  throw new Error("MongoDB secret does not contain a URI");
}

const client = new MongoClient(uri, { appName: "assessment-definition-defaults-migration" });
await client.connect();
try {
  const databaseName = process.env.MONGODB_DB_NAME?.trim() || `academics-service_${stage}`;
  const definitions = client.db(databaseName).collection("assessment_definitions");
  const invalid = {
    $or: [
      { passMarks: { $not: { $type: "number" } } },
      { weightage: { $not: { $type: "number" } } },
      { decimalPlaces: { $not: { $type: "number" } } },
      { scoringMode: { $nin: ["MARKS", "RUBRIC"] } },
      { commentsEnabled: { $not: { $type: "bool" } } },
      { moderationRequired: { $not: { $type: "bool" } } },
      { gradeScale: { $not: { $type: "array" } } },
      { rubricCriteria: { $not: { $type: "array" } } },
    ],
  };
  const matched = await definitions.countDocuments(invalid);
  let updated = 0;
  if (apply && matched) {
    const result = await definitions.updateMany(invalid, [
      {
        $set: {
          passMarks: { $cond: [{ $isNumber: "$passMarks" }, "$passMarks", 0] },
          weightage: { $cond: [{ $isNumber: "$weightage" }, "$weightage", 100] },
          decimalPlaces: { $cond: [{ $isNumber: "$decimalPlaces" }, "$decimalPlaces", 0] },
          scoringMode: {
            $cond: [{ $in: ["$scoringMode", ["MARKS", "RUBRIC"]] }, "$scoringMode", "MARKS"],
          },
          commentsEnabled: {
            $cond: [{ $eq: [{ $type: "$commentsEnabled" }, "bool"] }, "$commentsEnabled", true],
          },
          moderationRequired: {
            $cond: [
              { $eq: [{ $type: "$moderationRequired" }, "bool"] },
              "$moderationRequired",
              true,
            ],
          },
          gradeScale: {
            $cond: [{ $isArray: "$gradeScale" }, "$gradeScale", []],
          },
          rubricCriteria: {
            $cond: [{ $isArray: "$rubricCriteria" }, "$rubricCriteria", []],
          },
        },
      },
    ]);
    updated = result.modifiedCount;
  }
  const remaining = apply ? await definitions.countDocuments(invalid) : matched;
  console.log(JSON.stringify({ mode: apply ? "APPLY" : "DRY_RUN", matched, updated, remaining }));
  if (apply && remaining) process.exitCode = 2;
} finally {
  await client.close();
}
