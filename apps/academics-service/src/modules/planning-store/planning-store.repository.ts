import {
  createMongoCollectionAdapter,
  getCollection,
  type CollectionAdapter,
  type MongoEnvLike,
} from "@school-erp/mongodb";

export const planningCollections = [
  "identity_employees",
  "settings_campuses",
  "settings_academic_years",
  "academics_programs",
  "degree_backlogs",
  "degree_batches",
  "subject_catalogue",
  "curriculum_subjects",
  "subject_components",
  "academic_year_subject_plans",
  "academics_classes",
  "academics_sections",
  "section_subject_exceptions",
  "subject_choice_groups",
  "student_subject_choices",
  "teaching_groups",
  "teaching_group_memberships",
  "subject_batches",
  "subject_batch_memberships",
  "subject_offerings",
  "parallel_timetable_blocks",
  "employee_campus_assignments",
  "teacher_subject_eligibility",
  "teaching_assignments_v2",
  "academic_responsibilities",
  "teacher_availability",
  "teacher_workload_policies",
  "rooms",
  "campus_travel_rules",
  "timetable_period_sets",
  "timetable_period_slots",
  "timetable_versions",
  "timetable_entries",
  "timetable_constraints",
  "timetable_validation_runs",
  "timetable_conflicts",
  "timetable_day_patterns",
  "timetable_temporary_overrides",
  "timetable_generation_runs",
  "attendance_sessions",
  "assessment_definitions",
  "examination_events",
  "examination_schemes",
  "examination_rosters",
  "examination_candidates",
  "examination_logistics",
  "examination_seats",
  "examination_attendance",
  "examination_marks",
  "examination_mark_sheets",
  "examination_results",
  "examination_result_runs",
  "examination_approvals",
  "examination_correction_cases",
  "marks_sheets",
  "teacher_resources",
  "teacher_coursework",
  "coursework_submissions",
  "daily_student_updates",
] as const;
export type PlanningCollection = (typeof planningCollections)[number];
export interface PlanningDocument {
  _id: string;
  id: string;
  tenantId: string;
  [key: string]: unknown;
}

interface PlanningPageOptions {
  sort?: Record<string, 1 | -1>;
  skip: number;
  limit: number;
}

export interface PlanningStore {
  listTimetableSummary?(
    collection: "timetable_versions" | "timetable_entries",
    tenantId: string,
    filter: Record<string, unknown>,
  ): Promise<PlanningDocument[]>;
  list(
    collection: PlanningCollection,
    tenantId: string,
    filter?: Record<string, unknown>,
  ): Promise<PlanningDocument[]>;
  listPage(
    collection: PlanningCollection,
    tenantId: string,
    filter: Record<string, unknown>,
    options: PlanningPageOptions,
  ): Promise<{ items: PlanningDocument[]; total: number }>;
  get(
    collection: PlanningCollection,
    tenantId: string,
    id: string,
  ): Promise<PlanningDocument | null>;
  insert(
    collection: PlanningCollection,
    tenantId: string,
    document: PlanningDocument,
  ): Promise<PlanningDocument>;
  insertMany(
    collection: PlanningCollection,
    tenantId: string,
    documents: PlanningDocument[],
  ): Promise<PlanningDocument[]>;
  replace(
    collection: PlanningCollection,
    tenantId: string,
    id: string,
    expectedVersion: number,
    document: PlanningDocument,
  ): Promise<PlanningDocument | null>;
  delete(
    collection: PlanningCollection,
    tenantId: string,
    id: string,
    expectedVersion: number,
  ): Promise<boolean>;
}

function matchesInMemoryFilter(document: PlanningDocument, filter: Record<string, unknown>) {
  if (
    Array.isArray(filter.$or) &&
    !filter.$or.some(
      (condition) =>
        condition &&
        typeof condition === "object" &&
        !Array.isArray(condition) &&
        matchesInMemoryFilter(document, condition as Record<string, unknown>),
    )
  )
    return false;
  return Object.entries(filter).every(([key, expected]) => {
    if (key === "$or") return true;
    const actual = key.split(".").reduce<unknown>((value, part) => {
      if (Array.isArray(value))
        return value.map((item) =>
          item && typeof item === "object" ? (item as Record<string, unknown>)[part] : undefined,
        );
      return value && typeof value === "object"
        ? (value as Record<string, unknown>)[part]
        : undefined;
    }, document);
    if (expected && typeof expected === "object" && !Array.isArray(expected)) {
      const range = expected as {
        $gte?: unknown;
        $lte?: unknown;
        $in?: unknown[];
        $exists?: unknown;
        $regex?: unknown;
        $options?: unknown;
      };
      if (Array.isArray(range.$in)) {
        const matches = Array.isArray(actual)
          ? actual.some((item) => range.$in?.includes(item))
          : range.$in.includes(actual);
        if (!matches) return false;
      }
      if (range.$gte !== undefined && String(actual ?? "") < String(range.$gte)) return false;
      if (range.$lte !== undefined && String(actual ?? "") > String(range.$lte)) return false;
      if (range.$exists !== undefined && (actual !== undefined) !== Boolean(range.$exists))
        return false;
      if (range.$regex !== undefined) {
        if (typeof actual !== "string") return false;
        if (!new RegExp(String(range.$regex), String(range.$options ?? "")).test(actual))
          return false;
      }
      return true;
    }
    if (Array.isArray(actual)) return actual.includes(expected);
    return actual === expected;
  });
}

export class InMemoryPlanningStore implements PlanningStore {
  private readonly collections = new Map<PlanningCollection, Map<string, PlanningDocument>>();
  private collection(name: PlanningCollection) {
    let value = this.collections.get(name);
    if (!value) {
      value = new Map();
      this.collections.set(name, value);
    }
    return value;
  }
  private assertUniqueExaminationSlots(document: PlanningDocument, excludingId?: string) {
    const slots = new Set(
      Array.isArray(document.reservationSlots)
        ? document.reservationSlots.filter((slot): slot is string => typeof slot === "string")
        : [],
    );
    if (!slots.size) return;
    for (const existing of this.collection("examination_logistics").values()) {
      if (
        existing.id === excludingId ||
        existing.tenantId !== document.tenantId ||
        existing.campusId !== document.campusId ||
        !Array.isArray(existing.reservationSlots)
      )
        continue;
      if (existing.reservationSlots.some((slot) => typeof slot === "string" && slots.has(slot)))
        throw new Error("duplicate examination room slot reservation");
    }
  }
  async list(
    collection: PlanningCollection,
    tenantId: string,
    filter: Record<string, unknown> = {},
  ) {
    return [...this.collection(collection).values()]
      .filter(
        (document) => document.tenantId === tenantId && matchesInMemoryFilter(document, filter),
      )
      .map((document) => structuredClone(document));
  }
  async listPage(
    collection: PlanningCollection,
    tenantId: string,
    filter: Record<string, unknown>,
    options: PlanningPageOptions,
  ) {
    const rows = (await this.list(collection, tenantId, filter)).sort((left, right) => {
      for (const [key, direction] of Object.entries(options.sort ?? {}) as Array<
        [string, 1 | -1]
      >) {
        const comparison = String(left[key] ?? "").localeCompare(String(right[key] ?? ""));
        if (comparison) return comparison * direction;
      }
      return 0;
    });
    return { items: rows.slice(options.skip, options.skip + options.limit), total: rows.length };
  }
  async get(collection: PlanningCollection, tenantId: string, id: string) {
    const document = this.collection(collection).get(id);
    return document?.tenantId === tenantId ? structuredClone(document) : null;
  }
  async insert(collection: PlanningCollection, tenantId: string, document: PlanningDocument) {
    if (document.tenantId !== tenantId) throw new Error("tenant mismatch");
    const documents = this.collection(collection);
    if (collection === "examination_logistics") {
      if (documents.has(document.id)) throw new Error("duplicate examination logistics record");
      this.assertUniqueExaminationSlots(document);
    }
    if (
      collection === "examination_attendance" ||
      collection === "examination_marks" ||
      collection === "examination_mark_sheets"
    ) {
      if (documents.has(document.id)) throw new Error(`duplicate ${collection} record`);
    }
    documents.set(document.id, structuredClone(document));
    return structuredClone(document);
  }
  async insertMany(
    collection: PlanningCollection,
    tenantId: string,
    documents: PlanningDocument[],
  ) {
    if (documents.some((document) => document.tenantId !== tenantId))
      throw new Error("tenant mismatch");
    return Promise.all(documents.map((document) => this.insert(collection, tenantId, document)));
  }
  async replace(
    collection: PlanningCollection,
    tenantId: string,
    id: string,
    expectedVersion: number,
    document: PlanningDocument,
  ) {
    const current = await this.get(collection, tenantId, id);
    if (!current || current.version !== expectedVersion) return null;
    if (collection === "examination_logistics") this.assertUniqueExaminationSlots(document, id);
    this.collection(collection).set(id, structuredClone(document));
    return structuredClone(document);
  }
  async delete(
    collection: PlanningCollection,
    tenantId: string,
    id: string,
    expectedVersion: number,
  ) {
    const current = await this.get(collection, tenantId, id);
    if (!current || current.version !== expectedVersion) return false;
    return this.collection(collection).delete(id);
  }
}

class MongoPlanningStore implements PlanningStore {
  private readonly adapters = new Map<
    PlanningCollection,
    Promise<CollectionAdapter<PlanningDocument>>
  >();
  constructor(private readonly runtime: MongoEnvLike) {}
  private adapter(name: PlanningCollection) {
    let adapter = this.adapters.get(name);
    if (!adapter) {
      adapter = (async () => {
        if (["identity_employees", "settings_campuses", "settings_academic_years"].includes(name)) {
          throw new Error(`${name} must be read through its owning service`);
        }
        const collection = await getCollection<PlanningDocument>(name, this.runtime);
        if (name === "degree_batches") {
          await collection.createIndex(
            { tenantId: 1, programId: 1, admissionYear: 1 },
            { unique: true },
          );
          await collection.createIndex(
            { tenantId: 1, programId: 1, placementKeys: 1 },
            { unique: true },
          );
        }
        if (name === "assessment_definitions") {
          await Promise.all([
            collection.createIndex({
              tenantId: 1,
              academicYearId: 1,
              campusId: 1,
              status: 1,
              sequence: 1,
              assessmentDate: 1,
            }),
            collection.createIndex({
              tenantId: 1,
              academicYearId: 1,
              campusId: 1,
              classId: 1,
              sequence: 1,
              assessmentDate: 1,
            }),
            collection.createIndex({
              tenantId: 1,
              academicYearId: 1,
              campusId: 1,
              assessmentKind: 1,
              deliveryMode: 1,
              assessmentDate: 1,
            }),
          ]);
        }
        if (name === "attendance_sessions") {
          await Promise.all([
            collection.createIndex({
              tenantId: 1,
              employeeId: 1,
              academicYearId: 1,
              date: 1,
              lessonId: 1,
            }),
            collection.createIndex({
              tenantId: 1,
              campusId: 1,
              academicYearId: 1,
              status: 1,
              "students.studentId": 1,
              date: -1,
            }),
          ]);
        }
        if (name === "teacher_resources") {
          await collection.createIndex({
            tenantId: 1,
            campusId: 1,
            academicYearId: 1,
            sectionId: 1,
            status: 1,
            updatedAt: -1,
          });
          await collection.createIndex({
            tenantId: 1,
            subjectOfferingId: 1,
            status: 1,
            updatedAt: -1,
          });
        }
        if (name === "daily_student_updates") {
          await collection.createIndex({
            tenantId: 1,
            campusId: 1,
            academicYearId: 1,
            sectionId: 1,
            status: 1,
            updateDate: -1,
          });
          await collection.createIndex({
            tenantId: 1,
            subjectOfferingId: 1,
            status: 1,
            updateDate: -1,
          });
        }
        if (name === "examination_events") {
          await Promise.all([
            collection.createIndex(
              {
                tenantId: 1,
                campusId: 1,
                academicYearId: 1,
                nameKey: 1,
              },
              { unique: true },
            ),
            collection.createIndex({
              tenantId: 1,
              campusId: 1,
              academicYearId: 1,
              status: 1,
              startDate: 1,
            }),
          ]);
        }
        if (name === "examination_schemes") {
          await Promise.all([
            collection.createIndex(
              { tenantId: 1, campusId: 1, academicYearId: 1, nameKey: 1 },
              { unique: true },
            ),
            collection.createIndex({ tenantId: 1, campusId: 1, academicYearId: 1, status: 1 }),
            collection.createIndex({ tenantId: 1, programId: 1, status: 1 }),
          ]);
        }
        if (name === "examination_rosters") {
          await collection.createIndex({ tenantId: 1, eventId: 1 }, { unique: true });
        }
        if (name === "examination_candidates") {
          await Promise.all([
            collection.createIndex({ tenantId: 1, eventId: 1, enrollmentId: 1 }, { unique: true }),
            collection.createIndex({
              tenantId: 1,
              eventId: 1,
              status: 1,
              classId: 1,
              rollNumber: 1,
              admissionNumber: 1,
            }),
          ]);
        }
        if (name === "examination_logistics") {
          await Promise.all([
            collection.createIndex({ tenantId: 1, eventId: 1, paperId: 1 }, { unique: true }),
            collection.createIndex({ tenantId: 1, campusId: 1, eventId: 1, paperId: 1 }),
            collection.createIndex({ tenantId: 1, evaluatorEmployeeIds: 1, updatedAt: -1 }),
            collection.createIndex(
              { tenantId: 1, campusId: 1, reservationSlots: 1 },
              { unique: true },
            ),
          ]);
        }
        if (name === "examination_seats") {
          await Promise.all([
            collection.createIndex(
              { tenantId: 1, eventId: 1, paperId: 1, generation: 1, candidateId: 1 },
              { unique: true },
            ),
            collection.createIndex({
              tenantId: 1,
              eventId: 1,
              paperId: 1,
              generation: 1,
              classId: 1,
              seatLabel: 1,
            }),
          ]);
        }
        if (name === "examination_attendance") {
          await Promise.all([
            collection.createIndex(
              { tenantId: 1, eventId: 1, paperId: 1, candidateId: 1 },
              { unique: true },
            ),
            collection.createIndex({ tenantId: 1, eventId: 1, paperId: 1, status: 1 }),
          ]);
        }
        if (name === "examination_marks") {
          await Promise.all([
            collection.createIndex(
              { tenantId: 1, eventId: 1, paperId: 1, candidateId: 1 },
              { unique: true },
            ),
            collection.createIndex({ tenantId: 1, eventId: 1, paperId: 1, status: 1 }),
          ]);
        }
        if (name === "examination_mark_sheets") {
          await Promise.all([
            collection.createIndex({ tenantId: 1, eventId: 1, paperId: 1 }, { unique: true }),
            collection.createIndex({ tenantId: 1, campusId: 1, status: 1, updatedAt: -1 }),
          ]);
        }
        if (name === "examination_results") {
          await collection.createIndex({ tenantId: 1, studentId: 1, runId: 1 });
          await collection.createIndex(
            { tenantId: 1, eventId: 1, resultVersion: 1, candidateId: 1 },
            { unique: true },
          );
        }
        if (name === "examination_result_runs") {
          await Promise.all([
            collection.createIndex({ tenantId: 1, eventId: 1, resultVersion: 1 }, { unique: true }),
            collection.createIndex({ tenantId: 1, campusId: 1, status: 1, updatedAt: -1 }),
          ]);
        }
        if (name === "examination_approvals") {
          await Promise.all([
            collection.createIndex(
              { tenantId: 1, eventId: 1, resultVersion: 1, sequence: 1 },
              { unique: true },
            ),
            collection.createIndex({ tenantId: 1, eventId: 1, resultVersion: 1, status: 1 }),
          ]);
        }
        if (name === "examination_correction_cases") {
          await Promise.all([
            collection.createIndex({ tenantId: 1, eventId: 1, status: 1, requestedAt: -1 }),
            collection.createIndex({ tenantId: 1, markId: 1, status: 1 }),
          ]);
        }
        return createMongoCollectionAdapter(collection);
      })();
      this.adapters.set(name, adapter);
      void adapter.catch(() => {
        if (this.adapters.get(name) === adapter) this.adapters.delete(name);
      });
    }
    return adapter;
  }
  // Workload never uses generation metadata, audit history or room allocations.
  async listTimetableSummary(
    collection: "timetable_versions" | "timetable_entries",
    tenantId: string,
    filter: Record<string, unknown>,
  ) {
    const fields =
      collection === "timetable_versions"
        ? [
            "name",
            "campusId",
            "scopeType",
            "programId",
            "academicLevelId",
            "sectionId",
            "versionNumber",
            "updatedAt",
          ]
        : [
            "timetableVersionId",
            "teachingAssignmentIds",
            "sourceTimetableEntryId",
            "timetableEntryId",
            "subjectOfferingId",
            "periodSlotIds",
            "sectionId",
            "subjectBatchId",
            "teachingGroupId",
            "entryType",
            "dayOfWeek",
          ];
    const projection = Object.fromEntries(
      ["id", "tenantId", "status", ...fields].map((field) => [field, 1]),
    );
    const rows = await getCollection<PlanningDocument>(collection, this.runtime);
    return rows
      .find({ ...filter, tenantId }, { projection })
      .sort({ updatedAt: -1 })
      .toArray();
  }
  async list(
    collection: PlanningCollection,
    tenantId: string,
    filter: Record<string, unknown> = {},
  ) {
    return await (
      await this.adapter(collection)
    ).findMany({ tenantId, ...filter }, { sort: { updatedAt: -1 } });
  }
  async listPage(
    collection: PlanningCollection,
    tenantId: string,
    filter: Record<string, unknown>,
    options: PlanningPageOptions,
  ) {
    const adapter = await this.adapter(collection);
    const query = { tenantId, ...filter } as Parameters<typeof adapter.findMany>[0];
    const [items, total] = await Promise.all([
      adapter.findMany(query, options),
      adapter.count(query),
    ]);
    return { items, total };
  }
  async get(collection: PlanningCollection, tenantId: string, id: string) {
    return await (await this.adapter(collection)).findOne({ tenantId, _id: id });
  }
  async insert(collection: PlanningCollection, tenantId: string, document: PlanningDocument) {
    if (document.tenantId !== tenantId) throw new Error("tenant mismatch");
    return await (await this.adapter(collection)).insertOne(document);
  }
  async insertMany(
    collection: PlanningCollection,
    tenantId: string,
    documents: PlanningDocument[],
  ) {
    if (documents.some((document) => document.tenantId !== tenantId))
      throw new Error("tenant mismatch");
    const adapter = await this.adapter(collection);
    return await Promise.all(documents.map((document) => adapter.insertOne(document)));
  }
  async replace(
    collection: PlanningCollection,
    tenantId: string,
    id: string,
    expectedVersion: number,
    document: PlanningDocument,
  ) {
    return await (
      await this.adapter(collection)
    ).replaceOne({ tenantId, _id: id, version: expectedVersion }, document);
  }
  async delete(
    collection: PlanningCollection,
    tenantId: string,
    id: string,
    expectedVersion: number,
  ) {
    return await (
      await this.adapter(collection)
    ).deleteOne({ tenantId, _id: id, version: expectedVersion });
  }
}
const env = (): MongoEnvLike =>
  (globalThis as unknown as { process?: { env?: MongoEnvLike } }).process?.env ?? {};
let singleton: PlanningStore | undefined;
export function planningStore(runtime: MongoEnvLike = env()): PlanningStore {
  if (singleton) return singleton;
  singleton =
    !runtime.MONGODB_URI &&
    !runtime.MONGODB_URI_DEV &&
    !runtime.MONGODB_URI_PROD &&
    !runtime.MONGODB_URI_TEST
      ? new InMemoryPlanningStore()
      : new MongoPlanningStore(runtime);
  return singleton;
}
