import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { EncryptedTwilioCredentials, TwilioCredentialBundle } from "./twilio-messaging.model";

function encryptionKey(masterKey: string): Buffer {
  if (!masterKey.trim()) throw new Error("Twilio credential encryption key is unavailable");
  return createHash("sha256").update(masterKey, "utf8").digest();
}

function associatedData(tenantId: string, environment: string): Buffer {
  return Buffer.from(`twilio-credentials:v1:${environment}:${tenantId}`, "utf8");
}

export function encryptTwilioCredentials(
  credentials: TwilioCredentialBundle,
  masterKey: string,
  tenantId: string,
  environment: string,
): EncryptedTwilioCredentials {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(masterKey), iv);
  cipher.setAAD(associatedData(tenantId, environment));
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(credentials), "utf8"),
    cipher.final(),
  ]);
  return {
    version: 1,
    iv: iv.toString("base64url"),
    authTag: cipher.getAuthTag().toString("base64url"),
    ciphertext: ciphertext.toString("base64url"),
  };
}

export function decryptTwilioCredentials(
  encrypted: EncryptedTwilioCredentials,
  masterKey: string,
  tenantId: string,
  environment: string,
): TwilioCredentialBundle {
  if (encrypted.version !== 1) throw new Error("Unsupported Twilio credential format");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(masterKey),
    Buffer.from(encrypted.iv, "base64url"),
  );
  decipher.setAAD(associatedData(tenantId, environment));
  decipher.setAuthTag(Buffer.from(encrypted.authTag, "base64url"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(encrypted.ciphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
  const value = JSON.parse(plaintext) as Record<string, unknown>;
  if (typeof value.apiKeySid !== "string" || typeof value.apiKeySecret !== "string") {
    throw new Error("Stored Twilio credentials are invalid");
  }
  return { apiKeySid: value.apiKeySid, apiKeySecret: value.apiKeySecret };
}
