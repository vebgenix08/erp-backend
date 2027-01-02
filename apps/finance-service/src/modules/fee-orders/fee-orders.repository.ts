import { BadRequestError, ConflictError } from "@school-erp/errors";
import {
  createMongoCollectionAdapter,
  getCollection,
  type CollectionAdapter,
  type MongoEnvLike,
  type TenantFilter,
} from "@school-erp/mongodb";
import { issueConfiguredNumber } from "@school-erp/service-client";
import type { StudentEnrolledEventData } from "@school-erp/events";
import type { FeeOrderFilter, FeeOrderPage, FeeOrderRecord } from "./fee-orders.model";

interface FeeOrderDocument extends Record<string, unknown> {
  _id: string;
  tenantId: string;
  record: FeeOrderRecord;
}
export type FeeOrderCreateInput = Omit<
  FeeOrderRecord,
  "id" | "tenantId" | "orderNumber" | "sourceType" | "sourceId"
> &
  Partial<Pick<FeeOrderRecord, "sourceType" | "sourceId">>;

export type PlacementMapping =
  | Pick<FeeOrderRecord, "mappingId" | "structureId" | "structureCode" | "structureName">
  | "REVIEW";

function placementFields(
  order: FeeOrderRecord,
  placement: StudentEnrolledEventData,
  mapping?: PlacementMapping,
) {
  // General charges have a unique synthetic enrollment key of their own.
  return {
    ...(order.sourceType === "ANNUAL" ? { enrollmentId: placement.enrollmentId } : {}),
    enrolledAt: placement.enrolledAt,
    programId: placement.programId,
    classId: placement.classId,
    ...(placement.sectionId ? { sectionId: placement.sectionId } : {}),
    ...(mapping === "REVIEW" ? { placementReviewRequired: true } : mapping),
    updatedAt: new Date(),
  };
}

export interface FeeOrderRepository {
  create(tenantId: string, record: FeeOrderCreateInput): Promise<FeeOrderRecord>;
  getById(tenantId: string, id: string): Promise<FeeOrderRecord | null>;
  getByEnrollmentId(tenantId: string, enrollmentId: string): Promise<FeeOrderRecord | null>;
  getByStudentAcademicYear(
    tenantId: string,
    studentId: string,
    academicYearId: string,
  ): Promise<FeeOrderRecord | null>;
  getBySourceStudent(
    tenantId: string,
    sourceType: FeeOrderRecord["sourceType"],
    sourceId: string,
    studentId: string,
  ): Promise<FeeOrderRecord | null>;
  list(tenantId: string, filter?: FeeOrderFilter): Promise<FeeOrderRecord[]>;
  listPage(tenantId: string, filter?: FeeOrderFilter): Promise<FeeOrderPage>;
  assignPlacement(
    tenantId: string,
    order: FeeOrderRecord,
    placement: StudentEnrolledEventData,
    mapping?: PlacementMapping,
  ): Promise<FeeOrderRecord | null>;
  updateStudentIdentity(
    tenantId: string,
    studentId: string,
    studentName: string,
    registrationNumber?: string,
  ): Promise<number>;
  replace(
    tenantId: string,
    record: FeeOrderRecord,
    expected?: FeeOrderRecord,
  ): Promise<FeeOrderRecord | null>;
}

function tenant(value: string) {
  const normalized = value.trim();
  if (!normalized) throw new BadRequestError("tenantId is required");
  return normalized;
}
function clone(record: FeeOrderRecord): FeeOrderRecord {
  const copy: FeeOrderRecord = {
    ...record,
    sourceType: record.sourceType ?? "ANNUAL",
    sourceId: record.sourceId ?? record.enrollmentId,
    charges: record.charges.map((item) => ({ ...item })),
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
  };
  if (record.closedAt) copy.closedAt = new Date(record.closedAt);
  return copy;
}
function matches(record: FeeOrderRecord, filter: FeeOrderFilter) {
  if (filter.campusId && record.campusId !== filter.campusId) return false;
  if (filter.academicYearId && record.academicYearId !== filter.academicYearId) return false;
  if (filter.studentId && record.studentId !== filter.studentId) return false;
  if (filter.studentIds && !filter.studentIds.includes(record.studentId)) return false;
  if (filter.classId && record.classId !== filter.classId) return false;
  if (filter.classIds?.length && !filter.classIds.includes(record.classId)) return false;
  if (filter.sectionId && record.sectionId !== filter.sectionId) return false;
  if (
    filter.scopeClauses &&
    !filter.scopeClauses.some((clause) => {
      if (clause.campusIds && !clause.campusIds.includes(record.campusId)) return false;
      if (clause.programIds && !clause.programIds.includes(record.programId)) return false;
      if (clause.classIds && !clause.classIds.includes(record.classId)) return false;
      if (clause.sectionIds && (!record.sectionId || !clause.sectionIds.includes(record.sectionId)))
        return false;
      return true;
    })
  )
    return false;
  if (filter.creditedOnly && !(record.transferCreditMinor && record.transferCreditMinor > 0))
    return false;
  if (filter.status && record.status !== filter.status) return false;
  if (filter.statuses?.length && !filter.statuses.includes(record.status)) return false;
  if (filter.sourceType && (record.sourceType ?? "ANNUAL") !== filter.sourceType) return false;
  if (filter.sourceId && record.sourceId !== filter.sourceId) return false;
  if (
    filter.payableOnly &&
    (record.balanceMinor <= 0 || ["PAID", "CLOSED", "CANCELLED"].includes(record.status))
  )
    return false;
  if (
    filter.search &&
    !`${record.studentName} ${record.registrationNumber} ${record.orderNumber}`
      .toLowerCase()
      .includes(filter.search.toLowerCase())
  )
    return false;
  return true;
}

export class InMemoryFeeOrderRepository implements FeeOrderRepository {
  private readonly records = new Map<string, FeeOrderRecord>();
  private readonly sequences = new Map<string, number>();
  async create(tenantId: string, input: FeeOrderCreateInput) {
    const normalizedTenant = tenant(tenantId);
    const existing = await this.getBySourceStudent(
      normalizedTenant,
      input.sourceType ?? "ANNUAL",
      input.sourceId ?? input.enrollmentId,
      input.studentId,
    );
    if (existing) return existing;
    const key = `${normalizedTenant}:${input.academicYearId}`;
    const sequence = (this.sequences.get(key) ?? 0) + 1;
    this.sequences.set(key, sequence);
    const record: FeeOrderRecord = {
      ...input,
      sourceType: input.sourceType ?? "ANNUAL",
      sourceId: input.sourceId ?? input.enrollmentId,
      id: `fee_order_${crypto.randomUUID()}`,
      tenantId: normalizedTenant,
      orderNumber: `FEE-${input.academicYearId
        .replace(/[^A-Za-z0-9]/g, "")
        .slice(-8)
        .toUpperCase()}-${String(sequence).padStart(6, "0")}`,
    };
    this.records.set(record.id, clone(record));
    return clone(record);
  }
  async getById(tenantId: string, id: string) {
    const record = this.records.get(id);
    return record?.tenantId === tenant(tenantId) ? clone(record) : null;
  }
  async getByEnrollmentId(tenantId: string, enrollmentId: string) {
    const normalizedTenant = tenant(tenantId);
    const record = [...this.records.values()].find(
      (item) => item.tenantId === normalizedTenant && item.enrollmentId === enrollmentId,
    );
    return record ? clone(record) : null;
  }
  async getByStudentAcademicYear(tenantId: string, studentId: string, academicYearId: string) {
    const normalizedTenant = tenant(tenantId);
    const record = [...this.records.values()].find(
      (item) =>
        item.tenantId === normalizedTenant &&
        item.studentId === studentId &&
        item.academicYearId === academicYearId &&
        (item.sourceType ?? "ANNUAL") === "ANNUAL" &&
        !["CLOSED", "CANCELLED"].includes(item.status),
    );
    return record ? clone(record) : null;
  }
  async getBySourceStudent(
    tenantId: string,
    sourceType: FeeOrderRecord["sourceType"],
    sourceId: string,
    studentId: string,
  ) {
    const normalizedTenant = tenant(tenantId);
    const record = [...this.records.values()].find(
      (item) =>
        item.tenantId === normalizedTenant &&
        (item.sourceType ?? "ANNUAL") === sourceType &&
        (item.sourceId ?? item.enrollmentId) === sourceId &&
        item.studentId === studentId,
    );
    return record ? clone(record) : null;
  }
  async list(tenantId: string, filter: FeeOrderFilter = {}) {
    return [...this.records.values()]
      .filter((item) => item.tenantId === tenant(tenantId) && matches(item, filter))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(clone);
  }
  async listPage(tenantId: string, filter: FeeOrderFilter = {}) {
    const rows = [...this.records.values()]
      .filter((item) => item.tenantId === tenant(tenantId) && matches(item, filter))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? 25;
    return {
      items: rows.slice(offset, offset + limit).map(clone),
      total: rows.length,
      limit,
      offset,
    };
  }
  async assignPlacement(
    tenantId: string,
    order: FeeOrderRecord,
    placement: StudentEnrolledEventData,
    mapping?: PlacementMapping,
  ) {
    const current = this.records.get(order.id);
    if (
      !current ||
      current.tenantId !== tenant(tenantId) ||
      current.studentId !== placement.studentId ||
      current.campusId !== placement.campusId ||
      current.academicYearId !== placement.academicYearId ||
      current.enrollmentId !== order.enrollmentId ||
      current.enrolledAt !== order.enrolledAt ||
      current.status === "CLOSED" ||
      current.status === "CANCELLED"
    )
      return null;
    Object.assign(current, placementFields(current, placement, mapping));
    if (!placement.sectionId) delete current.sectionId;
    if (mapping && mapping !== "REVIEW") delete current.placementReviewRequired;
    return clone(current);
  }
  async updateStudentIdentity(
    tenantId: string,
    studentId: string,
    studentName: string,
    registrationNumber?: string,
  ) {
    const owner = tenant(tenantId);
    let updated = 0;
    for (const [id, record] of this.records) {
      if (
        record.tenantId !== owner ||
        record.studentId !== studentId ||
        (record.studentName === studentName &&
          (!registrationNumber || record.registrationNumber === registrationNumber))
      )
        continue;
      this.records.set(id, {
        ...record,
        studentName,
        ...(registrationNumber ? { registrationNumber } : {}),
      });
      updated += 1;
    }
    return updated;
  }
  async replace(tenantId: string, record: FeeOrderRecord, expected?: FeeOrderRecord) {
    const normalizedTenant = tenant(tenantId);
    if (record.tenantId !== normalizedTenant || !this.records.has(record.id)) return null;
    const current = this.records.get(record.id);
    if (
      expected &&
      (current?.balanceMinor !== expected.balanceMinor ||
        current?.paidMinor !== expected.paidMinor ||
        current?.status !== expected.status ||
        current?.enrollmentId !== expected.enrollmentId)
    )
      return null;
    this.records.set(record.id, clone(record));
    return clone(record);
  }
}

class MongoFeeOrderRepository implements FeeOrderRepository {
  constructor(private readonly orders: CollectionAdapter<FeeOrderDocument>) {}
  async create(tenantId: string, input: FeeOrderCreateInput) {
    const normalizedTenant = tenant(tenantId);
    const existing = await this.getBySourceStudent(
      normalizedTenant,
      input.sourceType ?? "ANNUAL",
      input.sourceId ?? input.enrollmentId,
      input.studentId,
    );
    if (existing) return existing;
    const id = `fee_order_${crypto.randomUUID()}`;
    const orderNumber = await issueConfiguredNumber({
      tenantId: normalizedTenant,
      stream: "FEE_ORDER",
      idempotencyKey: id,
      campusId: input.campusId,
      academicYearId: input.academicYearId,
      programId: input.programId,
      classId: input.classId,
      ...(input.sectionId ? { sectionId: input.sectionId } : {}),
    });
    const record: FeeOrderRecord = {
      ...input,
      sourceType: input.sourceType ?? "ANNUAL",
      sourceId: input.sourceId ?? input.enrollmentId,
      id,
      tenantId: normalizedTenant,
      orderNumber,
    };
    try {
      await this.orders.insertOne({
        _id: record.id,
        tenantId: normalizedTenant,
        record: clone(record),
      });
    } catch (error) {
      const current = await this.getBySourceStudent(
        normalizedTenant,
        input.sourceType ?? "ANNUAL",
        input.sourceId ?? input.enrollmentId,
        input.studentId,
      );
      if (current) return current;
      throw new ConflictError("fee order could not be created", {
        cause: error,
      });
    }
    return clone(record);
  }
  async getById(tenantId: string, id: string) {
    const document = await this.orders.findOne({
      tenantId: tenant(tenantId),
      _id: id,
    });
    return document ? clone(document.record) : null;
  }
  async getByEnrollmentId(tenantId: string, enrollmentId: string) {
    const document = await this.orders.findOne({
      tenantId: tenant(tenantId),
      "record.enrollmentId": enrollmentId,
    });
    return document ? clone(document.record) : null;
  }
  async getByStudentAcademicYear(tenantId: string, studentId: string, academicYearId: string) {
    const document = await this.orders.findOne({
      tenantId: tenant(tenantId),
      "record.studentId": studentId,
      "record.academicYearId": academicYearId,
      "record.status": { $nin: ["CLOSED", "CANCELLED"] },
      $or: [{ "record.sourceType": "ANNUAL" }, { "record.sourceType": { $exists: false } }],
    });
    return document ? clone(document.record) : null;
  }
  async getBySourceStudent(
    tenantId: string,
    sourceType: FeeOrderRecord["sourceType"],
    sourceId: string,
    studentId: string,
  ) {
    const document = await this.orders.findOne({
      tenantId: tenant(tenantId),
      "record.sourceType": sourceType,
      "record.sourceId": sourceId,
      "record.studentId": studentId,
    });
    return document ? clone(document.record) : null;
  }
  async list(tenantId: string, filter: FeeOrderFilter = {}) {
    const query: TenantFilter<FeeOrderDocument> = { tenantId: tenant(tenantId) };
    if (filter.campusId) query["record.campusId"] = filter.campusId;
    if (filter.academicYearId) query["record.academicYearId"] = filter.academicYearId;
    if (filter.studentId) query["record.studentId"] = filter.studentId;
    if (filter.studentIds) query["record.studentId"] = { $in: filter.studentIds };
    if (filter.classId) query["record.classId"] = filter.classId;
    if (filter.classIds?.length) query["record.classId"] = { $in: filter.classIds };
    if (filter.sectionId) query["record.sectionId"] = filter.sectionId;
    if (filter.scopeClauses) {
      query.$and = [
        {
          $or: filter.scopeClauses.map((clause) => ({
            ...(clause.campusIds ? { "record.campusId": { $in: clause.campusIds } } : {}),
            ...(clause.programIds ? { "record.programId": { $in: clause.programIds } } : {}),
            ...(clause.classIds ? { "record.classId": { $in: clause.classIds } } : {}),
            ...(clause.sectionIds ? { "record.sectionId": { $in: clause.sectionIds } } : {}),
          })),
        },
      ];
    }
    if (filter.creditedOnly) query["record.transferCreditMinor"] = { $gt: 0 };
    if (filter.status) query["record.status"] = filter.status;
    if (filter.statuses?.length) query["record.status"] = { $in: filter.statuses };
    if (filter.sourceType) query["record.sourceType"] = filter.sourceType;
    if (filter.sourceId) query["record.sourceId"] = filter.sourceId;
    if (filter.payableOnly) {
      query["record.balanceMinor"] = { $gt: 0 };
      if (!filter.status && !filter.statuses?.length)
        query["record.status"] = { $in: ["OPEN", "PARTIALLY_PAID"] };
    }
    if (filter.search)
      query.$and = [
        ...(query.$and ?? []),
        {
          $or: [
            { "record.studentName": { $regex: filter.search, $options: "i" } },
            { "record.registrationNumber": { $regex: filter.search, $options: "i" } },
            { "record.orderNumber": { $regex: filter.search, $options: "i" } },
          ],
        },
      ];
    return (await this.orders.findMany(query, { sort: { "record.createdAt": -1 } })).map((item) =>
      clone(item.record),
    );
  }
  async listPage(tenantId: string, filter: FeeOrderFilter = {}) {
    const query: TenantFilter<FeeOrderDocument> = { tenantId: tenant(tenantId) };
    if (filter.campusId) query["record.campusId"] = filter.campusId;
    if (filter.academicYearId) query["record.academicYearId"] = filter.academicYearId;
    if (filter.studentId) query["record.studentId"] = filter.studentId;
    if (filter.studentIds) query["record.studentId"] = { $in: filter.studentIds };
    if (filter.classId) query["record.classId"] = filter.classId;
    if (filter.classIds?.length) query["record.classId"] = { $in: filter.classIds };
    if (filter.sectionId) query["record.sectionId"] = filter.sectionId;
    if (filter.scopeClauses) {
      query.$and = [
        {
          $or: filter.scopeClauses.map((clause) => ({
            ...(clause.campusIds ? { "record.campusId": { $in: clause.campusIds } } : {}),
            ...(clause.programIds ? { "record.programId": { $in: clause.programIds } } : {}),
            ...(clause.classIds ? { "record.classId": { $in: clause.classIds } } : {}),
            ...(clause.sectionIds ? { "record.sectionId": { $in: clause.sectionIds } } : {}),
          })),
        },
      ];
    }
    if (filter.creditedOnly) query["record.transferCreditMinor"] = { $gt: 0 };
    if (filter.status) query["record.status"] = filter.status;
    if (filter.statuses?.length) query["record.status"] = { $in: filter.statuses };
    if (filter.sourceType) query["record.sourceType"] = filter.sourceType;
    if (filter.sourceId) query["record.sourceId"] = filter.sourceId;
    if (filter.payableOnly) {
      query["record.balanceMinor"] = { $gt: 0 };
      if (!filter.status && !filter.statuses?.length)
        query["record.status"] = { $in: ["OPEN", "PARTIALLY_PAID"] };
    }
    if (filter.search)
      query.$and = [
        ...(query.$and ?? []),
        {
          $or: [
            { "record.studentName": { $regex: filter.search, $options: "i" } },
            { "record.registrationNumber": { $regex: filter.search, $options: "i" } },
            { "record.orderNumber": { $regex: filter.search, $options: "i" } },
          ],
        },
      ];
    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? 25;
    const [documents, total] = await Promise.all([
      this.orders.findMany(query, {
        sort: { "record.createdAt": -1, _id: -1 },
        skip: offset,
        limit,
      }),
      this.orders.count(query),
    ]);
    return { items: documents.map((item) => clone(item.record)), total, limit, offset };
  }
  async assignPlacement(
    tenantId: string,
    order: FeeOrderRecord,
    placement: StudentEnrolledEventData,
    mapping?: PlacementMapping,
  ) {
    // Payments can arrive concurrently. Never replace the order or its charge allocations.
    const fields = placementFields(order, placement, mapping);
    const unset = {
      ...(!placement.sectionId ? { "record.sectionId": "" } : {}),
      ...(mapping && mapping !== "REVIEW" ? { "record.placementReviewRequired": "" } : {}),
    };
    const document = await this.orders.findOneAndUpdate(
      {
        tenantId: tenant(tenantId),
        _id: order.id,
        "record.studentId": placement.studentId,
        "record.campusId": placement.campusId,
        "record.academicYearId": placement.academicYearId,
        "record.enrollmentId": order.enrollmentId,
        "record.enrolledAt": order.enrolledAt ?? { $exists: false },
        "record.status": { $nin: ["CLOSED", "CANCELLED"] },
      },
      {
        $set: Object.fromEntries(
          Object.entries(fields).map(([key, value]) => [`record.${key}`, value]),
        ),
        ...(Object.keys(unset).length ? { $unset: unset } : {}),
      },
      { returnDocument: "after" },
    );
    return document ? clone(document.record) : null;
  }
  async updateStudentIdentity(
    tenantId: string,
    studentId: string,
    studentName: string,
    registrationNumber?: string,
  ) {
    const owner = tenant(tenantId);
    const documents = await this.orders.findMany({
      tenantId: owner,
      "record.studentId": studentId,
      $or: [
        { "record.studentName": { $ne: studentName } },
        ...(registrationNumber
          ? [{ "record.registrationNumber": { $ne: registrationNumber } }]
          : []),
      ],
    });
    let updated = 0;
    for (const document of documents) {
      if (
        await this.orders.findOneAndUpdate(
          { tenantId: owner, _id: document._id, "record.studentName": document.record.studentName },
          {
            $set: {
              "record.studentName": studentName,
              ...(registrationNumber ? { "record.registrationNumber": registrationNumber } : {}),
            },
          },
        )
      )
        updated += 1;
    }
    return updated;
  }
  async replace(tenantId: string, record: FeeOrderRecord, expected?: FeeOrderRecord) {
    const normalizedTenant = tenant(tenantId);
    if (record.tenantId !== normalizedTenant) return null;
    return (await this.orders.replaceOne(
      {
        tenantId: normalizedTenant,
        _id: record.id,
        ...(expected
          ? {
              "record.status": expected.status,
              "record.paidMinor": expected.paidMinor,
              "record.balanceMinor": expected.balanceMinor,
              "record.enrollmentId": expected.enrollmentId,
            }
          : {}),
      },
      { _id: record.id, tenantId: normalizedTenant, record: clone(record) },
    ))
      ? clone(record)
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
export async function createFeeOrderRepository(
  env: MongoEnvLike = runtimeEnv(),
): Promise<FeeOrderRepository> {
  if (!hasMongo(env)) return new InMemoryFeeOrderRepository();
  const orders = await getCollection<FeeOrderDocument>("finance_fee_orders", env);
  await orders.createIndex({ tenantId: 1, "record.enrollmentId": 1 }, { unique: true });
  await orders.createIndex({ tenantId: 1, "record.orderNumber": 1 }, { unique: true });
  await orders
    .dropIndex("tenantId_1_record.studentId_1_record.academicYearId_1")
    .catch(() => undefined);
  await orders.dropIndex("uq_student_annual_fee_order").catch(() => undefined);
  await orders.createIndex(
    {
      tenantId: 1,
      "record.studentId": 1,
      "record.academicYearId": 1,
      "record.createdAt": -1,
    },
    {
      name: "student_annual_fee_order_history",
      partialFilterExpression: { "record.sourceType": "ANNUAL" },
    },
  );
  await orders.createIndex(
    { tenantId: 1, "record.sourceType": 1, "record.sourceId": 1, "record.studentId": 1 },
    {
      unique: true,
      name: "uq_fee_order_source_student",
      partialFilterExpression: { "record.sourceType": { $exists: true } },
    },
  );
  await orders.createIndex({
    tenantId: 1,
    "record.campusId": 1,
    "record.status": 1,
  });
  await orders.createIndex({
    tenantId: 1,
    "record.campusId": 1,
    "record.academicYearId": 1,
    "record.classId": 1,
  });
  return new MongoFeeOrderRepository(createMongoCollectionAdapter(orders));
}
let singleton: Promise<FeeOrderRepository> | undefined;
export function feeOrderRepository() {
  singleton ??= createFeeOrderRepository();
  return singleton;
}
