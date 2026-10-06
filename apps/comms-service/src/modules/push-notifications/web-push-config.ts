import type { WebPushConfiguration } from "./push-notifications.model";

let cached: WebPushConfiguration | undefined;

function runtimeEnv(): Record<string, string | undefined> {
  return (
    (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env ?? {}
  );
}

function parseConfiguration(value: string): WebPushConfiguration {
  const parsed = JSON.parse(value) as Record<string, unknown>;
  const publicKey = typeof parsed.publicKey === "string" ? parsed.publicKey.trim() : "";
  const privateKey = typeof parsed.privateKey === "string" ? parsed.privateKey.trim() : "";
  const subject = typeof parsed.subject === "string" ? parsed.subject.trim() : "";
  if (!publicKey || !privateKey || !subject) {
    throw new Error("Web Push secret must contain publicKey, privateKey and subject");
  }
  return { publicKey, privateKey, subject };
}

export async function loadWebPushConfiguration(): Promise<WebPushConfiguration | null> {
  if (cached) return cached;
  const env = runtimeEnv();
  if (env.WEB_PUSH_PUBLIC_KEY && env.WEB_PUSH_PRIVATE_KEY && env.WEB_PUSH_SUBJECT) {
    cached = {
      publicKey: env.WEB_PUSH_PUBLIC_KEY,
      privateKey: env.WEB_PUSH_PRIVATE_KEY,
      subject: env.WEB_PUSH_SUBJECT,
    };
    return cached;
  }
  const secretId = env.WEB_PUSH_SECRET_NAME?.trim();
  if (!secretId) return null;
  try {
    const { GetSecretValueCommand, SecretsManagerClient } = await import(
      "@aws-sdk/client-secrets-manager"
    );
    const client = new SecretsManagerClient(env.AWS_REGION ? { region: env.AWS_REGION } : {});
    const result = await client.send(new GetSecretValueCommand({ SecretId: secretId }));
    if (!result.SecretString) return null;
    cached = parseConfiguration(result.SecretString);
    return cached;
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "ResourceNotFoundException" || name === "ResourceNotFound") return null;
    throw error;
  }
}
