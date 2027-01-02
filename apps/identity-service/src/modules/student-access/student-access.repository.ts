import { ConflictError } from "@school-erp/errors";
import {
  createMongoCollectionAdapter,
  getCollection,
  type CollectionAdapter,
  type MongoEnvLike,
} from "@school-erp/mongodb";
import type {
  InstitutionAccessSettingsRecord,
  PortalAccountRecord,
  PortalAccountType,
} from "./student-access.model";

interface SettingsDocument extends InstitutionAccessSettingsRecord {
  _id: string;
}
interface AccountDocument extends PortalAccountRecord {
  _id: string;
}

export interface StudentAccessRepository {
  getSettings(tenantId: string): Promise<InstitutionAccessSettingsRecord | null>;
  saveSettings(tenantId: string, institutionCode: string): Promise<InstitutionAccessSettingsRecord>;
  getAccount(tenantId: string, id: string): Promise<PortalAccountRecord | null>;
  getAccountByStudent(
    tenantId: string,
    studentId: string,
    type: PortalAccountType,
  ): Promise<PortalAccountRecord | null>;
  getAccountByEmail(
    tenantId: string,
    email: string,
    type: PortalAccountType,
  ): Promise<PortalAccountRecord | null>;
  getAccountByLoginId(tenantId: string, loginId: string): Promise<PortalAccountRecord | null>;
  getAccountBySubject(tenantId: string, subject: string): Promise<PortalAccountRecord | null>;
  createAccount(record: PortalAccountRecord): Promise<PortalAccountRecord>;
  updateAccount(record: PortalAccountRecord): Promise<PortalAccountRecord>;
}

const cloneSettings = (value: InstitutionAccessSettingsRecord) => ({
  ...value,
  createdAt: new Date(value.createdAt),
  updatedAt: new Date(value.updatedAt),
});
const cloneAccount = (value: PortalAccountRecord) => ({
  ...value,
  studentIds: [...value.studentIds],
  createdAt: new Date(value.createdAt),
  updatedAt: new Date(value.updatedAt),
  ...(value.passwordResetAt ? { passwordResetAt: new Date(value.passwordResetAt) } : {}),
});

export class InMemoryStudentAccessRepository implements StudentAccessRepository {
  private settings = new Map<string, InstitutionAccessSettingsRecord>();
  private accounts = new Map<string, PortalAccountRecord>();
  async getSettings(tenantId: string) {
    const value = this.settings.get(tenantId);
    return value ? cloneSettings(value) : null;
  }
  async saveSettings(tenantId: string, institutionCode: string) {
    const duplicate = [...this.settings.values()].find(
      (item) => item.institutionCode === institutionCode && item.tenantId !== tenantId,
    );
    if (duplicate) throw new ConflictError("institution code is already in use");
    const previous = this.settings.get(tenantId),
      timestamp = new Date();
    const value = {
      id: `institution_access_${tenantId}`,
      tenantId,
      institutionCode,
      createdAt: previous?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };
    this.settings.set(tenantId, value);
    return cloneSettings(value);
  }
  async getAccount(tenantId: string, id: string) {
    const value = this.accounts.get(id);
    return value?.tenantId === tenantId ? cloneAccount(value) : null;
  }
  async getAccountByStudent(tenantId: string, studentId: string, type: PortalAccountType) {
    const value = [...this.accounts.values()].find(
      (item) =>
        item.tenantId === tenantId &&
        item.accountType === type &&
        item.studentIds.includes(studentId),
    );
    return value ? cloneAccount(value) : null;
  }
  async getAccountByEmail(tenantId: string, email: string, type: PortalAccountType) {
    const normalized = email.trim().toLowerCase();
    const value = [...this.accounts.values()].find(
      (item) =>
        item.tenantId === tenantId && item.accountType === type && item.email === normalized,
    );
    return value ? cloneAccount(value) : null;
  }
  async getAccountByLoginId(tenantId: string, loginId: string) {
    const normalized = loginId.trim().toUpperCase();
    const value = [...this.accounts.values()].find(
      (item) => item.tenantId === tenantId && item.loginId === normalized,
    );
    return value ? cloneAccount(value) : null;
  }
  async getAccountBySubject(tenantId: string, subject: string) {
    const value = [...this.accounts.values()].find(
      (item) => item.tenantId === tenantId && item.cognitoSubject === subject,
    );
    return value ? cloneAccount(value) : null;
  }
  async createAccount(record: PortalAccountRecord) {
    if (await this.getAccountByLoginId(record.tenantId, record.loginId))
      throw new ConflictError("login ID is already in use");
    this.accounts.set(record.id, cloneAccount(record));
    return cloneAccount(record);
  }
  async updateAccount(record: PortalAccountRecord) {
    this.accounts.set(record.id, cloneAccount(record));
    return cloneAccount(record);
  }
}

class MongoStudentAccessRepository implements StudentAccessRepository {
  constructor(
    private settings: CollectionAdapter<SettingsDocument>,
    private accounts: CollectionAdapter<AccountDocument>,
  ) {}
  async getSettings(tenantId: string) {
    const row = await this.settings.findOne({ tenantId });
    if (!row) return null;
    const { _id: _, ...value } = row;
    return cloneSettings(value);
  }
  async saveSettings(tenantId: string, institutionCode: string) {
    const previous = await this.getSettings(tenantId),
      timestamp = new Date();
    const value = {
      id: `institution_access_${tenantId}`,
      tenantId,
      institutionCode,
      createdAt: previous?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };
    try {
      if (previous)
        await this.settings.replaceOne({ _id: previous.id, tenantId }, { _id: value.id, ...value });
      else await this.settings.insertOne({ _id: value.id, ...value });
    } catch (error) {
      if ((error as { code?: number }).code === 11000)
        throw new ConflictError("institution code is already in use");
      throw error;
    }
    return cloneSettings(value);
  }
  async getAccount(tenantId: string, id: string) {
    const row = await this.accounts.findOne({ _id: id, tenantId });
    if (!row) return null;
    const { _id: _, ...value } = row;
    return cloneAccount(value);
  }
  async getAccountByStudent(tenantId: string, studentId: string, accountType: PortalAccountType) {
    const row = await this.accounts.findOne({
      tenantId,
      accountType,
      studentIds: studentId,
    } as never);
    if (!row) return null;
    const { _id: _, ...value } = row;
    return cloneAccount(value);
  }
  async getAccountByEmail(tenantId: string, email: string, accountType: PortalAccountType) {
    const row = await this.accounts.findOne({
      tenantId,
      accountType,
      email: email.trim().toLowerCase(),
    });
    if (!row) return null;
    const { _id: _, ...value } = row;
    return cloneAccount(value);
  }
  async getAccountByLoginId(tenantId: string, loginId: string) {
    const row = await this.accounts.findOne({ tenantId, loginId: loginId.trim().toUpperCase() });
    if (!row) return null;
    const { _id: _, ...value } = row;
    return cloneAccount(value);
  }
  async getAccountBySubject(tenantId: string, subject: string) {
    const row = await this.accounts.findOne({ tenantId, cognitoSubject: subject });
    if (!row) return null;
    const { _id: _, ...value } = row;
    return cloneAccount(value);
  }
  async createAccount(record: PortalAccountRecord) {
    try {
      await this.accounts.insertOne({ _id: record.id, ...record });
    } catch (error) {
      if ((error as { code?: number }).code === 11000)
        throw new ConflictError("login ID is already in use");
      throw error;
    }
    return cloneAccount(record);
  }
  async updateAccount(record: PortalAccountRecord) {
    await this.accounts.replaceOne(
      { _id: record.id, tenantId: record.tenantId },
      { _id: record.id, ...record },
    );
    return cloneAccount(record);
  }
}

function env(): MongoEnvLike {
  return (globalThis as unknown as { process?: { env?: MongoEnvLike } }).process?.env ?? {};
}
let singleton: Promise<StudentAccessRepository> | undefined;
export async function createStudentAccessRepository(
  runtime = env(),
): Promise<StudentAccessRepository> {
  if (
    !runtime.MONGODB_URI &&
    !runtime.MONGODB_URI_DEV &&
    !runtime.MONGODB_URI_PROD &&
    !runtime.MONGODB_URI_TEST
  )
    return new InMemoryStudentAccessRepository();
  const settings = await getCollection<SettingsDocument>("identity_institution_access", runtime);
  const accounts = await getCollection<AccountDocument>("identity_portal_accounts", runtime);
  await Promise.all([
    settings.createIndexes([
      { key: { tenantId: 1 }, unique: true },
      { key: { institutionCode: 1 }, unique: true },
    ]),
    accounts.createIndexes([
      { key: { loginId: 1 }, unique: true },
      { key: { tenantId: 1, cognitoSubject: 1 }, unique: true },
      { key: { tenantId: 1, accountType: 1, studentIds: 1 } },
      { key: { tenantId: 1, accountType: 1, email: 1 }, sparse: true },
    ]),
  ]);
  return new MongoStudentAccessRepository(
    createMongoCollectionAdapter(settings),
    createMongoCollectionAdapter(accounts),
  );
}
export function studentAccessRepository() {
  return (singleton ??= createStudentAccessRepository().catch((error: unknown) => {
    singleton = undefined;
    throw error;
  }));
}
