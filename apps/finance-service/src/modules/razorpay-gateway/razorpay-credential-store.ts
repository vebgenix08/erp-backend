import {
  CreateSecretCommand,
  GetSecretValueCommand,
  PutSecretValueCommand,
  SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";
import type { RazorpayCredentials } from "./razorpay-gateway.model";

export interface RazorpayCredentialStore {
  get(tenantId: string): Promise<RazorpayCredentials | null>;
  save(tenantId: string, credentials: RazorpayCredentials): Promise<void>;
}

function safeTenantId(value: string) {
  const normalized = value.trim();
  if (!/^[A-Za-z0-9_-]{3,128}$/.test(normalized)) throw new Error("tenant ID is invalid");
  return normalized;
}

export class SecretsManagerRazorpayCredentialStore implements RazorpayCredentialStore {
  constructor(
    private readonly baseName: string,
    private readonly client = new SecretsManagerClient({}),
  ) {}

  private name(tenantId: string) {
    return `${this.baseName}/${safeTenantId(tenantId)}`;
  }

  async get(tenantId: string) {
    try {
      const result = await this.client.send(
        new GetSecretValueCommand({ SecretId: this.name(tenantId) }),
      );
      if (!result.SecretString) return null;
      const parsed = JSON.parse(result.SecretString) as Partial<RazorpayCredentials>;
      return parsed.keyId && parsed.keySecret && parsed.webhookSecret
        ? {
            keyId: parsed.keyId,
            keySecret: parsed.keySecret,
            webhookSecret: parsed.webhookSecret,
          }
        : null;
    } catch (error) {
      if ((error as { name?: string }).name === "ResourceNotFoundException") return null;
      throw error;
    }
  }

  async save(tenantId: string, credentials: RazorpayCredentials) {
    const name = this.name(tenantId);
    const secret = JSON.stringify(credentials);
    try {
      await this.client.send(new PutSecretValueCommand({ SecretId: name, SecretString: secret }));
    } catch (error) {
      if ((error as { name?: string }).name !== "ResourceNotFoundException") throw error;
      try {
        await this.client.send(
          new CreateSecretCommand({
            Name: name,
            Description: "Tenant Razorpay credentials managed by the ERP finance service",
            SecretString: secret,
            Tags: [{ Key: "erp:integration", Value: "razorpay" }],
          }),
        );
      } catch (createError) {
        if ((createError as { name?: string }).name !== "ResourceExistsException")
          throw createError;
        await this.client.send(new PutSecretValueCommand({ SecretId: name, SecretString: secret }));
      }
    }
  }
}

export class InMemoryRazorpayCredentialStore implements RazorpayCredentialStore {
  private readonly records = new Map<string, RazorpayCredentials>();
  async get(tenantId: string) {
    const value = this.records.get(tenantId);
    return value ? { ...value } : null;
  }
  async save(tenantId: string, credentials: RazorpayCredentials) {
    this.records.set(tenantId, { ...credentials });
  }
}

let singleton: RazorpayCredentialStore | undefined;
export function razorpayCredentialStore() {
  const env = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } })
    .process?.env;
  singleton ??= new SecretsManagerRazorpayCredentialStore(
    env?.RAZORPAY_SECRET_NAME?.trim() || "razorpay-dev",
  );
  return singleton;
}
