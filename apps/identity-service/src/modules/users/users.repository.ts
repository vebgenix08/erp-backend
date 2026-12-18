import { BadRequestError, ConflictError } from "@school-erp/errors";
import type { CollectionAdapter, MongoEnvLike } from "@school-erp/mongodb";
import { createMongoCollectionAdapter, getCollection } from "@school-erp/mongodb";
import type {
  UserCreateInput,
  UserPage,
  UserPageFilter,
  UserRecord,
  UserUpdateInput,
} from "./users.model";

export interface UserRepository {
  list(tenantId: string): Promise<UserRecord[]>;
  listPage(tenantId: string, filter?: UserPageFilter): Promise<UserPage>;
  getById(tenantId: string, id: string): Promise<UserRecord | null>;
  getByEmail(tenantId: string, email: string): Promise<UserRecord | null>;
  getByLoginId(tenantId: string, loginId: string): Promise<UserRecord | null>;
  getByAuthUserId(tenantId: string, authUserId: string): Promise<UserRecord | null>;
  activateInvite(tenantId: string, id: string, authUserId: string): Promise<UserRecord | null>;
  create(tenantId: string, input: UserCreateInput): Promise<UserRecord>;
  update(tenantId: string, id: string, input: UserUpdateInput): Promise<UserRecord | null>;
  delete(tenantId: string, id: string): Promise<boolean>;
}

interface UserDocument extends UserRecord {
  _id: string;
}

function now() {
  return new Date();
}

function generateUserId(): string {
  return `user_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function cloneUser(user: UserRecord): UserRecord {
  return {
    ...user,
    createdAt: new Date(user.createdAt),
    updatedAt: new Date(user.updatedAt),
    deactivatedAt: user.deactivatedAt ? new Date(user.deactivatedAt) : undefined,
  };
}

function toUserDocument(record: UserRecord): UserDocument {
  return {
    ...cloneUser(record),
    _id: record.id,
  };
}

function fromUserDocument(document: UserDocument | null): UserRecord | null {
  if (!document) return null;
  const { _id, ...record } = document;
  return cloneUser({
    ...record,
    id: record.id || _id,
  });
}

function toUserRecord(tenantId: string, input: UserCreateInput, id = generateUserId()): UserRecord {
  const timestamp = now();
  return {
    id,
    tenantId,
    authUserId: input.authUserId,
    ...(input.email ? { email: normalizeEmail(input.email) } : {}),
    ...(input.loginId ? { loginId: input.loginId.trim().toUpperCase() } : {}),
    ...(input.principalType ? { principalType: input.principalType } : {}),
    ...(input.principalId ? { principalId: input.principalId } : {}),
    name: input.name.trim(),
    status: input.status ?? "ACTIVE",
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function mergeUser(existing: UserRecord, input: UserUpdateInput): UserRecord {
  const nextStatus = input.status ?? existing.status;
  return {
    ...existing,
    authUserId: input.authUserId ?? existing.authUserId,
    email: input.email ? normalizeEmail(input.email) : existing.email,
    loginId: input.loginId ? input.loginId.trim().toUpperCase() : existing.loginId,
    principalType: input.principalType ?? existing.principalType,
    principalId: input.principalId ?? existing.principalId,
    name: input.name ? input.name.trim() : existing.name,
    status: nextStatus,
    updatedAt: now(),
    deactivatedAt:
      nextStatus === "INACTIVE" || nextStatus === "SUSPENDED"
        ? (existing.deactivatedAt ?? now())
        : nextStatus === "ACTIVE"
          ? undefined
          : existing.deactivatedAt,
  };
}

function normalizeTenantId(tenantId: string): string {
  const normalized = tenantId.trim();
  if (!normalized) {
    throw new BadRequestError("tenantId is required");
  }
  return normalized;
}

class InMemoryUserRepository implements UserRepository {
  private readonly users = new Map<string, UserRecord>();

  async list(tenantId: string) {
    const normalizedTenantId = normalizeTenantId(tenantId);
    return [...this.users.values()]
      .filter((user) => user.tenantId === normalizedTenantId)
      .sort((left, right) => left.name.localeCompare(right.name))
      .map(cloneUser);
  }
  async listPage(tenantId: string, filter: UserPageFilter = {}) {
    const search = filter.search?.trim().toLowerCase(),
      rows = (await this.list(tenantId)).filter(
        (item) =>
          (!filter.status || item.status === filter.status) &&
          (!search ||
            `${item.name} ${item.email ?? ""} ${item.loginId ?? ""}`
              .toLowerCase()
              .includes(search)),
      );
    const page = Math.max(1, filter.page ?? 1),
      pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 25)),
      total = rows.length;
    return {
      items: rows.slice((page - 1) * pageSize, page * pageSize),
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async getById(tenantId: string, id: string) {
    const user = this.users.get(id) ?? null;
    return user && user.tenantId === normalizeTenantId(tenantId) ? cloneUser(user) : null;
  }

  async getByEmail(tenantId: string, email: string) {
    const normalizedTenantId = normalizeTenantId(tenantId);
    const normalizedEmail = normalizeEmail(email);
    const user =
      [...this.users.values()].find(
        (item) => item.tenantId === normalizedTenantId && item.email === normalizedEmail,
      ) ?? null;
    return user ? cloneUser(user) : null;
  }

  async getByLoginId(tenantId: string, loginId: string) {
    const normalizedTenantId = normalizeTenantId(tenantId);
    const normalized = loginId.trim().toUpperCase();
    const user =
      [...this.users.values()].find(
        (item) => item.tenantId === normalizedTenantId && item.loginId === normalized,
      ) ?? null;
    return user ? cloneUser(user) : null;
  }

  async getByAuthUserId(tenantId: string, authUserId: string) {
    const normalizedTenantId = normalizeTenantId(tenantId);
    const user =
      [...this.users.values()].find(
        (item) => item.tenantId === normalizedTenantId && item.authUserId === authUserId,
      ) ?? null;
    return user ? cloneUser(user) : null;
  }

  async activateInvite(tenantId: string, id: string, authUserId: string) {
    const user = this.users.get(id);
    if (user?.tenantId !== tenantId || user.authUserId !== authUserId || user.status !== "INVITED")
      return null;
    return this.update(tenantId, id, { status: "ACTIVE" });
  }

  async create(tenantId: string, input: UserCreateInput) {
    const normalizedTenantId = normalizeTenantId(tenantId);
    const duplicate = input.email ? await this.getByEmail(normalizedTenantId, input.email) : null;
    if (duplicate) {
      throw new ConflictError("user email must be unique within tenant");
    }
    if (input.loginId && (await this.getByLoginId(normalizedTenantId, input.loginId)))
      throw new ConflictError("login ID must be unique within tenant");
    const user = toUserRecord(normalizedTenantId, input);
    this.users.set(user.id, user);
    return cloneUser(user);
  }

  async update(tenantId: string, id: string, input: UserUpdateInput) {
    const existing = this.users.get(id);
    if (!existing || existing.tenantId !== normalizeTenantId(tenantId)) return null;
    if (input.email) {
      const duplicate = await this.getByEmail(existing.tenantId, input.email);
      if (duplicate && duplicate.id !== id) {
        throw new ConflictError("user email must be unique within tenant");
      }
    }
    const updated = mergeUser(existing, input);
    this.users.set(id, updated);
    return cloneUser(updated);
  }

  async delete(tenantId: string, id: string) {
    const existing = this.users.get(id);
    if (!existing || existing.tenantId !== normalizeTenantId(tenantId)) return false;
    return this.users.delete(id);
  }
}

class MongoUserRepository implements UserRepository {
  constructor(private readonly collection: CollectionAdapter<UserDocument>) {}

  async list(tenantId: string) {
    const normalizedTenantId = normalizeTenantId(tenantId);
    return (await this.collection.findMany({ tenantId: normalizedTenantId }))
      .map((record) => fromUserDocument(record))
      .filter((record): record is UserRecord => record !== null)
      .sort((left, right) => left.name.localeCompare(right.name));
  }
  async listPage(tenantId: string, filter: UserPageFilter = {}) {
    const query: Record<string, unknown> = { tenantId: normalizeTenantId(tenantId) };
    if (filter.status) query.status = filter.status;
    if (filter.search?.trim())
      query.$or = [
        { name: { $regex: filter.search.trim(), $options: "i" } },
        { email: { $regex: filter.search.trim(), $options: "i" } },
        { loginId: { $regex: filter.search.trim(), $options: "i" } },
      ];
    const page = Math.max(1, filter.page ?? 1),
      pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 25));
    const [documents, total] = await Promise.all([
      this.collection.findMany(query as never, {
        sort: { name: 1, _id: 1 },
        skip: (page - 1) * pageSize,
        limit: pageSize,
      }),
      this.collection.count(query as never),
    ]);
    return {
      items: documents
        .map((item) => fromUserDocument(item))
        .filter((item): item is UserRecord => Boolean(item)),
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async getById(tenantId: string, id: string) {
    return fromUserDocument(
      await this.collection.findOne({ tenantId: normalizeTenantId(tenantId), _id: id }),
    );
  }

  async getByEmail(tenantId: string, email: string) {
    return fromUserDocument(
      await this.collection.findOne({
        tenantId: normalizeTenantId(tenantId),
        email: normalizeEmail(email),
      }),
    );
  }

  async getByLoginId(tenantId: string, loginId: string) {
    return fromUserDocument(
      await this.collection.findOne({
        tenantId: normalizeTenantId(tenantId),
        loginId: loginId.trim().toUpperCase(),
      }),
    );
  }

  async getByAuthUserId(tenantId: string, authUserId: string) {
    return fromUserDocument(
      await this.collection.findOne({ tenantId: normalizeTenantId(tenantId), authUserId }),
    );
  }

  async activateInvite(tenantId: string, id: string, authUserId: string) {
    return fromUserDocument(
      await this.collection.findOneAndUpdate(
        { tenantId: normalizeTenantId(tenantId), _id: id, authUserId, status: "INVITED" },
        { $set: { status: "ACTIVE", updatedAt: now() } },
        { returnDocument: "after" },
      ),
    );
  }

  async create(tenantId: string, input: UserCreateInput) {
    const normalizedTenantId = normalizeTenantId(tenantId);
    const duplicate = input.email ? await this.getByEmail(normalizedTenantId, input.email) : null;
    if (duplicate) {
      throw new ConflictError("user email must be unique within tenant");
    }
    if (input.loginId && (await this.getByLoginId(normalizedTenantId, input.loginId)))
      throw new ConflictError("login ID must be unique within tenant");
    const user = toUserRecord(normalizedTenantId, input);
    await this.collection.insertOne(toUserDocument(user));
    return user;
  }

  async update(tenantId: string, id: string, input: UserUpdateInput) {
    const existing = await this.getById(tenantId, id);
    if (!existing) return null;
    if (input.email) {
      const duplicate = await this.getByEmail(existing.tenantId, input.email);
      if (duplicate && duplicate.id !== id) {
        throw new ConflictError("user email must be unique within tenant");
      }
    }
    const updated = mergeUser(existing, input);
    const replaced = await this.collection.replaceOne(
      { tenantId: updated.tenantId, _id: id },
      toUserDocument(updated),
    );
    return replaced ? updated : null;
  }

  async delete(tenantId: string, id: string) {
    const normalizedTenantId = normalizeTenantId(tenantId);
    return this.collection.deleteOne({ tenantId: normalizedTenantId, _id: id });
  }
}

function hasMongoEnv(env: MongoEnvLike): boolean {
  return Boolean(
    env.MONGODB_URI || env.MONGODB_URI_DEV || env.MONGODB_URI_PROD || env.MONGODB_URI_TEST,
  );
}

function getRuntimeEnv(): MongoEnvLike {
  const runtime = globalThis as unknown as { process?: { env?: MongoEnvLike } };
  return runtime.process?.env ?? {};
}

export async function createUserRepository(
  env: MongoEnvLike = getRuntimeEnv(),
): Promise<UserRepository> {
  if (!hasMongoEnv(env)) {
    return new InMemoryUserRepository();
  }

  const collection = await getCollection<UserDocument>("identity_users", env);
  for (const name of [
    "tenantId_1_email_1",
    "uq_identity_user_tenant_email_sparse",
    "tenantId_1_loginId_1",
    "tenantId_1_principalType_1_principalId_1",
    "tenantId_1_authUserId_1",
  ]) {
    await collection.dropIndex(name).catch(() => undefined);
  }
  await collection.createIndex(
    { tenantId: 1, email: 1 },
    {
      name: "uq_identity_user_tenant_email",
      unique: true,
      partialFilterExpression: { email: { $type: "string" } },
    },
  );
  await collection.createIndex(
    { tenantId: 1, loginId: 1 },
    {
      name: "uq_identity_user_tenant_login_id",
      unique: true,
      partialFilterExpression: { loginId: { $type: "string" } },
    },
  );
  await collection.createIndex(
    { tenantId: 1, principalType: 1, principalId: 1 },
    {
      name: "uq_identity_user_tenant_principal",
      unique: true,
      partialFilterExpression: {
        principalType: { $type: "string" },
        principalId: { $type: "string" },
      },
    },
  );
  await collection.createIndex(
    { tenantId: 1, authUserId: 1 },
    {
      name: "uq_identity_user_tenant_auth_user",
      unique: true,
      partialFilterExpression: { authUserId: { $type: "string" } },
    },
  );
  return new MongoUserRepository(createMongoCollectionAdapter(collection));
}

let defaultRepository: Promise<UserRepository> | undefined;

export function userRepository(): Promise<UserRepository> {
  return (defaultRepository ??= createUserRepository());
}

export {
  InMemoryUserRepository,
  MongoUserRepository,
  cloneUser,
  fromUserDocument,
  mergeUser,
  normalizeEmail,
  toUserDocument,
  toUserRecord,
};
