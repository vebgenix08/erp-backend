import { BadRequestError, ConflictError, NotFoundError } from "@school-erp/errors";
import {
  createTenantMongoCollection,
  getMongoConnection,
  type MongoEnvLike,
  type TenantFilter,
  type TenantMongoCollection,
  withTransaction,
} from "@school-erp/mongodb";
import { issueConfiguredNumber, synchronizeConfiguredNumber } from "@school-erp/service-client";
import { publishParentNotice } from "@school-erp/events";
import { indiaCalendarDate, paymentDateBoundary } from "../../lib/india-date";
import { remainingFeeBalance } from "../fee-orders/fee-order-balance";
import type { FeeOrderRecord } from "../fee-orders/fee-orders.model";
import { feeStructureLabel } from "../fee-orders/fee-orders.mapper";
import {
  feeOrderRepository,
  InMemoryFeeOrderRepository,
  type FeeOrderRepository,
} from "../fee-orders/fee-orders.repository";
import type {
  CollectPaymentInput,
  PaymentAllocation,
  PaymentChargeAllocationInput,
  PaymentFilter,
  PaymentPage,
  PaymentPreview,
  PaymentRecord,
} from "./payments.model";

interface PaymentDocument extends PaymentRecord {
  _id: string;
}
interface FeeOrderDocument {
  _id: string;
  tenantId: string;
  record: FeeOrderRecord;
}
export interface PaymentRepository {
  preview(
    tenantId: string,
    input: Pick<CollectPaymentInput, "studentId" | "allocations">,
  ): Promise<PaymentPreview>;
  collect(tenantId: string, actorId: string, input: CollectPaymentInput): Promise<PaymentRecord>;
  getById(tenantId: string, id: string): Promise<PaymentRecord | null>;
  getByReceiptNumber(tenantId: string, receiptNumber: string): Promise<PaymentRecord | null>;
  list(tenantId: string, filter?: PaymentFilter): Promise<PaymentRecord[]>;
  listPage(tenantId: string, filter?: PaymentFilter): Promise<PaymentPage>;
  updateStudentName(tenantId: string, studentId: string, studentName: string): Promise<number>;
  replace(tenantId: string, record: PaymentRecord): Promise<PaymentRecord | null>;
}

function previewFromOrders(
  orders: FeeOrderRecord[],
  input: Pick<CollectPaymentInput, "studentId" | "allocations">,
): PaymentPreview {
  const compatible: CollectPaymentInput = {
    ...input,
    method: "ONLINE",
    reference: "preview",
    idempotencyKey: "preview",
  };
  const first = validateOrders(orders, compatible);
  const amountMinor = orders.reduce((sum, order) => {
    const allocation = input.allocations.find((item) => item.feeOrderId === order.id);
    if (!allocation) return sum;
    allocate(order, allocation.amountMinor, new Date(), allocation.chargeAllocations);
    return sum + allocation.amountMinor;
  }, 0);
  return {
    studentId: first.studentId,
    studentName: first.studentName,
    campusId: first.campusId,
    academicYearId: first.academicYearId,
    amountMinor,
  };
}

function tenant(value: string) {
  const normalized = value.trim();
  if (!normalized) throw new BadRequestError("tenantId is required");
  return normalized;
}
function clone(record: PaymentRecord): PaymentRecord {
  return {
    ...record,
    allocations: record.allocations.map((item) => ({
      ...item,
      chargeAllocations: (item.chargeAllocations ?? []).map((charge) => ({
        ...charge,
      })),
    })),
    paidAt: new Date(record.paidAt),
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
  };
}
function receiptNumber(academicYearId: string, sequence: number) {
  return `RCP-${academicYearId
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(-8)
    .toUpperCase()}-${String(sequence).padStart(6, "0")}`;
}

function allocate(
  order: FeeOrderRecord,
  amountMinor: number,
  at: Date,
  manualAllocations?: PaymentChargeAllocationInput[],
): { order: FeeOrderRecord; allocation: PaymentAllocation } {
  if (order.status === "CANCELLED" || order.status === "CLOSED" || order.status === "PAID")
    throw new ConflictError(`fee order ${order.orderNumber} is not payable`);
  if (amountMinor > order.balanceMinor)
    throw new ConflictError(`payment exceeds the balance for ${order.orderNumber}`);
  if (order.collectionPolicy === "FULL_ONLY" && amountMinor !== order.balanceMinor)
    throw new ConflictError(`payment must clear the full balance for ${order.orderNumber}`);
  const manualByCharge = manualAllocations
    ? new Map(manualAllocations.map((item) => [item.chargeId, item.amountMinor]))
    : null;
  if (manualByCharge) {
    for (const chargeId of manualByCharge.keys()) {
      if (!order.charges.some((charge) => charge.id === chargeId))
        throw new ConflictError(
          `manual allocation references an unknown charge on ${order.orderNumber}`,
        );
    }
  }
  let remaining = amountMinor;
  const chargeAllocations: PaymentAllocation["chargeAllocations"] = [];
  const charges = order.charges
    .map((charge) => ({ ...charge }))
    .sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id))
    .map((charge) => {
      const requested = manualByCharge?.get(charge.id);
      const applied =
        requested === undefined
          ? manualByCharge
            ? 0
            : Math.min(charge.balanceMinor, remaining)
          : requested;
      if (applied > charge.balanceMinor)
        throw new ConflictError(`manual allocation exceeds the balance for ${charge.label}`);
      remaining -= applied;
      if (applied > 0)
        chargeAllocations.push({
          chargeId: charge.id,
          feeHeadId: charge.feeHeadId,
          label: charge.label,
          amountMinor: applied,
        });
      return {
        ...charge,
        paidMinor: charge.paidMinor + applied,
        balanceMinor: charge.balanceMinor - applied,
      };
    });
  if (remaining !== 0)
    throw new ConflictError(`fee order ${order.orderNumber} has an inconsistent balance`);
  const paidMinor = order.paidMinor + amountMinor;
  const balanceMinor = remainingFeeBalance(order, paidMinor, charges);
  return {
    order: {
      ...order,
      charges,
      paidMinor,
      balanceMinor,
      status: balanceMinor === 0 ? "PAID" : "PARTIALLY_PAID",
      updatedAt: at,
    },
    allocation: {
      feeOrderId: order.id,
      label: `${order.orderNumber} · ${feeStructureLabel(order)}`,
      amountMinor,
      chargeAllocations,
    },
  };
}

function validateOrders(orders: FeeOrderRecord[], input: CollectPaymentInput) {
  if (orders.length !== input.allocations.length)
    throw new NotFoundError("one or more fee orders were not found");
  const first = orders[0];
  if (!first) throw new BadRequestError("at least one allocation is required");
  for (const order of orders) {
    if (order.studentId !== input.studentId)
      throw new ConflictError("all fee orders must belong to the selected student");
    if (order.campusId !== first.campusId || order.academicYearId !== first.academicYearId)
      throw new ConflictError("one payment cannot cross campus or academic-year boundaries");
  }
  return first;
}

export class InMemoryPaymentRepository implements PaymentRepository {
  private readonly records = new Map<string, PaymentRecord>();
  private readonly sequences = new Map<string, number>();
  constructor(private readonly orders: FeeOrderRepository = new InMemoryFeeOrderRepository()) {}
  async preview(tenantId: string, input: Pick<CollectPaymentInput, "studentId" | "allocations">) {
    const normalizedTenant = tenant(tenantId);
    const orders = await Promise.all(
      input.allocations.map((allocation) =>
        this.orders.getById(normalizedTenant, allocation.feeOrderId),
      ),
    );
    return previewFromOrders(
      orders.filter((item): item is FeeOrderRecord => Boolean(item)),
      input,
    );
  }
  async collect(tenantId: string, actorId: string, input: CollectPaymentInput) {
    const normalizedTenant = tenant(tenantId);
    const existing = [...this.records.values()].find(
      (item) => item.tenantId === normalizedTenant && item.idempotencyKey === input.idempotencyKey,
    );
    if (existing) return clone(existing);
    const currentOrders = await Promise.all(
      input.allocations.map((allocation) =>
        this.orders.getById(normalizedTenant, allocation.feeOrderId),
      ),
    );
    const authoritative = currentOrders.filter((item): item is FeeOrderRecord => Boolean(item));
    const first = validateOrders(authoritative, input);
    const at = input.paidAt ? new Date(input.paidAt) : new Date();
    const results = authoritative.map((order) =>
      allocate(
        order,
        input.allocations.find((item) => item.feeOrderId === order.id)?.amountMinor ?? 0,
        at,
        input.allocations.find((item) => item.feeOrderId === order.id)?.chargeAllocations,
      ),
    );
    const updated = results.map((result) => result.order);
    const allocations = results.map((result) => result.allocation);
    const amountMinor = allocations.reduce((sum, item) => sum + item.amountMinor, 0);
    const key = `${normalizedTenant}:${first.academicYearId}`;
    const sequence = (this.sequences.get(key) ?? 0) + 1;
    const now = new Date();
    const record: PaymentRecord = {
      id: `payment_${crypto.randomUUID()}`,
      tenantId: normalizedTenant,
      campusId: first.campusId,
      academicYearId: first.academicYearId,
      studentId: first.studentId,
      studentName: first.studentName,
      receiptNumber: receiptNumber(first.academicYearId, sequence),
      amountMinor,
      reversedMinor: 0,
      currency: "INR",
      method: input.method,
      ...(input.gatewayTransactionId ? { gatewayTransactionId: input.gatewayTransactionId } : {}),
      ...(input.gatewayMethod ? { gatewayMethod: input.gatewayMethod } : {}),
      ...(input.gatewayBank ? { gatewayBank: input.gatewayBank } : {}),
      allocations,
      status: "SUCCESS",
      idempotencyKey: input.idempotencyKey,
      collectedBy: actorId,
      paidAt: at,
      createdAt: now,
      updatedAt: now,
      ...(input.reference ? { reference: input.reference } : {}),
      ...(input.note ? { note: input.note } : {}),
    };
    for (const order of updated) {
      if (!(await this.orders.replace(normalizedTenant, order)))
        throw new ConflictError("fee order changed during payment collection");
    }
    this.sequences.set(key, sequence);
    this.records.set(record.id, clone(record));
    return clone(record);
  }
  async getById(tenantId: string, id: string) {
    const record = this.records.get(id);
    return record?.tenantId === tenant(tenantId) ? clone(record) : null;
  }
  async getByReceiptNumber(tenantId: string, number: string) {
    const normalizedTenant = tenant(tenantId);
    const record = [...this.records.values()].find(
      (item) => item.tenantId === normalizedTenant && item.receiptNumber === number,
    );
    return record ? clone(record) : null;
  }
  async list(tenantId: string, filter: PaymentFilter = {}) {
    return (await this.listPage(tenantId, filter)).items;
  }
  async listPage(tenantId: string, filter: PaymentFilter = {}) {
    const normalizedTenant = tenant(tenantId);
    const selectedClassIds = [
      ...new Set([...(filter.classIds ?? []), ...(filter.classId ? [filter.classId] : [])]),
    ];
    const selectedFeeOrderStatuses = filter.feeOrderStatuses ?? [];
    const matchingFeeOrderIds =
      selectedClassIds.length || selectedFeeOrderStatuses.length
        ? new Set(
            (
              await this.orders.list(normalizedTenant, {
                ...(filter.campusId ? { campusId: filter.campusId } : {}),
                ...(filter.academicYearId ? { academicYearId: filter.academicYearId } : {}),
                ...(selectedClassIds.length ? { classIds: selectedClassIds } : {}),
                ...(selectedFeeOrderStatuses.length ? { statuses: selectedFeeOrderStatuses } : {}),
              })
            ).map((order) => order.id),
          )
        : null;
    const selectedPaymentStatuses = [
      ...new Set([...(filter.statuses ?? []), ...(filter.status ? [filter.status] : [])]),
    ];
    const selectedPaymentMethods = [
      ...new Set([...(filter.methods ?? []), ...(filter.method ? [filter.method] : [])]),
    ];
    const sourceOrders = new Set(filter.transferOrderIds);
    const rows = [...this.records.values()]
      .filter(
        (item) =>
          item.tenantId === normalizedTenant &&
          (((!filter.campusId || item.campusId === filter.campusId) &&
            (!matchingFeeOrderIds ||
              item.allocations.some((allocation) =>
                matchingFeeOrderIds.has(allocation.feeOrderId),
              ))) ||
            (sourceOrders.size > 0 &&
              item.campusId !== filter.campusId &&
              (item.status === "SUCCESS" || item.status === "PARTIALLY_REFUNDED") &&
              item.allocations.some((allocation) => sourceOrders.has(allocation.feeOrderId)))) &&
          (!filter.campusIds || filter.campusIds.includes(item.campusId)) &&
          (!filter.academicYearId || item.academicYearId === filter.academicYearId) &&
          (!filter.studentId || item.studentId === filter.studentId) &&
          (!filter.feeOrderIds ||
            (filter.feeOrderIds.length > 0 &&
              item.allocations.every((allocation) =>
                filter.feeOrderIds!.includes(allocation.feeOrderId),
              ))) &&
          (!selectedPaymentStatuses.length || selectedPaymentStatuses.includes(item.status)) &&
          (!selectedPaymentMethods.length || selectedPaymentMethods.includes(item.method)) &&
          (!filter.hasReference || Boolean(item.reference?.trim() || item.note?.trim())) &&
          (!filter.paidFrom || item.paidAt >= paymentDateBoundary(filter.paidFrom, "from")) &&
          (!filter.paidTo || item.paidAt < paymentDateBoundary(filter.paidTo, "to")) &&
          (!filter.search ||
            `${item.receiptNumber} ${item.studentName} ${item.reference ?? ""} ${item.note ?? ""}`
              .toLowerCase()
              .includes(filter.search.toLowerCase())),
      )
      .sort((a, b) => b.paidAt.getTime() - a.paidAt.getTime());
    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? 25;
    return {
      items: rows.slice(offset, offset + limit).map(clone),
      total: rows.length,
      limit,
      offset,
    };
  }
  async replace(tenantId: string, record: PaymentRecord) {
    const normalizedTenant = tenant(tenantId);
    if (record.tenantId !== normalizedTenant || !this.records.has(record.id)) return null;
    this.records.set(record.id, clone(record));
    return clone(record);
  }
  async updateStudentName(tenantId: string, studentId: string, studentName: string) {
    const owner = tenant(tenantId);
    let updated = 0;
    for (const [id, record] of this.records) {
      if (
        record.tenantId !== owner ||
        record.studentId !== studentId ||
        record.studentName === studentName
      )
        continue;
      this.records.set(id, { ...record, studentName });
      updated += 1;
    }
    return updated;
  }
}

class MongoPaymentRepository implements PaymentRepository {
  constructor(
    private readonly payments: TenantMongoCollection<PaymentDocument>,
    private readonly orders: TenantMongoCollection<FeeOrderDocument>,
    private readonly env: MongoEnvLike,
  ) {}
  async preview(tenantId: string, input: Pick<CollectPaymentInput, "studentId" | "allocations">) {
    const normalizedTenant = tenant(tenantId);
    const documents = await this.orders
      .find({
        tenantId: normalizedTenant,
        _id: { $in: input.allocations.map((item) => item.feeOrderId) },
      })
      .toArray();
    return previewFromOrders(
      documents.map((item) => item.record),
      input,
    );
  }
  async collect(tenantId: string, actorId: string, input: CollectPaymentInput) {
    const normalizedTenant = tenant(tenantId);
    const existing = await this.payments.findOne({
      tenantId: normalizedTenant,
      idempotencyKey: input.idempotencyKey,
    });
    if (existing) return clone(existing);
    try {
      // Number issuance is handled by a separate service and cannot participate in
      // this Mongo transaction. If a stale counter returns a receipt already in
      // finance_payments, the transaction rolls back but that issued number remains
      // reserved. Retry only this specific collision with a fresh numbering key.
      let receiptContext:
        | {
            tenantId: string;
            stream: "RECEIPT";
            idempotencyKey: string;
            campusId: string;
            academicYearId: string;
            at: Date;
          }
        | undefined;
      for (let receiptAttempt = 0; receiptAttempt < 3; receiptAttempt += 1) {
        try {
          const payment = await withTransaction(
            async (session) => {
              const options = session ? { session } : {};
              const documents = await this.orders
                .find(
                  {
                    tenantId: normalizedTenant,
                    _id: { $in: input.allocations.map((item) => item.feeOrderId) },
                  },
                  options,
                )
                .toArray();
              const authoritative = documents.map((item) => item.record);
              const first = validateOrders(authoritative, input);
              const at = input.paidAt ? new Date(input.paidAt) : new Date();
              receiptContext = {
                tenantId: normalizedTenant,
                stream: "RECEIPT",
                idempotencyKey: input.idempotencyKey,
                campusId: first.campusId,
                academicYearId: first.academicYearId,
                at,
              };
              const results = authoritative.map((order) =>
                allocate(
                  order,
                  input.allocations.find((item) => item.feeOrderId === order.id)?.amountMinor ?? 0,
                  at,
                  input.allocations.find((item) => item.feeOrderId === order.id)?.chargeAllocations,
                ),
              );
              const updated = results.map((result) => result.order);
              const allocations = results.map((result) => result.allocation);
              const amountMinor = allocations.reduce((sum, item) => sum + item.amountMinor, 0);
              const now = new Date();
              const configuredReceiptNumber = await issueConfiguredNumber({
                tenantId: normalizedTenant,
                stream: "RECEIPT",
                idempotencyKey:
                  receiptAttempt === 0
                    ? input.idempotencyKey
                    : createReceiptCollisionKey(input.idempotencyKey, receiptAttempt),
                campusId: first.campusId,
                academicYearId: first.academicYearId,
                at,
              });
              const record: PaymentRecord = {
                id: `payment_${crypto.randomUUID()}`,
                tenantId: normalizedTenant,
                campusId: first.campusId,
                academicYearId: first.academicYearId,
                studentId: first.studentId,
                studentName: first.studentName,
                receiptNumber: configuredReceiptNumber,
                amountMinor,
                reversedMinor: 0,
                currency: "INR",
                method: input.method,
                ...(input.gatewayTransactionId
                  ? { gatewayTransactionId: input.gatewayTransactionId }
                  : {}),
                ...(input.gatewayMethod ? { gatewayMethod: input.gatewayMethod } : {}),
                ...(input.gatewayBank ? { gatewayBank: input.gatewayBank } : {}),
                allocations,
                status: "SUCCESS",
                idempotencyKey: input.idempotencyKey,
                collectedBy: actorId,
                paidAt: at,
                createdAt: now,
                updatedAt: now,
                ...(input.reference ? { reference: input.reference } : {}),
                ...(input.note ? { note: input.note } : {}),
              };
              for (const order of updated) {
                const optimisticFilter = {
                  tenantId: normalizedTenant,
                  _id: order.id,
                  "record.updatedAt": documents.find((item) => item._id === order.id)?.record
                    .updatedAt,
                } as TenantFilter<FeeOrderDocument>;
                const result = await this.orders.replaceOne(
                  optimisticFilter,
                  { _id: order.id, tenantId: normalizedTenant, record: order },
                  options,
                );
                if (result.modifiedCount !== 1)
                  throw new ConflictError("fee order changed during payment collection");
              }
              await this.payments.insertOne({ ...record, _id: record.id }, options);
              return clone(record);
            },
            {
              env: this.env,
              context: { tenantId: normalizedTenant, userId: actorId },
            },
          );
          await publishParentNotice(
            "finance.payment.recorded.v1",
            payment,
            indiaCalendarDate(payment.paidAt),
            payment.createdAt.toISOString(),
          );
          return payment;
        } catch (error) {
          if (isDuplicateReceiptNumber(error) && receiptAttempt < 2) {
            if (!receiptContext) throw error;
            const existingReceipts = await this.payments
              .find({ tenantId: normalizedTenant })
              .project<{ receiptNumber?: string }>({ receiptNumber: 1 })
              .toArray();
            const receiptHighWatermark = existingReceipts.reduce((highest, payment) => {
              const match = payment.receiptNumber?.match(/(\d+)\s*$/);
              return match ? Math.max(highest, Number(match[1])) : highest;
            }, 0);
            await synchronizeConfiguredNumber(
              {
                ...receiptContext,
                idempotencyKey: createReceiptCollisionKey(input.idempotencyKey, receiptAttempt + 1),
              },
              receiptHighWatermark,
            );
            continue;
          }
          throw error;
        }
      }
      throw new ConflictError("could not allocate a unique receipt number; retry collection");
    } catch (error) {
      const retry = await this.payments.findOne({
        tenantId: normalizedTenant,
        idempotencyKey: input.idempotencyKey,
      });
      if (retry) return clone(retry);
      throw error;
    }
  }
  private async find(tenantId: string, filter: Record<string, unknown>) {
    const document = await this.payments.findOne({
      tenantId: tenant(tenantId),
      ...filter,
    });
    return document ? clone(document) : null;
  }
  async getById(tenantId: string, id: string) {
    return this.find(tenantId, { _id: id });
  }
  async getByReceiptNumber(tenantId: string, number: string) {
    return this.find(tenantId, { receiptNumber: number });
  }
  async list(tenantId: string, filter: PaymentFilter = {}) {
    return (await this.listPage(tenantId, filter)).items;
  }
  async listPage(tenantId: string, filter: PaymentFilter = {}) {
    const normalizedTenant = tenant(tenantId);
    const query: TenantFilter<PaymentDocument> = { tenantId: normalizedTenant };
    const local: Record<string, unknown> = {};
    if (filter.campusId) local.campusId = filter.campusId;
    if (filter.campusIds) {
      if (!filter.campusIds.length) {
        const offset = filter.offset ?? 0;
        const limit = filter.limit ?? 25;
        return { items: [], total: 0, limit, offset };
      }
      if (filter.campusId && !filter.campusIds.includes(filter.campusId)) {
        query._id = { $in: [] };
      } else {
        query.campusId = { $in: filter.campusIds };
      }
    }
    if (filter.academicYearId) query.academicYearId = filter.academicYearId;
    if (filter.studentId) query.studentId = filter.studentId;
    const clauses: Array<Record<string, unknown>> = [];
    if (filter.feeOrderIds) {
      if (!filter.feeOrderIds.length) {
        const offset = filter.offset ?? 0;
        const limit = filter.limit ?? 25;
        return { items: [], total: 0, limit, offset };
      }
      clauses.push({
        $nor: [
          {
            allocations: {
              $elemMatch: { feeOrderId: { $nin: filter.feeOrderIds } },
            },
          },
        ],
      });
    }
    const selectedPaymentStatuses = [
      ...new Set([...(filter.statuses ?? []), ...(filter.status ? [filter.status] : [])]),
    ];
    const selectedPaymentMethods = [
      ...new Set([...(filter.methods ?? []), ...(filter.method ? [filter.method] : [])]),
    ];
    if (selectedPaymentStatuses.length)
      query.status =
        selectedPaymentStatuses.length === 1
          ? selectedPaymentStatuses[0]!
          : { $in: selectedPaymentStatuses };
    if (selectedPaymentMethods.length)
      query.method =
        selectedPaymentMethods.length === 1
          ? selectedPaymentMethods[0]!
          : { $in: selectedPaymentMethods };
    const selectedClassIds = [
      ...new Set([...(filter.classIds ?? []), ...(filter.classId ? [filter.classId] : [])]),
    ];
    const selectedFeeOrderStatuses = filter.feeOrderStatuses ?? [];
    if (selectedClassIds.length || selectedFeeOrderStatuses.length) {
      const classOrders = await this.orders
        .find({
          tenantId: normalizedTenant,
          ...(filter.campusId ? { "record.campusId": filter.campusId } : {}),
          ...(filter.academicYearId ? { "record.academicYearId": filter.academicYearId } : {}),
          ...(selectedClassIds.length ? { "record.classId": { $in: selectedClassIds } } : {}),
          ...(selectedFeeOrderStatuses.length
            ? { "record.status": { $in: selectedFeeOrderStatuses } }
            : {}),
        })
        .project<{ _id: string }>({ _id: 1 })
        .toArray();
      const feeOrderIds = classOrders.map((order) => order._id);
      local["allocations.feeOrderId"] = { $in: feeOrderIds };
    }
    if (filter.transferOrderIds?.length && filter.campusId) {
      clauses.push({
        $or: [
          local,
          {
            campusId: { $ne: filter.campusId },
            status: { $in: ["SUCCESS", "PARTIALLY_REFUNDED"] },
            "allocations.feeOrderId": { $in: filter.transferOrderIds },
          },
        ],
      });
    } else if (Object.keys(local).length) clauses.push(local);
    if (filter.hasReference)
      clauses.push({
        $or: [
          { reference: { $exists: true, $nin: ["", null] } },
          { note: { $exists: true, $nin: ["", null] } },
        ],
      });
    if (filter.paidFrom || filter.paidTo)
      query.paidAt = {
        ...(filter.paidFrom ? { $gte: paymentDateBoundary(filter.paidFrom, "from") } : {}),
        ...(filter.paidTo ? { $lt: paymentDateBoundary(filter.paidTo, "to") } : {}),
      };
    if (filter.search)
      clauses.push({
        $or: [
          { receiptNumber: { $regex: filter.search, $options: "i" } },
          { studentName: { $regex: filter.search, $options: "i" } },
          { reference: { $regex: filter.search, $options: "i" } },
          { note: { $regex: filter.search, $options: "i" } },
        ],
      });
    if (clauses.length) query.$and = clauses;
    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? 25;
    const [items, total] = await Promise.all([
      this.payments.find(query).sort({ paidAt: -1, _id: -1 }).skip(offset).limit(limit).toArray(),
      this.payments.countDocuments(query),
    ]);
    return { items: items.map(clone), total, limit, offset };
  }
  async replace(tenantId: string, record: PaymentRecord) {
    const normalizedTenant = tenant(tenantId);
    if (record.tenantId !== normalizedTenant) return null;
    const result = await this.payments.replaceOne(
      { tenantId: normalizedTenant, _id: record.id },
      { ...record, _id: record.id },
    );
    return result.modifiedCount === 1 ? clone(record) : null;
  }
  async updateStudentName(tenantId: string, studentId: string, studentName: string) {
    const result = await this.payments.updateMany(
      { tenantId: tenant(tenantId), studentId, studentName: { $ne: studentName } },
      { $set: { studentName } },
    );
    return result.modifiedCount;
  }
}

export function isDuplicateReceiptNumber(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    code?: unknown;
    message?: unknown;
    keyPattern?: Record<string, unknown>;
  };
  const receiptIndexCollision =
    typeof candidate.message === "string" &&
    candidate.message.includes("tenantId_1_receiptNumber_1");
  if (candidate.code !== 11000 && !receiptIndexCollision) return false;
  if (candidate.keyPattern?.receiptNumber === 1) return true;
  return receiptIndexCollision;
}

export function createReceiptCollisionKey(idempotencyKey: string, attempt: number) {
  return `${idempotencyKey}:receipt-collision:${attempt}:${crypto.randomUUID()}`;
}

function runtimeEnv(): MongoEnvLike {
  return (globalThis as unknown as { process?: { env?: MongoEnvLike } }).process?.env ?? {};
}
function hasMongo(env: MongoEnvLike) {
  return Boolean(
    env.MONGODB_URI || env.MONGODB_URI_DEV || env.MONGODB_URI_PROD || env.MONGODB_URI_TEST,
  );
}
export async function createPaymentRepository(
  env: MongoEnvLike = runtimeEnv(),
): Promise<PaymentRepository> {
  if (!hasMongo(env)) return new InMemoryPaymentRepository(await feeOrderRepository());
  const connection = await getMongoConnection(env);
  const db = connection.client.db(connection.dbName);
  const payments = db.collection<PaymentDocument>("finance_payments");
  const orders = db.collection<FeeOrderDocument>("finance_fee_orders");
  await payments.createIndex({ tenantId: 1, idempotencyKey: 1 }, { unique: true });
  await payments.createIndex({ tenantId: 1, receiptNumber: 1 }, { unique: true });
  await payments.createIndex({ tenantId: 1, studentId: 1, paidAt: -1 });
  await payments.createIndex({
    tenantId: 1,
    campusId: 1,
    academicYearId: 1,
    "allocations.feeOrderId": 1,
  });
  return new MongoPaymentRepository(
    createTenantMongoCollection(payments),
    createTenantMongoCollection(orders),
    env,
  );
}
let singleton: Promise<PaymentRepository> | undefined;
export function paymentRepository() {
  singleton ??= createPaymentRepository();
  return singleton;
}
