import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";

let cachedKey: Promise<string> | undefined;
let client: SecretsManagerClient | undefined;

function runtimeEnv(): Record<string, string | undefined> {
  return (
    (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env ?? {}
  );
}

export function loadTwilioCredentialEncryptionKey(): Promise<string> {
  const env = runtimeEnv();
  const localKey = env.TWILIO_CREDENTIAL_ENCRYPTION_KEY?.trim();
  if (localKey) return Promise.resolve(localKey);

  const secretId = env.TWILIO_CREDENTIAL_ENCRYPTION_SECRET_NAME?.trim();
  if (!secretId) return Promise.reject(new Error("Twilio credential encryption is not configured"));

  cachedKey ??= (async () => {
    client ??= new SecretsManagerClient(env.AWS_REGION ? { region: env.AWS_REGION } : {});
    const response = await client.send(new GetSecretValueCommand({ SecretId: secretId }));
    const value = response.SecretString?.trim();
    if (!value) throw new Error("Twilio credential encryption secret is empty");
    return value;
  })();
  return cachedKey;
}
