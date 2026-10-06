import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const webPush = require("web-push");
const secretId = process.env.WEB_PUSH_SECRET_NAME?.trim();

if (!secretId) throw new Error("WEB_PUSH_SECRET_NAME is required");

const { GetSecretValueCommand, PutSecretValueCommand, SecretsManagerClient } = await import(
  "@aws-sdk/client-secrets-manager"
);
const client = new SecretsManagerClient();

try {
  const current = await client.send(new GetSecretValueCommand({ SecretId: secretId }));
  if (current.SecretString) {
    const value = JSON.parse(current.SecretString);
    if (value.publicKey && value.privateKey && value.subject) {
      console.log("Development browser push keys are already configured.");
      process.exit(0);
    }
  }
} catch (error) {
  if (!(error instanceof Error) || error.name !== "ResourceNotFoundException") throw error;
}

const keys = webPush.generateVAPIDKeys();
const value = JSON.stringify({
  publicKey: keys.publicKey,
  privateKey: keys.privateKey,
  subject: "mailto:ags@vebgenix.com",
});
await client.send(new PutSecretValueCommand({ SecretId: secretId, SecretString: value }));
console.log("Development browser push keys were created in Secrets Manager.");
