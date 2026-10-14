import { createRequire } from "node:module";
import { argv, cwd, env } from "node:process";
import { legacyPaymentMetadata, missingMetadataFilter } from "./legacy-payment-metadata.mjs";

const require = createRequire(`${cwd()}/packages/mongodb/package.json`);
const { MongoClient } = require("mongodb");
const sourceUri = env.LEGACY_MONGODB_URI?.trim();
const targetUri = env.NEW_PROD_MONGODB_URI?.trim();
const sourceDatabase = env.LEGACY_MONGODB_DATABASE?.trim() || "vebgenix_prod";
const tenantSlug = env.TARGET_TENANT_SLUG?.trim() || "wisdomapp";
const apply = argv.includes("--apply");

if (!sourceUri || !targetUri)
  throw new Error("Set legacy and destination MongoDB URIs in the environment.");
if (new URL(sourceUri).hostname === new URL(targetUri).hostname)
  throw new Error("Legacy source and production destination must be different clusters.");

const sourceClient = new MongoClient(sourceUri, {
  serverSelectionTimeoutMS: 20_000,
  appName: "legacy-payment-metadata-source",
});
const targetClient = new MongoClient(targetUri, {
  serverSelectionTimeoutMS: 20_000,
  appName: "legacy-payment-metadata-backfill",
});

try {
  await Promise.all([sourceClient.connect(), targetClient.connect()]);
  const sourcePayments = await sourceClient
    .db(sourceDatabase)
    .collection("payments")
    .find({ status: "SUCCESS" })
    .toArray();
  const platform = targetClient.db("platform-service_prod");
  const tenant = await platform.collection("platform_tenants").findOne({ slug: tenantSlug });
  if (!tenant) throw new Error("Destination tenant was not found.");

  const finance = targetClient.db("finance-service_prod");
  const payments = finance.collection("finance_payments");
  const tenantId = String(tenant._id);
  const imported = await payments.find({ tenantId, "migration.source": "legacy_erp" }).toArray();
  const importedBySourceId = new Map(
    imported.map((payment) => [String(payment.migration.sourceId), payment]),
  );

  const operations = [];
  let missingTargets = 0;
  let sourceHasNoMetadata = 0;
  for (const sourcePayment of sourcePayments) {
    const targetPayment = importedBySourceId.get(String(sourcePayment._id));
    if (!targetPayment) {
      missingTargets += 1;
      continue;
    }
    const update = legacyPaymentMetadata(sourcePayment, targetPayment);
    if (!Object.keys(update).length) {
      sourceHasNoMetadata += 1;
      continue;
    }
    operations.push({
      updateOne: {
        filter: {
          _id: targetPayment._id,
          tenantId,
          "migration.source": "legacy_erp",
          ...missingMetadataFilter(update),
        },
        update: { $set: update },
      },
    });
  }

  const summary = {
    mode: apply ? "APPLY" : "DRY_RUN",
    tenantId,
    sourcePayments: sourcePayments.length,
    importedPayments: imported.length,
    candidateUpdates: operations.length,
    missingTargetPayments: missingTargets,
    sourcePaymentsWithoutMetadataOrAlreadyComplete: sourceHasNoMetadata,
  };
  if (apply && operations.length) {
    const result = await payments.bulkWrite(operations, { ordered: false });
    summary.modified = result.modifiedCount;
  }
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await Promise.allSettled([sourceClient.close(), targetClient.close()]);
}
