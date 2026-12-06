import type { StorageUrlPort } from "./files.service";
import { BadRequestError } from "@school-erp/errors";

type UploadPostCondition = ["content-length-range", number, number] | ["eq", string, string];

export function buildS3UploadPostConditions(input: {
  contentType: string;
  storageKey: string;
  maximumFileBytes: number;
}): UploadPostCondition[] {
  return [
    ["content-length-range", 1, input.maximumFileBytes],
    ["eq", "$Content-Type", input.contentType],
    ["eq", "$key", input.storageKey],
  ];
}

let singleton: StorageUrlPort | undefined;

export function createS3StorageUrlPort(): StorageUrlPort {
  if (singleton) return singleton;
  singleton = {
    async verifyUpload(input) {
      const { HeadObjectCommand, S3Client } = await import("@aws-sdk/client-s3");
      let object;
      try {
        object = await new S3Client({}).send(
          new HeadObjectCommand({ Bucket: input.bucket, Key: input.storageKey }),
        );
      } catch (error) {
        if (
          (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404
        ) {
          throw new BadRequestError("uploaded file was not found in storage");
        }
        throw error;
      }
      if (object.ContentType?.toLowerCase() !== input.contentType.toLowerCase())
        throw new BadRequestError("uploaded file type does not match");
      if (input.sizeBytes !== undefined && object.ContentLength !== input.sizeBytes)
        throw new BadRequestError("uploaded file size does not match");
    },
    async createUploadUrl(input) {
      const [{ S3Client }, { createPresignedPost }] = await Promise.all([
        import("@aws-sdk/client-s3"),
        import("@aws-sdk/s3-presigned-post"),
      ]);
      const expiresAt = new Date(Date.now() + input.expiresInSeconds * 1000);
      const { url, fields } = await createPresignedPost(new S3Client({}), {
        Bucket: input.bucket,
        Key: input.storageKey,
        Conditions: buildS3UploadPostConditions(input),
        Fields: { "Content-Type": input.contentType, key: input.storageKey },
        Expires: input.expiresInSeconds,
      });
      return {
        url,
        expiresAt,
        fields,
      };
    },
    async createDownloadUrl(input) {
      const [{ GetObjectCommand, S3Client }, { getSignedUrl }] = await Promise.all([
        import("@aws-sdk/client-s3"),
        import("@aws-sdk/s3-request-presigner"),
      ]);
      const expiresAt = new Date(Date.now() + input.expiresInSeconds * 1000);
      const url = await getSignedUrl(
        new S3Client({}),
        new GetObjectCommand({ Bucket: input.bucket, Key: input.storageKey }),
        { expiresIn: input.expiresInSeconds },
      );
      return { url, expiresAt };
    },
  };
  return singleton;
}
