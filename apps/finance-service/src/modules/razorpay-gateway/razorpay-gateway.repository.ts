import { ConflictError } from "@school-erp/errors";
import { getCollection, type MongoEnvLike } from "@school-erp/mongodb";
import type {
  RazorpayAuditRecord,
  RazorpayGatewayConfigRecord,
  RazorpayGatewayOrderRecord,
  RazorpayPaymentAttemptRecord,
} from "./razorpay-gateway.model";

interface ConfigDocument extends RazorpayGatewayConfigRecord {
  _id: string;
}
interface OrderDocument extends RazorpayGatewayOrderRecord {
  _id: string;
}
interface AuditDocument extends RazorpayAuditRecord {
  _id: string;
}
interface WebhookDocument {
  _id: string;
  tenantId: string;
  eventId: string;
  eventType: string;
  receivedAt: Date;
}
interface AttemptDocument extends RazorpayPaymentAttemptRecord {
  _id: string;
}

export interface RazorpayGatewayRepository {
  getConfig(tenantId: string): Promise<RazorpayGatewayConfigRecord | null>;
  getConfigByWebhookKey(webhookKey: string): Promise<RazorpayGatewayConfigRecord | null>;
  listEnabledConfigs(): Promise<RazorpayGatewayConfigRecord[]>;
  saveConfig(record: RazorpayGatewayConfigRecord): Promise<RazorpayGatewayConfigRecord>;
  createOrder(record: RazorpayGatewayOrderRecord): Promise<RazorpayGatewayOrderRecord>;
  getOrderByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<RazorpayGatewayOrderRecord | null>;
  getOrderByGatewayId(
    tenantId: string,
    gatewayOrderId: string,
  ): Promise<RazorpayGatewayOrderRecord | null>;
  markOrderPaid(
    tenantId: string,
    gatewayOrderId: string,
    gatewayPaymentId: string,
    financePaymentId: string,
  ): Promise<RazorpayGatewayOrderRecord>;
  markOrderFailed(tenantId: string, gatewayOrderId: string): Promise<RazorpayGatewayOrderRecord>;
  markOrderReviewRequired(
    tenantId: string,
    gatewayOrderId: string,
    gatewayPaymentId: string,
  ): Promise<RazorpayGatewayOrderRecord>;
  listStaleOrders(
    tenantId: string,
    staleBefore: Date,
    limit: number,
  ): Promise<RazorpayGatewayOrderRecord[]>;
  appendAudit(record: RazorpayAuditRecord): Promise<void>;
  claimWebhookEvent(tenantId: string, eventId: string, eventType: string): Promise<boolean>;
  recordAttempt(record: RazorpayPaymentAttemptRecord): Promise<RazorpayPaymentAttemptRecord>;
  listAttempts(tenantId: string, limit: number): Promise<RazorpayPaymentAttemptRecord[]>;
  listAttemptPage(
    tenantId: string,
    limit: number,
    offset: number,
  ): Promise<{ items: RazorpayPaymentAttemptRecord[]; total: number }>;
  updateStudentName(tenantId: string, studentId: string, studentName: string): Promise<number>;
}

function canonicalAttemptKey(record: RazorpayPaymentAttemptRecord) {
  if (
    record.gatewayPaymentId &&
    ["CAPTURED", "CAPTURED_REVIEW_REQUIRED", "FAILED"].includes(record.status)
  )
    return `payment:${record.gatewayPaymentId}:${record.status.toLowerCase()}`;
  if (record.status === "ORDER_CREATED" || record.status === "CANCELLED")
    return `order:${record.gatewayOrderId}:${record.status.toLowerCase()}`;
  return record.dedupeKey;
}

function cloneConfig(value: RazorpayGatewayConfigRecord) {
  return { ...value, createdAt: new Date(value.createdAt), updatedAt: new Date(value.updatedAt) };
}
function cloneOrder(value: RazorpayGatewayOrderRecord) {
  return {
    ...value,
    allocations: value.allocations.map((allocation) => ({
      ...allocation,
      ...(allocation.chargeAllocations
        ? { chargeAllocations: allocation.chargeAllocations.map((item) => ({ ...item })) }
        : {}),
    })),
    createdAt: new Date(value.createdAt),
    updatedAt: new Date(value.updatedAt),
  };
}

export class InMemoryRazorpayGatewayRepository implements RazorpayGatewayRepository {
  private readonly configs = new Map<string, RazorpayGatewayConfigRecord>();
  private readonly orders = new Map<string, RazorpayGatewayOrderRecord>();
  private readonly webhookEvents = new Set<string>();
  private readonly attempts = new Map<string, RazorpayPaymentAttemptRecord>();
  readonly audits: RazorpayAuditRecord[] = [];

  async getConfig(tenantId: string) {
    const value = this.configs.get(tenantId);
    return value ? cloneConfig(value) : null;
  }
  async getConfigByWebhookKey(webhookKey: string) {
    const value = [...this.configs.values()].find((item) => item.webhookKey === webhookKey);
    return value ? cloneConfig(value) : null;
  }
  async listEnabledConfigs() {
    return [...this.configs.values()].filter((item) => item.enabled).map(cloneConfig);
  }
  async saveConfig(record: RazorpayGatewayConfigRecord) {
    this.configs.set(record.tenantId, cloneConfig(record));
    return cloneConfig(record);
  }
  async createOrder(record: RazorpayGatewayOrderRecord) {
    const existing = await this.getOrderByIdempotencyKey(record.tenantId, record.idempotencyKey);
    if (existing) return existing;
    this.orders.set(record.id, cloneOrder(record));
    return cloneOrder(record);
  }
  async getOrderByIdempotencyKey(tenantId: string, idempotencyKey: string) {
    const value = [...this.orders.values()].find(
      (item) => item.tenantId === tenantId && item.idempotencyKey === idempotencyKey,
    );
    return value ? cloneOrder(value) : null;
  }
  async getOrderByGatewayId(tenantId: string, gatewayOrderId: string) {
    const value = [...this.orders.values()].find(
      (item) => item.tenantId === tenantId && item.gatewayOrderId === gatewayOrderId,
    );
    return value ? cloneOrder(value) : null;
  }
  async markOrderPaid(
    tenantId: string,
    gatewayOrderId: string,
    gatewayPaymentId: string,
    financePaymentId: string,
  ) {
    const record = await this.getOrderByGatewayId(tenantId, gatewayOrderId);
    if (!record) throw new ConflictError("Razorpay order was not found");
    const updated: RazorpayGatewayOrderRecord = {
      ...record,
      status: "PAID",
      gatewayPaymentId,
      financePaymentId,
      updatedAt: new Date(),
    };
    this.orders.set(record.id, updated);
    return cloneOrder(updated);
  }
  async markOrderFailed(tenantId: string, gatewayOrderId: string) {
    const record = await this.getOrderByGatewayId(tenantId, gatewayOrderId);
    if (!record) throw new ConflictError("Razorpay order was not found");
    const updated = { ...record, status: "FAILED" as const, updatedAt: new Date() };
    this.orders.set(record.id, updated);
    return cloneOrder(updated);
  }
  async markOrderReviewRequired(
    tenantId: string,
    gatewayOrderId: string,
    gatewayPaymentId: string,
  ) {
    const record = await this.getOrderByGatewayId(tenantId, gatewayOrderId);
    if (!record) throw new ConflictError("Razorpay order was not found");
    if (record.status === "PAID") return record;
    const updated: RazorpayGatewayOrderRecord = {
      ...record,
      status: "REVIEW_REQUIRED",
      gatewayPaymentId,
      updatedAt: new Date(),
    };
    this.orders.set(record.id, updated);
    return cloneOrder(updated);
  }
  async listStaleOrders(tenantId: string, staleBefore: Date, limit: number) {
    return [...this.orders.values()]
      .filter(
        (item) =>
          item.tenantId === tenantId &&
          (item.status === "CREATED" || item.status === "FAILED") &&
          item.updatedAt.getTime() <= staleBefore.getTime(),
      )
      .sort((left, right) => left.updatedAt.getTime() - right.updatedAt.getTime())
      .slice(0, limit)
      .map(cloneOrder);
  }
  async appendAudit(record: RazorpayAuditRecord) {
    this.audits.push({ ...record, metadata: { ...record.metadata } });
  }
  async claimWebhookEvent(tenantId: string, eventId: string) {
    const key = `${tenantId}:${eventId}`;
    if (this.webhookEvents.has(key)) return false;
    this.webhookEvents.add(key);
    return true;
  }
  async recordAttempt(record: RazorpayPaymentAttemptRecord) {
    const key = `${record.tenantId}:${record.dedupeKey}`;
    const existing = this.attempts.get(key);
    if (existing) return { ...existing, occurredAt: new Date(existing.occurredAt) };
    this.attempts.set(key, { ...record, occurredAt: new Date(record.occurredAt) });
    return { ...record, occurredAt: new Date(record.occurredAt) };
  }
  async listAttempts(tenantId: string, limit: number) {
    return (await this.listAttemptPage(tenantId, limit, 0)).items;
  }
  async listAttemptPage(tenantId: string, limit: number, offset: number) {
    const seen = new Set<string>();
    const unique = [...this.attempts.values()]
      .filter((item) => item.tenantId === tenantId)
      .sort((left, right) => right.occurredAt.getTime() - left.occurredAt.getTime())
      .filter((item) => {
        const key = canonicalAttemptKey(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    return {
      total: unique.length,
      items: unique
        .slice(offset, offset + limit)
        .map((item) => ({ ...item, occurredAt: new Date(item.occurredAt) })),
    };
  }
  async updateStudentName(tenantId: string, studentId: string, studentName: string) {
    let updated = 0;
    for (const [id, record] of this.orders) {
      if (
        record.tenantId !== tenantId ||
        record.studentId !== studentId ||
        record.studentName === studentName
      )
        continue;
      this.orders.set(id, { ...record, studentName });
      updated += 1;
    }
    for (const [id, record] of this.attempts) {
      if (
        record.tenantId !== tenantId ||
        record.studentId !== studentId ||
        record.studentName === studentName
      )
        continue;
      this.attempts.set(id, { ...record, studentName });
      updated += 1;
    }
    return updated;
  }
}

class MongoRazorpayGatewayRepository implements RazorpayGatewayRepository {
  constructor(private readonly env: MongoEnvLike) {}

  private collectionPromise?: ReturnType<MongoRazorpayGatewayRepository["initializeCollections"]>;

  private async initializeCollections() {
    const collections = await Promise.all([
      getCollection<ConfigDocument>("finance_razorpay_configs", this.env),
      getCollection<OrderDocument>("finance_razorpay_orders", this.env),
      getCollection<AuditDocument>("finance_razorpay_audit", this.env),
      getCollection<WebhookDocument>("finance_razorpay_webhooks", this.env),
      getCollection<AttemptDocument>("finance_razorpay_attempts", this.env),
    ]);
    const [configs, orders, audits, webhooks, attempts] = collections;
    await Promise.all([
      configs.createIndex({ tenantId: 1 }, { unique: true }),
      configs.createIndex({ webhookKey: 1 }, { unique: true }),
      orders.createIndex({ tenantId: 1, idempotencyKey: 1 }, { unique: true }),
      orders.createIndex({ tenantId: 1, gatewayOrderId: 1 }, { unique: true }),
      orders.createIndex({ tenantId: 1, createdAt: -1 }),
      orders.createIndex({ tenantId: 1, status: 1, createdAt: 1 }),
      orders.createIndex({ tenantId: 1, status: 1, updatedAt: 1 }),
      audits.createIndex({ tenantId: 1, occurredAt: -1 }),
      webhooks.createIndex({ tenantId: 1, eventId: 1 }, { unique: true }),
      attempts.createIndex({ tenantId: 1, dedupeKey: 1 }, { unique: true }),
      attempts.createIndex({ tenantId: 1, occurredAt: -1 }),
      attempts.createIndex({ tenantId: 1, gatewayOrderId: 1 }),
      attempts.createIndex({ tenantId: 1, gatewayPaymentId: 1 }, { sparse: true }),
    ]);
    return { configs, orders, audits, webhooks, attempts };
  }

  private collections() {
    this.collectionPromise ??= this.initializeCollections();
    return this.collectionPromise;
  }

  async getConfig(tenantId: string) {
    const { configs } = await this.collections();
    const value = await configs.findOne({ tenantId });
    return value ? cloneConfig(value) : null;
  }
  async getConfigByWebhookKey(webhookKey: string) {
    const { configs } = await this.collections();
    const value = await configs.findOne({ webhookKey });
    return value ? cloneConfig(value) : null;
  }
  async listEnabledConfigs() {
    const { configs } = await this.collections();
    return (await configs.find({ enabled: true }).toArray()).map(cloneConfig);
  }
  async saveConfig(record: RazorpayGatewayConfigRecord) {
    const { configs } = await this.collections();
    await configs.replaceOne(
      { tenantId: record.tenantId },
      { ...record, _id: `razorpay_config_${record.tenantId}` } as ConfigDocument,
      { upsert: true },
    );
    return cloneConfig(record);
  }
  async createOrder(record: RazorpayGatewayOrderRecord) {
    const { orders } = await this.collections();
    try {
      await orders.insertOne({ ...record, _id: record.id });
      return cloneOrder(record);
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const existing = await this.getOrderByIdempotencyKey(record.tenantId, record.idempotencyKey);
      if (!existing) throw error;
      return existing;
    }
  }
  async getOrderByIdempotencyKey(tenantId: string, idempotencyKey: string) {
    const { orders } = await this.collections();
    const value = await orders.findOne({ tenantId, idempotencyKey });
    return value ? cloneOrder(value) : null;
  }
  async getOrderByGatewayId(tenantId: string, gatewayOrderId: string) {
    const { orders } = await this.collections();
    const value = await orders.findOne({ tenantId, gatewayOrderId });
    return value ? cloneOrder(value) : null;
  }
  async markOrderPaid(
    tenantId: string,
    gatewayOrderId: string,
    gatewayPaymentId: string,
    financePaymentId: string,
  ) {
    const { orders } = await this.collections();
    const updatedAt = new Date();
    await orders.updateOne(
      { tenantId, gatewayOrderId },
      { $set: { status: "PAID", gatewayPaymentId, financePaymentId, updatedAt } },
    );
    const record = await this.getOrderByGatewayId(tenantId, gatewayOrderId);
    if (!record) throw new ConflictError("Razorpay order was not found");
    return record;
  }
  async markOrderFailed(tenantId: string, gatewayOrderId: string) {
    const { orders } = await this.collections();
    await orders.updateOne(
      { tenantId, gatewayOrderId, status: "CREATED" },
      { $set: { status: "FAILED", updatedAt: new Date() } },
    );
    const record = await this.getOrderByGatewayId(tenantId, gatewayOrderId);
    if (!record) throw new ConflictError("Razorpay order was not found");
    return record;
  }
  async markOrderReviewRequired(
    tenantId: string,
    gatewayOrderId: string,
    gatewayPaymentId: string,
  ) {
    const { orders } = await this.collections();
    await orders.updateOne(
      { tenantId, gatewayOrderId, status: { $in: ["CREATED", "FAILED", "REVIEW_REQUIRED"] } },
      { $set: { status: "REVIEW_REQUIRED", gatewayPaymentId, updatedAt: new Date() } },
    );
    const record = await this.getOrderByGatewayId(tenantId, gatewayOrderId);
    if (!record) throw new ConflictError("Razorpay order was not found");
    return record;
  }
  async listStaleOrders(tenantId: string, staleBefore: Date, limit: number) {
    const { orders } = await this.collections();
    return (
      await orders
        .find({
          tenantId,
          status: { $in: ["CREATED", "FAILED"] },
          updatedAt: { $lte: staleBefore },
        })
        .sort({ updatedAt: 1 })
        .limit(limit)
        .toArray()
    ).map(cloneOrder);
  }
  async appendAudit(record: RazorpayAuditRecord) {
    const { audits } = await this.collections();
    await audits.insertOne({ ...record, _id: record.id });
  }
  async claimWebhookEvent(tenantId: string, eventId: string, eventType: string) {
    const { webhooks } = await this.collections();
    try {
      await webhooks.insertOne({
        _id: `razorpay_webhook_${crypto.randomUUID()}`,
        tenantId,
        eventId,
        eventType,
        receivedAt: new Date(),
      });
      return true;
    } catch (error) {
      if ((error as { code?: number }).code === 11000) return false;
      throw error;
    }
  }
  async recordAttempt(record: RazorpayPaymentAttemptRecord) {
    const { attempts } = await this.collections();
    try {
      await attempts.insertOne({ ...record, _id: record.id });
      return { ...record, occurredAt: new Date(record.occurredAt) };
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const existing = await attempts.findOne({
        tenantId: record.tenantId,
        dedupeKey: record.dedupeKey,
      });
      if (!existing) throw error;
      return { ...existing, occurredAt: new Date(existing.occurredAt) };
    }
  }
  async listAttempts(tenantId: string, limit: number) {
    return (await this.listAttemptPage(tenantId, limit, 0)).items;
  }
  async listAttemptPage(tenantId: string, limit: number, offset: number) {
    const { attempts } = await this.collections();
    const [page] = await attempts
      .aggregate<{
        items: AttemptDocument[];
        metadata: Array<{ total: number }>;
      }>([
        { $match: { tenantId } },
        {
          $set: {
            _canonicalKey: {
              $switch: {
                branches: [
                  {
                    case: {
                      $and: [
                        { $ne: [{ $ifNull: ["$gatewayPaymentId", null] }, null] },
                        { $in: ["$status", ["CAPTURED", "FAILED"]] },
                      ],
                    },
                    then: {
                      $concat: ["payment:", "$gatewayPaymentId", ":", { $toLower: "$status" }],
                    },
                  },
                  {
                    case: { $in: ["$status", ["ORDER_CREATED", "CANCELLED"]] },
                    then: {
                      $concat: ["order:", "$gatewayOrderId", ":", { $toLower: "$status" }],
                    },
                  },
                ],
                default: "$dedupeKey",
              },
            },
          },
        },
        { $sort: { occurredAt: -1 } },
        { $group: { _id: "$_canonicalKey", record: { $first: "$$ROOT" } } },
        { $sort: { "record.occurredAt": -1 } },
        {
          $facet: {
            items: [
              { $skip: offset },
              { $limit: limit },
              { $replaceWith: "$record" },
              { $unset: "_canonicalKey" },
            ],
            metadata: [{ $count: "total" }],
          },
        },
      ])
      .toArray();
    return {
      total: page?.metadata[0]?.total ?? 0,
      items: (page?.items ?? []).map((item) => ({
        ...item,
        occurredAt: new Date(item.occurredAt),
      })),
    };
  }
  async updateStudentName(tenantId: string, studentId: string, studentName: string) {
    const { orders, attempts } = await this.collections();
    const [orderResult, attemptResult] = await Promise.all([
      orders.updateMany(
        { tenantId, studentId, studentName: { $ne: studentName } },
        { $set: { studentName } },
      ),
      attempts.updateMany(
        { tenantId, studentId, studentName: { $ne: studentName } },
        { $set: { studentName } },
      ),
    ]);
    return orderResult.modifiedCount + attemptResult.modifiedCount;
  }
}

function runtimeEnv(): MongoEnvLike {
  return (globalThis as unknown as { process?: { env?: MongoEnvLike } }).process?.env ?? {};
}
function hasMongo(env: MongoEnvLike) {
  return Boolean(
    env.MONGODB_URI || env.MONGODB_URI_DEV || env.MONGODB_URI_PROD || env.MONGODB_URI_TEST,
  );
}
let singleton: Promise<RazorpayGatewayRepository> | undefined;
export function razorpayGatewayRepository(env: MongoEnvLike = runtimeEnv()) {
  singleton ??= Promise.resolve(
    hasMongo(env)
      ? new MongoRazorpayGatewayRepository(env)
      : new InMemoryRazorpayGatewayRepository(),
  );
  return singleton;
}
