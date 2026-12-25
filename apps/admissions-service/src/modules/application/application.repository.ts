import { BadRequestError } from "@school-erp/errors";
import type { StudentEnrollmentChangedEventData } from "@school-erp/events";
import {
  createMongoCollectionAdapter,
  getCollection,
  type CollectionAdapter,
  type MongoEnvLike,
  type TenantFilter,
} from "@school-erp/mongodb";
import { normalizeTenantId } from "@school-erp/tenancy";
import type {
  ApplicationCreateInput,
  ApplicationListFilter,
  ApplicationPage,
  ApplicationRecord,
} from "./application.model";

export interface ApplicationRepository {
  syncConfirmedPlacement(
    tenantId: string,
    placement: StudentEnrollmentChangedEventData,
  ): Promise<boolean>;
  list(tenantId: string, filter?: ApplicationListFilter): Promise<ApplicationRecord[]>;
  listPage(tenantId: string, filter: ApplicationListFilter): Promise<ApplicationPage>;
  getById(tenantId: string, id: string): Promise<ApplicationRecord | null>;
  getByEnquiryId(tenantId: string, enquiryId: string): Promise<ApplicationRecord | null>;
  findPotentialDuplicates(tenantId: string, applicationId: string): Promise<ApplicationRecord[]>;
  nextApplicationSequence(tenantId: string, academicYearId: string): Promise<number>;
  nextAdmissionSequence(tenantId: string, academicYearId: string): Promise<number>;
  create(
    tenantId: string,
    input: ApplicationCreateInput &
      Pick<
        ApplicationRecord,
        | "id"
        | "status"
        | "createdBy"
        | "createdAt"
        | "updatedAt"
        | "stageHistory"
        | "reviews"
        | "pendingEvents"
      >,
  ): Promise<ApplicationRecord>;
  replace(tenantId: string, record: ApplicationRecord): Promise<ApplicationRecord | null>;
}

function normalized(value?: string) {
  return value?.trim().toLowerCase() ?? "";
}
function phone(value?: string) {
  const digits = value?.replace(/\D/g, "") ?? "";
  return digits.length > 10 ? digits.slice(-10) : digits;
}
function escaped(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
export function buildApplicationDuplicateClauses(
  source: Pick<ApplicationRecord, "studentName" | "phone" | "email" | "dateOfBirth">,
): Array<Record<string, unknown>> {
  const clauses: Array<Record<string, unknown>> = [];
  const sourcePhone = phone(source.phone);
  const sourceEmail = normalized(source.email);
  if (sourcePhone) {
    clauses.push({
      phone: {
        $regex: `${sourcePhone.split("").map(escaped).join("\\D*")}$`,
      },
    });
  }
  if (sourceEmail) {
    clauses.push({
      email: {
        $regex: `^${escaped(sourceEmail)}$`,
        $options: "i",
      },
    });
  }
  if (source.dateOfBirth) {
    clauses.push({
      studentName: source.studentName,
      dateOfBirth: source.dateOfBirth,
    });
  }
  return clauses;
}

function duplicateOf(candidate: ApplicationRecord, source: ApplicationRecord) {
  if (candidate.id === source.id || candidate.status === "CANCELLED") return false;
  if (phone(source.phone) && phone(candidate.phone) === phone(source.phone)) return true;
  if (normalized(source.email) && normalized(candidate.email) === normalized(source.email))
    return true;
  return Boolean(
    source.dateOfBirth &&
      candidate.dateOfBirth &&
      normalized(candidate.studentName) === normalized(source.studentName) &&
      candidate.dateOfBirth.toISOString().slice(0, 10) ===
        source.dateOfBirth.toISOString().slice(0, 10),
  );
}

function tenant(tenantId: string): string {
  const value = normalizeTenantId(tenantId);
  if (!value) throw new BadRequestError("tenantId is required");
  return value;
}
function clone(record: ApplicationRecord): ApplicationRecord {
  return {
    ...record,
    dateOfBirth: record.dateOfBirth ? new Date(record.dateOfBirth) : undefined,
    customFields: record.customFields ? { ...record.customFields } : undefined,
    documents: record.documents.map((item) => ({ ...item })),
    reviews: record.reviews.map((item) => ({
      ...item,
      reviewedAt: new Date(item.reviewedAt),
    })),
    stageHistory: record.stageHistory.map((item) => ({
      ...item,
      at: new Date(item.at),
    })),
    pendingEvents: (record.pendingEvents ?? []).map((event) => structuredClone(event)),
    ...(record.placementChangedAt
      ? { placementChangedAt: new Date(record.placementChangedAt) }
      : {}),
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
    submittedAt: record.submittedAt ? new Date(record.submittedAt) : undefined,
    approvedAt: record.approvedAt ? new Date(record.approvedAt) : undefined,
    rejectedAt: record.rejectedAt ? new Date(record.rejectedAt) : undefined,
    confirmedAt: record.confirmedAt ? new Date(record.confirmedAt) : undefined,
    cancelledAt: record.cancelledAt ? new Date(record.cancelledAt) : undefined,
  };
}
function match(record: ApplicationRecord, filter?: ApplicationListFilter): boolean {
  if (filter?.status && record.status !== filter.status) return false;
  if (filter?.campusId && record.campusId !== filter.campusId) return false;
  if (filter?.academicYearId && record.academicYearId !== filter.academicYearId) return false;
  if (filter?.academicTargetId && record.academicTargetId !== filter.academicTargetId) return false;
  if (filter?.sectionId && record.sectionId !== filter.sectionId) return false;
  if (filter?.createdFrom && record.createdAt < filter.createdFrom) return false;
  if (filter?.createdTo && record.createdAt > filter.createdTo) return false;
  if (filter?.confirmedFrom && (!record.confirmedAt || record.confirmedAt < filter.confirmedFrom))
    return false;
  if (filter?.confirmedTo && (!record.confirmedAt || record.confirmedAt > filter.confirmedTo))
    return false;
  if (
    filter?.scopeClauses &&
    !filter.scopeClauses.some((clause) => {
      if (clause.campusIds && !clause.campusIds.includes(record.campusId)) return false;
      if (clause.academicTargetIds && !clause.academicTargetIds.includes(record.academicTargetId))
        return false;
      if (clause.sectionIds && (!record.sectionId || !clause.sectionIds.includes(record.sectionId)))
        return false;
      return true;
    })
  )
    return false;
  if (filter?.search) {
    const needle = filter.search.toLowerCase();
    const haystack = [
      record.applicationNumber,
      record.studentName,
      record.parentName,
      record.phone,
      record.email,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  return true;
}

export class InMemoryApplicationRepository implements ApplicationRepository {
  private readonly records = new Map<string, Map<string, ApplicationRecord>>();
  private readonly sequences = new Map<string, number>();
  async syncConfirmedPlacement(tenantId: string, placement: StudentEnrollmentChangedEventData) {
    const record = this.bucket(tenantId).get(placement.admissionApplicationId);
    const at = Date.parse(placement.enrolledAt);
    if (
      !record ||
      record.status !== "CONFIRMED" ||
      record.campusId !== placement.campusId ||
      record.academicYearId !== placement.academicYearId ||
      (record.placementChangedAt?.getTime() ?? -Infinity) >= at
    )
      return false;
    record.placementChangedAt = new Date(at);
    record.academicTargetId = placement.classId;
    if (placement.sectionId) record.sectionId = placement.sectionId;
    else delete record.sectionId;
    record.updatedAt = new Date();
    return true;
  }
  private bucket(tenantId: string) {
    const key = tenant(tenantId);
    let value = this.records.get(key);
    if (!value) {
      value = new Map();
      this.records.set(key, value);
    }
    return value;
  }
  async list(tenantId: string, filter?: ApplicationListFilter) {
    return [...this.bucket(tenantId).values()]
      .filter((item) => match(item, filter))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(clone);
  }
  async listPage(tenantId: string, filter: ApplicationListFilter) {
    const matches = await this.list(tenantId, filter);
    const page = filter.page ?? 1,
      pageSize = filter.pageSize ?? 25;
    const total = matches.length;
    return {
      items: matches.slice((page - 1) * pageSize, page * pageSize),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }
  async getById(tenantId: string, id: string) {
    const value = this.bucket(tenantId).get(id);
    return value ? clone(value) : null;
  }
  async getByEnquiryId(tenantId: string, enquiryId: string) {
    const value = [...this.bucket(tenantId).values()].find(
      (item) => item.enquiryId === enquiryId && item.status !== "CANCELLED",
    );
    return value ? clone(value) : null;
  }
  async findPotentialDuplicates(tenantId: string, applicationId: string) {
    const source = await this.getById(tenantId, applicationId);
    if (!source) return [];
    return [...this.bucket(tenantId).values()]
      .filter((item) => duplicateOf(item, source))
      .map(clone);
  }
  async nextApplicationSequence(tenantId: string, academicYearId: string) {
    const key = `${tenant(tenantId)}:${academicYearId}`;
    const value = (this.sequences.get(key) ?? 0) + 1;
    this.sequences.set(key, value);
    return value;
  }
  async nextAdmissionSequence(tenantId: string, academicYearId: string) {
    const key = `admission:${tenant(tenantId)}:${academicYearId}`;
    const value = (this.sequences.get(key) ?? 0) + 1;
    this.sequences.set(key, value);
    return value;
  }
  async create(tenantId: string, input: Parameters<ApplicationRepository["create"]>[1]) {
    const record: ApplicationRecord = { ...input, tenantId: tenant(tenantId) };
    this.bucket(tenantId).set(record.id, clone(record));
    return clone(record);
  }
  async replace(tenantId: string, record: ApplicationRecord) {
    const bucket = this.bucket(tenantId);
    const stored = bucket.get(record.id);
    if (!stored || stored.placementChangedAt?.getTime() !== record.placementChangedAt?.getTime())
      return null;
    const safe = { ...record, tenantId: tenant(tenantId) };
    bucket.set(record.id, clone(safe));
    return clone(safe);
  }
}

interface ApplicationDocument extends ApplicationRecord {
  _id: string;
}
interface SequenceDocument {
  _id: string;
  tenantId: string;
  value: number;
}
function toDocument(record: ApplicationRecord): ApplicationDocument {
  return { ...clone(record), _id: record.id };
}
function fromDocument(document: ApplicationDocument | null): ApplicationRecord | null {
  if (!document) return null;
  const { _id, ...record } = document;
  return clone({ ...record, id: record.id || _id });
}

interface ApplicationIndexCollection {
  indexes(): Promise<Array<{ name?: string }>>;
  dropIndex(name: string): Promise<unknown>;
}

export async function removeLegacyApplicationNumberIndex(collection: ApplicationIndexCollection) {
  let indexes: Array<{ name?: string }>;
  try {
    indexes = await collection.indexes();
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    const codeName =
      error && typeof error === "object" && "codeName" in error ? error.codeName : undefined;
    if (code === 26 || codeName === "NamespaceNotFound") return;
    throw error;
  }
  if (indexes.some((index) => index.name === "tenantId_1_applicationNumber_1")) {
    await collection.dropIndex("tenantId_1_applicationNumber_1");
  }
}

class MongoApplicationRepository implements ApplicationRepository {
  constructor(
    private readonly collection: CollectionAdapter<ApplicationDocument>,
    private readonly sequences: CollectionAdapter<SequenceDocument>,
  ) {}
  async syncConfirmedPlacement(tenantId: string, placement: StudentEnrollmentChangedEventData) {
    const at = new Date(placement.enrolledAt);
    const result = await this.collection.findOneAndUpdate(
      {
        tenantId: tenant(tenantId),
        _id: placement.admissionApplicationId,
        status: "CONFIRMED",
        campusId: placement.campusId,
        academicYearId: placement.academicYearId,
        $or: [{ placementChangedAt: { $exists: false } }, { placementChangedAt: { $lt: at } }],
      },
      {
        $set: {
          academicTargetId: placement.classId,
          placementChangedAt: at,
          updatedAt: new Date(),
          ...(placement.sectionId ? { sectionId: placement.sectionId } : {}),
        },
        ...(!placement.sectionId ? { $unset: { sectionId: "" } } : {}),
      },
      { returnDocument: "after" },
    );
    return Boolean(result);
  }
  async list(tenantId: string, filter?: ApplicationListFilter) {
    const records = (await this.collection.findMany({ tenantId: tenant(tenantId) }))
      .map(fromDocument)
      .filter((item): item is ApplicationRecord => Boolean(item));
    return records
      .filter((item) => match(item, filter))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }
  async listPage(tenantId: string, filter: ApplicationListFilter) {
    const query: TenantFilter<ApplicationDocument> = {
      tenantId: tenant(tenantId),
    };
    if (filter.status) query.status = filter.status;
    if (filter.campusId) query.campusId = filter.campusId;
    if (filter.academicYearId) query.academicYearId = filter.academicYearId;
    if (filter.academicTargetId) query.academicTargetId = filter.academicTargetId;
    if (filter.sectionId) query.sectionId = filter.sectionId;
    if (filter.createdFrom || filter.createdTo) {
      query.createdAt = {
        ...(filter.createdFrom ? { $gte: filter.createdFrom } : {}),
        ...(filter.createdTo ? { $lte: filter.createdTo } : {}),
      };
    }
    if (filter.confirmedFrom || filter.confirmedTo) {
      query.confirmedAt = {
        ...(filter.confirmedFrom ? { $gte: filter.confirmedFrom } : {}),
        ...(filter.confirmedTo ? { $lte: filter.confirmedTo } : {}),
      };
    }
    const andConditions: NonNullable<TenantFilter<ApplicationDocument>["$and"]> = [];
    if (filter.scopeClauses) {
      if (!filter.scopeClauses.length) query._id = { $in: [] };
      else
        andConditions.push({
          $or: filter.scopeClauses.map((clause) => ({
            ...(clause.campusIds ? { campusId: { $in: clause.campusIds } } : {}),
            ...(clause.academicTargetIds
              ? { academicTargetId: { $in: clause.academicTargetIds } }
              : {}),
            ...(clause.sectionIds ? { sectionId: { $in: clause.sectionIds } } : {}),
          })),
        });
    }
    if (filter.search) {
      const expression = { $regex: escaped(filter.search), $options: "i" };
      andConditions.push({
        $or: [
          { applicationNumber: expression },
          { studentName: expression },
          { parentName: expression },
          { phone: expression },
          { email: expression },
        ],
      });
    }
    if (andConditions.length) query.$and = andConditions;
    const page = filter.page ?? 1,
      pageSize = filter.pageSize ?? 25;
    const [documents, total] = await Promise.all([
      this.collection.findMany(query, {
        sort: { createdAt: -1, _id: -1 },
        skip: (page - 1) * pageSize,
        limit: pageSize,
      }),
      this.collection.count(query),
    ]);
    return {
      items: documents.map(fromDocument).filter((item): item is ApplicationRecord => Boolean(item)),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }
  async getById(tenantId: string, id: string) {
    return fromDocument(await this.collection.findOne({ tenantId: tenant(tenantId), _id: id }));
  }
  async getByEnquiryId(tenantId: string, enquiryId: string) {
    const records = await this.list(tenantId);
    return (
      records.find((item) => item.enquiryId === enquiryId && item.status !== "CANCELLED") ?? null
    );
  }
  async findPotentialDuplicates(tenantId: string, applicationId: string) {
    const source = await this.getById(tenantId, applicationId);
    if (!source) return [];
    const duplicateClauses = buildApplicationDuplicateClauses(source);
    if (!duplicateClauses.length) return [];
    const candidates = await this.collection.findMany({
      tenantId: tenant(tenantId),
      _id: { $ne: applicationId },
      status: { $ne: "CANCELLED" },
      $or: duplicateClauses,
    });
    return candidates
      .map(fromDocument)
      .filter((item): item is ApplicationRecord => Boolean(item))
      .filter((item) => duplicateOf(item, source));
  }
  async nextApplicationSequence(tenantId: string, academicYearId: string) {
    const owner = tenant(tenantId);
    const result = await this.sequences.findOneAndUpdate(
      { tenantId: owner, _id: `application:${owner}:${academicYearId}` },
      { $inc: { value: 1 }, $setOnInsert: { tenantId: owner } },
      { upsert: true, returnDocument: "after" },
    );
    return result?.value ?? 1;
  }
  async nextAdmissionSequence(tenantId: string, academicYearId: string) {
    const owner = tenant(tenantId);
    const result = await this.sequences.findOneAndUpdate(
      { tenantId: owner, _id: `admission:${owner}:${academicYearId}` },
      { $inc: { value: 1 }, $setOnInsert: { tenantId: owner } },
      { upsert: true, returnDocument: "after" },
    );
    return result?.value ?? 1;
  }
  async create(tenantId: string, input: Parameters<ApplicationRepository["create"]>[1]) {
    const record: ApplicationRecord = { ...input, tenantId: tenant(tenantId) };
    await this.collection.insertOne(toDocument(record));
    return clone(record);
  }
  async replace(tenantId: string, record: ApplicationRecord) {
    const safe = { ...record, tenantId: tenant(tenantId) };
    return (await this.collection.replaceOne(
      {
        tenantId: safe.tenantId,
        _id: safe.id,
        placementChangedAt: safe.placementChangedAt ?? { $exists: false },
      },
      toDocument(safe),
    ))
      ? clone(safe)
      : null;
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
export async function createApplicationRepository(
  env: MongoEnvLike = runtimeEnv(),
): Promise<ApplicationRepository> {
  if (!hasMongo(env)) return new InMemoryApplicationRepository();
  const collection = await getCollection<ApplicationDocument>("admissions_applications", env),
    sequences = await getCollection<SequenceDocument>("admissions_sequences", env);
  await removeLegacyApplicationNumberIndex(collection);
  await collection.createIndex(
    { tenantId: 1, applicationNumber: 1 },
    {
      name: "uq_tenant_application_number",
      unique: true,
      partialFilterExpression: { applicationNumber: { $type: "string" } },
    },
  );
  await collection.createIndex({ tenantId: 1, status: 1, createdAt: -1 });
  await collection.createIndex({ tenantId: 1, enquiryId: 1 }, { sparse: true });
  await collection.createIndex({ tenantId: 1, campusId: 1, academicYearId: 1, createdAt: -1 });
  await collection.createIndex({ tenantId: 1, academicTargetId: 1, sectionId: 1, createdAt: -1 });
  await collection.createIndex({ tenantId: 1, status: 1, confirmedAt: -1 });
  return new MongoApplicationRepository(
    createMongoCollectionAdapter(collection),
    createMongoCollectionAdapter(sequences),
  );
}
let singleton: Promise<ApplicationRepository> | undefined;
function repository() {
  return (singleton ??= createApplicationRepository());
}
export const applicationRepository: ApplicationRepository = {
  syncConfirmedPlacement: async (...args) => (await repository()).syncConfirmedPlacement(...args),
  list: async (...args) => (await repository()).list(...args),
  listPage: async (...args) => (await repository()).listPage(...args),
  getById: async (...args) => (await repository()).getById(...args),
  getByEnquiryId: async (...args) => (await repository()).getByEnquiryId(...args),
  findPotentialDuplicates: async (...args) => (await repository()).findPotentialDuplicates(...args),
  nextApplicationSequence: async (...args) => (await repository()).nextApplicationSequence(...args),
  nextAdmissionSequence: async (...args) => (await repository()).nextAdmissionSequence(...args),
  create: async (...args) => (await repository()).create(...args),
  replace: async (...args) => (await repository()).replace(...args),
};
