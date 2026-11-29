import { ConflictError } from "@school-erp/errors";
import {
  planningStore,
  type PlanningDocument,
  type PlanningStore,
} from "../planning-store/planning-store.repository";
import type {
  ExaminationEventType,
  ExaminationEventPage,
  ExaminationEventRecord,
  ExaminationEventStatus,
  ExaminationMode,
} from "./examinations.model";

export interface ExaminationEventPageFilter {
  campusId?: string;
  campusIds?: string[];
  academicYearId?: string;
  status?: ExaminationEventStatus;
  eventType?: ExaminationEventType;
  mode?: ExaminationMode;
  classId?: string;
  sectionOfferingIds?: string[];
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  page: number;
  pageSize: number;
}

const toDocument = (record: ExaminationEventRecord): PlanningDocument => ({
  ...structuredClone(record),
  _id: record.id,
});

const fromDocument = (document: PlanningDocument): ExaminationEventRecord => {
  const { _id: _ignored, ...record } = document;
  return structuredClone(record) as unknown as ExaminationEventRecord;
};

export interface ExaminationRepository {
  listPage(tenantId: string, filter: ExaminationEventPageFilter): Promise<ExaminationEventPage>;
  get(tenantId: string, id: string): Promise<ExaminationEventRecord | null>;
  save(record: ExaminationEventRecord, expectedVersion?: number): Promise<ExaminationEventRecord>;
  delete(tenantId: string, id: string, expectedVersion: number): Promise<boolean>;
}

export class PlanningExaminationRepository implements ExaminationRepository {
  constructor(private readonly store: PlanningStore = planningStore()) {}

  async listPage(tenantId: string, filter: ExaminationEventPageFilter) {
    const query: Record<string, unknown> = {
      ...(filter.campusId ? { campusId: filter.campusId } : {}),
      ...(filter.campusIds?.length
        ? { $or: filter.campusIds.map((campusId) => ({ campusId })) }
        : {}),
      ...(filter.academicYearId ? { academicYearId: filter.academicYearId } : {}),
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.eventType ? { eventType: filter.eventType } : {}),
      ...(filter.mode ? { mode: filter.mode } : {}),
      ...(filter.classId ? { classIds: filter.classId } : {}),
      ...(filter.sectionOfferingIds
        ? { "papers.subjectOfferingId": { $in: filter.sectionOfferingIds } }
        : {}),
      ...(filter.dateTo ? { startDate: { $lte: filter.dateTo } } : {}),
      ...(filter.dateFrom ? { endDate: { $gte: filter.dateFrom } } : {}),
      ...(filter.search
        ? { name: { $regex: filter.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } }
        : {}),
    };
    const { items, total } = await this.store.listPage("examination_events", tenantId, query, {
      sort: { startDate: -1, updatedAt: -1, _id: 1 },
      skip: (filter.page - 1) * filter.pageSize,
      limit: filter.pageSize,
    });
    return {
      items: items.map(fromDocument),
      page: filter.page,
      pageSize: filter.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / filter.pageSize)),
    };
  }

  async get(tenantId: string, id: string) {
    const row = await this.store.get("examination_events", tenantId, id);
    return row ? fromDocument(row) : null;
  }

  async save(record: ExaminationEventRecord, expectedVersion?: number) {
    const current = await this.store.get("examination_events", record.tenantId, record.id);
    if (!current) {
      if (expectedVersion !== undefined)
        throw new ConflictError("examination event changed before it could be saved");
      return fromDocument(
        await this.store.insert("examination_events", record.tenantId, toDocument(record)),
      );
    }
    if (expectedVersion !== Number(current.version))
      throw new ConflictError("examination event version is stale; reload and try again");
    const saved = await this.store.replace(
      "examination_events",
      record.tenantId,
      record.id,
      Number(current.version),
      toDocument(record),
    );
    if (!saved) throw new ConflictError("examination event was changed by another user");
    return fromDocument(saved);
  }

  delete(tenantId: string, id: string, expectedVersion: number) {
    return this.store.delete("examination_events", tenantId, id, expectedVersion);
  }
}

let singleton: ExaminationRepository | undefined;
export function examinationRepository() {
  return (singleton ??= new PlanningExaminationRepository());
}
