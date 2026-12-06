import test from "node:test";
import assert from "node:assert/strict";
import { buildS3UploadPostConditions, createS3StorageUrlPort } from "../s3-storage-url.port";

test("S3 signed POST binds upload type, tenant key, and maximum object size", () => {
  assert.deepEqual(
    buildS3UploadPostConditions({
      contentType: "application/pdf",
      storageKey: "tenant_1/student/file.pdf",
      maximumFileBytes: 100 * 1024 * 1024,
    }),
    [
      ["content-length-range", 1, 100 * 1024 * 1024],
      ["eq", "$Content-Type", "application/pdf"],
      ["eq", "$key", "tenant_1/student/file.pdf"],
    ],
  );
});

test("S3 presigned POST embeds the upload size limit without contacting AWS", async () => {
  const env = (globalThis as unknown as {
    process: { env: Record<string, string | undefined> };
  }).process.env;
  const oldValues = {
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    region: env.AWS_REGION,
  };
  env.AWS_ACCESS_KEY_ID = "LOCAL_TEST_ACCESS_KEY";
  env.AWS_SECRET_ACCESS_KEY = "LOCAL_TEST_SECRET_KEY";
  env.AWS_REGION = "ap-south-1";
  try {
    const port = createS3StorageUrlPort();
    const signed = await port.createUploadUrl({
      bucket: "private-test-bucket",
      storageKey: "tenant_1/student/file.pdf",
      contentType: "application/pdf",
      sizeBytes: 1024,
      maximumFileBytes: 100 * 1024 * 1024,
      expiresInSeconds: 900,
    });
    const buffer = (globalThis as unknown as {
      Buffer: { from(value: string, encoding: string): { toString(encoding: string): string } };
    }).Buffer;
    const policy = JSON.parse(buffer.from(signed.fields.Policy!, "base64").toString("utf8")) as {
      conditions: Array<Record<string, unknown> | unknown[]>;
      expiration: string;
    };

    assert.equal(signed.fields.key, "tenant_1/student/file.pdf");
    assert.equal(signed.fields["Content-Type"], "application/pdf");
    assert.ok(
      policy.conditions.some(
        (condition) =>
          Array.isArray(condition) &&
          condition[0] === "content-length-range" &&
          condition[2] === 100 * 1024 * 1024,
      ),
    );
    assert.match(policy.expiration, /^\d{4}-\d\d-\d\dT/);
  } finally {
    if (oldValues.accessKeyId === undefined) delete env.AWS_ACCESS_KEY_ID;
    else env.AWS_ACCESS_KEY_ID = oldValues.accessKeyId;
    if (oldValues.secretAccessKey === undefined) delete env.AWS_SECRET_ACCESS_KEY;
    else env.AWS_SECRET_ACCESS_KEY = oldValues.secretAccessKey;
    if (oldValues.region === undefined) delete env.AWS_REGION;
    else env.AWS_REGION = oldValues.region;
  }
});
