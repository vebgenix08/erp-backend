import type {
  CollectionAdapter,
  MongoEnvLike,
  PlatformCollectionAdapter,
} from "@school-erp/mongodb";
import {
  createMongoCollectionAdapter,
  createPlatformMongoCollectionAdapter,
  getCollection,
} from "@school-erp/mongodb";
import type { PushSubscriptionRecord } from "./push-notifications.model";

interface PushSubscriptionDocument extends PushSubscriptionRecord {
  _id: string;
}

function withoutId(document: PushSubscriptionDocument): PushSubscriptionRecord {
  const { _id: _ignored, ...record } = document;
  return record;
}

export interface PushSubscriptionRepository {
  listForUser(tenantId: string, userId: string): Promise<PushSubscriptionRecord[]>;
  claim(record: PushSubscriptionRecord): Promise<PushSubscriptionRecord>;
  removeForUser(tenantId: string, userId: string, endpointHash: string): Promise<boolean>;
  removeById(tenantId: string, id: string): Promise<boolean>;
  markSuccessful(tenantId: string, id: string, at: Date): Promise<void>;
  markFailed(tenantId: string, id: string): Promise<void>;
}

export class InMemoryPushSubscriptionRepository implements PushSubscriptionRepository {
  private readonly records = new Map<string, PushSubscriptionRecord>();

  async listForUser(tenantId: string, userId: string) {
    return [...this.records.values()].filter(
      (record) => record.tenantId === tenantId && record.userId === userId,
    );
  }

  async claim(record: PushSubscriptionRecord) {
    const current = this.records.get(record.endpointHash);
    const claimed = {
      ...record,
      id: current?.id ?? record.id,
      createdAt: current?.createdAt ?? record.createdAt,
    };
    this.records.set(record.endpointHash, claimed);
    return claimed;
  }

  async removeForUser(tenantId: string, userId: string, endpointHash: string) {
    const current = this.records.get(endpointHash);
    if (!current || current.tenantId !== tenantId || current.userId !== userId) return false;
    return this.records.delete(endpointHash);
  }

  async removeById(tenantId: string, id: string) {
    const entry = [...this.records.entries()].find(
      ([, record]) => record.tenantId === tenantId && record.id === id,
    );
    return entry ? this.records.delete(entry[0]) : false;
  }

  async markSuccessful(tenantId: string, id: string, at: Date) {
    const current = [...this.records.values()].find(
      (record) => record.tenantId === tenantId && record.id === id,
    );
    if (current) {
      this.records.set(current.endpointHash, {
        ...current,
        lastSuccessfulAt: at,
        failureCount: 0,
        updatedAt: at,
      });
    }
  }

  async markFailed(tenantId: string, id: string) {
    const current = [...this.records.values()].find(
      (record) => record.tenantId === tenantId && record.id === id,
    );
    if (current) {
      this.records.set(current.endpointHash, {
        ...current,
        failureCount: current.failureCount + 1,
        updatedAt: new Date(),
      });
    }
  }
}

export class MongoPushSubscriptionRepository implements PushSubscriptionRepository {
  constructor(
    private readonly tenantCollection: CollectionAdapter<PushSubscriptionDocument>,
    private readonly platformCollection: PlatformCollectionAdapter<PushSubscriptionDocument>,
  ) {}

  async listForUser(tenantId: string, userId: string) {
    return (
      await this.tenantCollection.findMany({ tenantId, userId } as never, {
        sort: { updatedAt: -1 },
        limit: 20,
      })
    ).map(withoutId);
  }

  async claim(record: PushSubscriptionRecord) {
    const document = await this.platformCollection.findOneAndUpdate(
      { endpointHash: record.endpointHash },
      {
        $set: {
          tenantId: record.tenantId,
          userId: record.userId,
          endpoint: record.endpoint,
          keys: record.keys,
          expirationTime: record.expirationTime ?? null,
          updatedAt: record.updatedAt,
          failureCount: 0,
        },
        $setOnInsert: { _id: record.id, id: record.id, createdAt: record.createdAt },
      },
      { upsert: true, returnDocument: "after" },
    );
    if (!document) throw new Error("push subscription could not be saved");
    return withoutId(document);
  }

  async removeForUser(tenantId: string, userId: string, endpointHash: string) {
    return this.platformCollection.deleteOne({ tenantId, userId, endpointHash });
  }

  async removeById(tenantId: string, id: string) {
    return this.tenantCollection.deleteOne({ tenantId, _id: id } as never);
  }

  async markSuccessful(tenantId: string, id: string, at: Date) {
    await this.tenantCollection.findOneAndUpdate({ tenantId, _id: id } as never, {
      $set: { lastSuccessfulAt: at, failureCount: 0, updatedAt: at },
    });
  }

  async markFailed(tenantId: string, id: string) {
    await this.tenantCollection.findOneAndUpdate({ tenantId, _id: id } as never, {
      $inc: { failureCount: 1 },
      $set: { updatedAt: new Date() },
    });
  }
}

function runtimeEnv(): MongoEnvLike {
  return (globalThis as unknown as { process?: { env?: MongoEnvLike } }).process?.env ?? {};
}

let singleton: Promise<PushSubscriptionRepository> | undefined;
export async function createPushSubscriptionRepository(
  env: MongoEnvLike = runtimeEnv(),
): Promise<PushSubscriptionRepository> {
  const collection = await getCollection<PushSubscriptionDocument>("comms_push_subscriptions", env);
  await collection.createIndex({ endpointHash: 1 }, { unique: true });
  await collection.createIndex({ tenantId: 1, userId: 1, updatedAt: -1 });
  await collection.createIndex({ expirationTime: 1 }, { expireAfterSeconds: 0, sparse: true });
  return new MongoPushSubscriptionRepository(
    createMongoCollectionAdapter(collection),
    createPlatformMongoCollectionAdapter(collection),
  );
}

export function pushSubscriptionRepository(): Promise<PushSubscriptionRepository> {
  return (singleton ??= createPushSubscriptionRepository());
}
