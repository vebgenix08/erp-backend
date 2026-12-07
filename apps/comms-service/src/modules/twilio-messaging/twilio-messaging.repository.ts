import type { CollectionAdapter, MongoEnvLike } from "@school-erp/mongodb";
import { createMongoCollectionAdapter, getCollection } from "@school-erp/mongodb";
import type { TwilioMessagingIntegrationRecord } from "./twilio-messaging.model";

interface TwilioMessagingDocument extends TwilioMessagingIntegrationRecord {
  _id: string;
}

export interface TwilioMessagingRepository {
  get(tenantId: string, environment: string): Promise<TwilioMessagingIntegrationRecord | null>;
  save(record: TwilioMessagingIntegrationRecord): Promise<TwilioMessagingIntegrationRecord>;
}

function withoutId(document: TwilioMessagingDocument): TwilioMessagingIntegrationRecord {
  const { _id: _ignored, ...record } = document;
  return record;
}

export class InMemoryTwilioMessagingRepository implements TwilioMessagingRepository {
  private readonly records = new Map<string, TwilioMessagingIntegrationRecord>();

  private key(tenantId: string, environment: string) {
    return `${environment}:${tenantId}`;
  }

  async get(tenantId: string, environment: string) {
    return this.records.get(this.key(tenantId, environment)) ?? null;
  }

  async save(record: TwilioMessagingIntegrationRecord) {
    this.records.set(this.key(record.tenantId, record.environment), record);
    return record;
  }
}

export class MongoTwilioMessagingRepository implements TwilioMessagingRepository {
  constructor(private readonly collection: CollectionAdapter<TwilioMessagingDocument>) {}

  async get(tenantId: string, environment: string) {
    const document = await this.collection.findOne({ tenantId, environment } as never);
    return document ? withoutId(document) : null;
  }

  async save(record: TwilioMessagingIntegrationRecord) {
    const document: TwilioMessagingDocument = { ...record, _id: record.id };
    if (await this.get(record.tenantId, record.environment)) {
      await this.collection.replaceOne(
        { tenantId: record.tenantId, environment: record.environment } as never,
        document,
      );
    } else {
      await this.collection.insertOne(document);
    }
    return record;
  }
}

function runtimeEnv(): MongoEnvLike {
  return (globalThis as unknown as { process?: { env?: MongoEnvLike } }).process?.env ?? {};
}

let singleton: Promise<TwilioMessagingRepository> | undefined;
export async function createTwilioMessagingRepository(
  env: MongoEnvLike = runtimeEnv(),
): Promise<TwilioMessagingRepository> {
  const collection = await getCollection<TwilioMessagingDocument>("comms_twilio_integrations", env);
  await collection.createIndex({ tenantId: 1, environment: 1 }, { unique: true });
  await collection.createIndex({ updatedAt: -1 });
  return new MongoTwilioMessagingRepository(createMongoCollectionAdapter(collection));
}

export function twilioMessagingRepository(): Promise<TwilioMessagingRepository> {
  return (singleton ??= createTwilioMessagingRepository());
}
