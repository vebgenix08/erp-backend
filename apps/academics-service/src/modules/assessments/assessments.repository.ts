import { ConflictError } from "@school-erp/errors";
import {
  planningStore,
  type PlanningDocument,
  type PlanningStore,
} from "../planning-store/planning-store.repository";
import type {
  AssessmentDefinitionPage,
  AssessmentDeliveryMode,
  AssessmentKind,
  AssessmentDefinitionRecord,
  AssessmentDefinitionStatus,
  MarksSheetRecord,
} from "./assessments.model";

export interface AssessmentDefinitionPageFilter {
  academicYearId: string;
  campusId?: string;
  classId?: string;
  status?: AssessmentDefinitionStatus;
  assessmentKind?: AssessmentKind;
  deliveryMode?: AssessmentDeliveryMode;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  page: number;
  pageSize: number;
}

const toDocument = <RecordType extends { id: string; tenantId: string }>(
  record: RecordType,
): PlanningDocument =>
  ({
    ...structuredClone(record),
    _id: record.id,
  }) as PlanningDocument;

const fromDocument = <RecordType>(document: PlanningDocument): RecordType => {
  const { _id: _ignored, ...record } = document;
  return structuredClone(record) as RecordType;
};

export interface AssessmentRepository {
  listDefinitions(tenantId: string, academicYearId: string): Promise<AssessmentDefinitionRecord[]>;
  listDefinitionPage(
    tenantId: string,
    filter: AssessmentDefinitionPageFilter,
  ): Promise<AssessmentDefinitionPage>;
  getDefinition(tenantId: string, id: string): Promise<AssessmentDefinitionRecord | null>;
  saveDefinition(
    record: AssessmentDefinitionRecord,
    expectedVersion?: number,
  ): Promise<AssessmentDefinitionRecord>;
  deleteDefinition(tenantId: string, id: string, expectedVersion: number): Promise<boolean>;
  findSheet(
    tenantId: string,
    employeeId: string,
    assessmentId: string,
    subjectOfferingId: string,
  ): Promise<MarksSheetRecord | null>;
  getSheet(tenantId: string, id: string): Promise<MarksSheetRecord | null>;
  saveSheet(record: MarksSheetRecord, expectedVersion?: number): Promise<MarksSheetRecord>;
  listSheets(
    tenantId: string,
    employeeId: string,
    academicYearId: string,
  ): Promise<MarksSheetRecord[]>;
  listSheetsForAcademicYear(tenantId: string, academicYearId: string): Promise<MarksSheetRecord[]>;
}

export class PlanningAssessmentRepository implements AssessmentRepository {
  constructor(private readonly store: PlanningStore = planningStore()) {}

  async listDefinitions(tenantId: string, academicYearId: string) {
    const rows = await this.store.list("assessment_definitions", tenantId, { academicYearId });
    return rows
      .map((row) => fromDocument<AssessmentDefinitionRecord>(row))
      .sort(
        (left, right) =>
          left.sequence - right.sequence || left.assessmentDate.localeCompare(right.assessmentDate),
      );
  }

  async listDefinitionPage(tenantId: string, filter: AssessmentDefinitionPageFilter) {
    const query: Record<string, unknown> = {
      academicYearId: filter.academicYearId,
      ...(filter.campusId ? { campusId: filter.campusId } : {}),
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.assessmentKind ? { assessmentKind: filter.assessmentKind } : {}),
      ...(filter.deliveryMode ? { deliveryMode: filter.deliveryMode } : {}),
      ...(filter.dateFrom || filter.dateTo
        ? {
            assessmentDate: {
              ...(filter.dateFrom ? { $gte: filter.dateFrom } : {}),
              ...(filter.dateTo ? { $lte: filter.dateTo } : {}),
            },
          }
        : {}),
      ...(filter.classId
        ? { $or: [{ classId: filter.classId }, { classId: { $exists: false } }] }
        : {}),
      ...(filter.search
        ? { name: { $regex: filter.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } }
        : {}),
    };
    const { items, total } = await this.store.listPage("assessment_definitions", tenantId, query, {
      sort: { sequence: 1, assessmentDate: 1, _id: 1 },
      skip: (filter.page - 1) * filter.pageSize,
      limit: filter.pageSize,
    });
    return {
      items: items.map((row) => fromDocument<AssessmentDefinitionRecord>(row)),
      page: filter.page,
      pageSize: filter.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / filter.pageSize)),
    };
  }

  async getDefinition(tenantId: string, id: string) {
    const row = await this.store.get("assessment_definitions", tenantId, id);
    return row ? fromDocument<AssessmentDefinitionRecord>(row) : null;
  }

  async saveDefinition(record: AssessmentDefinitionRecord, expectedVersion?: number) {
    return this.save("assessment_definitions", record, expectedVersion, "assessment definition");
  }

  async deleteDefinition(tenantId: string, id: string, expectedVersion: number) {
    return this.store.delete("assessment_definitions", tenantId, id, expectedVersion);
  }

  async findSheet(
    tenantId: string,
    employeeId: string,
    assessmentId: string,
    subjectOfferingId: string,
  ) {
    const rows = await this.store.list("marks_sheets", tenantId, {
      employeeId,
      assessmentId,
      subjectOfferingId,
    });
    return rows[0] ? fromDocument<MarksSheetRecord>(rows[0]) : null;
  }

  async saveSheet(record: MarksSheetRecord, expectedVersion?: number) {
    return this.save("marks_sheets", record, expectedVersion, "marks sheet");
  }

  async getSheet(tenantId: string, id: string) {
    const row = await this.store.get("marks_sheets", tenantId, id);
    return row ? fromDocument<MarksSheetRecord>(row) : null;
  }

  async listSheets(tenantId: string, employeeId: string, academicYearId: string) {
    const rows = await this.store.list("marks_sheets", tenantId, {
      employeeId,
      academicYearId,
    });
    return rows
      .map((row) => fromDocument<MarksSheetRecord>(row))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  async listSheetsForAcademicYear(tenantId: string, academicYearId: string) {
    const rows = await this.store.list("marks_sheets", tenantId, { academicYearId });
    return rows
      .map((row) => fromDocument<MarksSheetRecord>(row))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  private async save<RecordType extends { id: string; tenantId: string; version: number }>(
    collection: "assessment_definitions" | "marks_sheets",
    record: RecordType,
    expectedVersion: number | undefined,
    label: string,
  ): Promise<RecordType> {
    const current = await this.store.get(collection, record.tenantId, record.id);
    if (!current) {
      if (expectedVersion !== undefined) throw new ConflictError(`${label} version is stale`);
      return fromDocument(await this.store.insert(collection, record.tenantId, toDocument(record)));
    }
    const currentVersion = Number(current.version);
    if (expectedVersion !== undefined && currentVersion !== expectedVersion) {
      throw new ConflictError(`${label} version is stale`);
    }
    const saved = await this.store.replace(
      collection,
      record.tenantId,
      record.id,
      currentVersion,
      toDocument(record),
    );
    if (!saved) throw new ConflictError(`${label} was changed by another user`);
    return fromDocument(saved);
  }
}

let singleton: AssessmentRepository | undefined;
export function assessmentRepository() {
  return (singleton ??= new PlanningAssessmentRepository());
}
