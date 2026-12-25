import test from "node:test";
import assert from "node:assert/strict";
import type { RequestContext } from "@school-erp/api";
import { ConflictError, ForbiddenError, ValidationError } from "@school-erp/errors";
import {
  InMemoryPlanningStore,
  type PlanningCollection,
  type PlanningStore,
} from "../../planning-store/planning-store.repository";
import type { PlanningReferenceReader } from "../../planning-store/planning-reference.repository";
import { PlanningExaminationRepository } from "../examinations.repository";
import type { ExaminationEventRecord } from "../examinations.model";
import {
  generateExaminationSeating,
  getExaminationLogisticsWorkspace,
  saveExaminationLogistics,
} from "../examination-logistics.service";

const tenantId = "tenant-exam-logistics";
const campusId = "campus-exam-logistics";
const eventId = "event-final-exam";
const paperId = "paper-mathematics";
const now = () => new Date("2026-11-23T10:00:00.000Z");
const employees = [
  {
    id: "teacher-ada",
    fullName: "Ada Raman",
    employeeCode: "EMP-00421",
    staffCategory: "TEACHING",
    staffType: "LECTURER",
    campusIds: [campusId],
    status: "ACTIVE",
  },
  {
    id: "teacher-bharat",
    fullName: "Bharat Iyer",
    employeeCode: "EMP-00422",
    staffCategory: "TEACHING",
    staffType: "TEACHER",
    campusIds: [campusId],
    status: "ACTIVE",
  },
  {
    id: "campus-coordinator",
    fullName: "Charu Desai",
    employeeCode: "EMP-00423",
    staffCategory: "NON_TEACHING",
    staffType: "ADMIN_STAFF",
    campusIds: [campusId],
    status: "ACTIVE",
  },
  {
    id: "teacher-elsewhere",
    fullName: "Dev Shah",
    employeeCode: "EMP-00424",
    staffCategory: "TEACHING",
    staffType: "TEACHER",
    campusIds: ["campus-other"],
    status: "ACTIVE",
  },
];

function context(role = "TENANT_ADMIN", permissions: string[] = []): RequestContext {
  return {
    requestId: "exam-logistics-test",
    path: "graphql:examinationLogisticsWorkspace",
    method: "POST",
    headers: {},
    query: {},
    body: {},
    params: {},
    tenantContext: { tenantId, source: "jwt-claims", resolvedAt: now() },
    authContext: {
      source: "jwt-claims",
      authenticatedAt: now(),
      user: {
        id: `user-${role}`,
        role,
        source: "jwt-claims",
        permissions: permissions as never,
        scopes:
          role === "TENANT_ADMIN"
            ? []
            : [
                {
                  assignmentId: "campus-assignment",
                  roleId: "exam-role",
                  roleCode: role,
                  scope: { scopeType: "CAMPUS", campusIds: [campusId] },
                },
              ],
      },
    },
  } as RequestContext;
}

function candidate(id: string, rollNumber: string, candidateEventId = eventId) {
  const record = {
    id: `exam_candidate_${candidateEventId}_${id}`,
    tenantId,
    eventId: candidateEventId,
    rosterId: `exam_roster_${candidateEventId}`,
    enrollmentId: `enrollment-${id}`,
    studentId: id,
    campusId,
    academicYearId: "academic-year-2026",
    programId: "program-degree",
    classId: "class-semester-1",
    sectionId: "section-a",
    studentName: `Candidate ${id}`,
    admissionNumber: `ADM/26-27/${id}`,
    registrationNumber: `REG/26-27/${id}`,
    rollNumber,
    status: "ACTIVE",
    version: 1,
    history: [],
    createdAt: now().toISOString(),
    updatedAt: now().toISOString(),
  };
  return { ...record, _id: record.id };
}

function event(overrides: Partial<ExaminationEventRecord> = {}): ExaminationEventRecord {
  return {
    id: eventId,
    tenantId,
    campusId,
    academicYearId: "academic-year-2026",
    programIds: ["program-degree"],
    classIds: ["class-semester-1"],
    name: "Semester 1 Final Examination",
    nameKey: "semester 1 final examination",
    eventType: "UNIVERSITY",
    mode: "ON_CAMPUS",
    examinationSchemeId: "scheme-degree",
    startDate: "2026-11-24",
    endDate: "2026-11-24",
    papers: [
      {
        id: paperId,
        subjectOfferingId: "offering-mathematics",
        examDate: "2026-11-24",
        startTime: "09:00",
        durationMinutes: 120,
        maximumMarks: 100,
        passingMarks: 35,
      },
    ],
    status: "VALIDATED",
    version: 3,
    history: [],
    createdBy: "exam-admin",
    createdAt: now().toISOString(),
    updatedBy: "exam-admin",
    updatedAt: now().toISOString(),
    ...overrides,
  };
}

async function fixture() {
  const store = new InMemoryPlanningStore();
  const events = new PlanningExaminationRepository(store);
  const exam = event();
  await events.save(exam);
  await store.insert("subject_offerings", tenantId, {
    _id: "offering-mathematics",
    id: "offering-mathematics",
    tenantId,
    campusId,
    academicYearId: exam.academicYearId,
    targetType: "SECTION",
    sectionId: "section-a",
    status: "ACTIVE",
  });
  await store.insert("examination_rosters", tenantId, {
    _id: `exam_roster_${eventId}`,
    id: `exam_roster_${eventId}`,
    tenantId,
    eventId,
    campusId,
    academicYearId: exam.academicYearId,
    status: "FROZEN",
    version: 1,
    candidateCount: 3,
  });
  const candidateRows: Array<[string, string]> = [
    ["student-b", "02"],
    ["student-a", "01"],
    ["student-c", "03"],
  ];
  for (const [id, roll] of candidateRows)
    await store.insert("examination_candidates", tenantId, candidate(id, roll));
  const roomRows: Array<[string, string, number]> = [
    ["room-a", "R-A", 2],
    ["room-b", "R-B", 2],
  ];
  for (const [id, code, capacity] of roomRows)
    await store.insert("rooms", tenantId, {
      _id: id,
      id,
      tenantId,
      campusId,
      code,
      name: `Examination Room ${code}`,
      roomType: "EXAMINATION_HALL",
      capacity,
      status: "ACTIVE",
    });
  await store.insert("rooms", tenantId, {
    _id: "room-c",
    id: "room-c",
    tenantId,
    campusId,
    code: "R-C",
    name: "Examination Room R-C",
    roomType: "EXAMINATION_HALL",
    capacity: 4,
    status: "ACTIVE",
  });
  const references = {
    async getEmployees(_tenant: string, ids: string[]) {
      return employees.filter((employee) => ids.includes(employee.id)) as never;
    },
    async getEmployee(_tenant: string, id: string) {
      const employee = employees.find((item) => item.id === id);
      if (!employee) throw new Error("employee was not found");
      return employee as never;
    },
    async listActiveCampusEmployees(
      _tenant: string,
      selectedCampus: string,
      input: {
        page: number;
        pageSize: number;
        search?: string;
        staffCategory?: "TEACHING" | "NON_TEACHING";
      },
    ) {
      const selected = employees.filter(
        (employee) =>
          employee.status === "ACTIVE" &&
          employee.campusIds.includes(selectedCampus) &&
          (!input.staffCategory || employee.staffCategory === input.staffCategory) &&
          (!input.search || employee.fullName.toLowerCase().includes(input.search.toLowerCase())),
      );
      const start = (input.page - 1) * input.pageSize;
      return {
        items: selected.slice(start, start + input.pageSize) as never,
        page: input.page,
        pageSize: input.pageSize,
        total: selected.length,
        totalPages: Math.max(1, Math.ceil(selected.length / input.pageSize)),
      };
    },
  } as unknown as PlanningReferenceReader;
  return { store, events, exam, references };
}

test("lists only active campus rooms and counts the frozen candidate roster", async () => {
  const dependencies = await fixture();
  const workspace = await getExaminationLogisticsWorkspace(
    { eventId, paperId, page: 1, pageSize: 2 },
    context(),
    dependencies,
  );
  assert.equal(workspace.activeCandidateCount, 3);
  assert.equal(workspace.rooms.length, 3);
  assert.equal(workspace.seatingCurrent, false);
  assert.equal(workspace.seats.total, 0);
  const staffedWorkspace = await getExaminationLogisticsWorkspace(
    { eventId, paperId, includeStaff: true, staffPage: 1, staffPageSize: 2 },
    context(),
    dependencies,
  );
  assert.equal(staffedWorkspace.availableStaff.total, 3);
  assert.deepEqual(
    staffedWorkspace.availableStaff.items.map(({ fullName }) => fullName),
    ["Ada Raman", "Bharat Iyer"],
  );
  assert.equal(staffedWorkspace.availableEvaluators.total, 2);
  assert.deepEqual(
    staffedWorkspace.availableEvaluators.items.map(({ fullName }) => fullName),
    ["Ada Raman", "Bharat Iyer"],
  );
});

test("assigns campus staff by duty and prevents overlapping examination duty conflicts", async () => {
  const dependencies = await fixture();
  const plan = await saveExaminationLogistics(
    {
      eventId,
      paperId,
      roomIds: ["room-a", "room-b"],
      invigilatorEmployeeIds: ["campus-coordinator"],
      evaluatorEmployeeIds: ["teacher-ada"],
    },
    context(),
    dependencies,
  );
  assert.deepEqual(plan.invigilatorEmployeeIds, ["campus-coordinator"]);
  assert.deepEqual(plan.evaluatorEmployeeIds, ["teacher-ada"]);

  await assert.rejects(
    saveExaminationLogistics(
      {
        eventId,
        paperId,
        roomIds: ["room-a", "room-b"],
        expectedVersion: plan.version,
        invigilatorEmployeeIds: [],
        evaluatorEmployeeIds: ["campus-coordinator"],
      },
      context(),
      dependencies,
    ),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) => /evaluators must be teaching staff/.test(field.message)),
  );
  await assert.rejects(
    saveExaminationLogistics(
      {
        eventId,
        paperId,
        roomIds: ["room-a", "room-b"],
        expectedVersion: plan.version,
        invigilatorEmployeeIds: ["teacher-elsewhere"],
        evaluatorEmployeeIds: [],
      },
      context(),
      dependencies,
    ),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) => /active at this examination campus/.test(field.message)),
  );

  const secondEvent = event({
    id: "event-language-exam",
    name: "Language Studies Examination",
    nameKey: "language studies examination",
    papers: [
      {
        id: "paper-language",
        subjectOfferingId: "offering-language",
        examDate: "2026-11-24",
        startTime: "10:30",
        durationMinutes: 90,
        maximumMarks: 100,
        passingMarks: 35,
      },
    ],
  });
  const secondRosterId = `exam_roster_${secondEvent.id}`;
  await dependencies.store.insert("subject_offerings", tenantId, {
    _id: "offering-language",
    id: "offering-language",
    tenantId,
    campusId,
    academicYearId: secondEvent.academicYearId,
    targetType: "SECTION",
    sectionId: "section-a",
    status: "ACTIVE",
  });
  await dependencies.store.insert("examination_rosters", tenantId, {
    _id: secondRosterId,
    id: secondRosterId,
    tenantId,
    eventId: secondEvent.id,
    campusId,
    academicYearId: secondEvent.academicYearId,
    status: "FROZEN",
    version: 1,
    candidateCount: 1,
  });
  await dependencies.store.insert(
    "examination_candidates",
    tenantId,
    candidate("student-language", "01", secondEvent.id),
  );
  await dependencies.events.save(secondEvent);
  await assert.rejects(
    saveExaminationLogistics(
      {
        eventId: secondEvent.id,
        paperId: "paper-language",
        roomIds: ["room-c"],
        invigilatorEmployeeIds: ["campus-coordinator"],
      },
      context(),
      dependencies,
    ),
    (error: unknown) =>
      error instanceof ConflictError && /already assigned to an overlapping/.test(error.message),
  );
});

test("room allocation rejects insufficient capacity and rooms from another campus", async () => {
  const dependencies = await fixture();
  await assert.rejects(
    saveExaminationLogistics({ eventId, paperId, roomIds: ["room-a"] }, context(), dependencies),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) => /3 seats are required/.test(field.message)),
  );
  await assert.rejects(
    saveExaminationLogistics(
      { eventId, paperId, roomIds: ["room-a", "room-foreign"] },
      context(),
      dependencies,
    ),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) =>
        /active and belong to the exam campus/.test(field.message),
      ),
  );
});

test("room allocation detects overlapping papers reserving the same campus room", async () => {
  const dependencies = await fixture();
  const secondPaperEvent = event({
    id: "event-second-exam",
    name: "Supplementary Examination",
    nameKey: "supplementary examination",
    papers: [
      {
        id: "paper-physics",
        subjectOfferingId: "offering-physics",
        examDate: "2026-11-24",
        startTime: "10:00",
        durationMinutes: 90,
        maximumMarks: 100,
        passingMarks: 35,
      },
    ],
  });
  const secondRosterId = `exam_roster_${secondPaperEvent.id}`;
  await dependencies.store.insert("subject_offerings", tenantId, {
    _id: "offering-physics",
    id: "offering-physics",
    tenantId,
    campusId,
    academicYearId: secondPaperEvent.academicYearId,
    targetType: "SECTION",
    sectionId: "section-a",
    status: "ACTIVE",
  });
  await dependencies.store.insert("examination_rosters", tenantId, {
    _id: secondRosterId,
    id: secondRosterId,
    tenantId,
    eventId: secondPaperEvent.id,
    campusId,
    academicYearId: secondPaperEvent.academicYearId,
    status: "FROZEN",
    version: 1,
    candidateCount: 1,
  });
  await dependencies.store.insert(
    "examination_candidates",
    tenantId,
    candidate("student-supplementary", "01", secondPaperEvent.id),
  );
  await dependencies.events.save(secondPaperEvent);
  await saveExaminationLogistics(
    { eventId: secondPaperEvent.id, paperId: "paper-physics", roomIds: ["room-a", "room-b"] },
    context(),
    dependencies,
  );
  await assert.rejects(
    saveExaminationLogistics(
      { eventId, paperId, roomIds: ["room-a", "room-b"] },
      context(),
      dependencies,
    ),
    (error: unknown) =>
      error instanceof ConflictError &&
      /overlapping paper in Supplementary Examination/.test(error.message),
  );
});

test("simultaneous overlapping room allocations are serialized by reservation claims", async () => {
  const dependencies = await fixture();
  const secondEvent = event({
    id: "event-concurrent-exam",
    name: "Concurrent Examination",
    nameKey: "concurrent examination",
    papers: [
      {
        id: "paper-concurrent",
        subjectOfferingId: "offering-physics",
        examDate: "2026-11-24",
        startTime: "09:30",
        durationMinutes: 90,
        maximumMarks: 100,
        passingMarks: 35,
      },
    ],
  });
  const secondRosterId = `exam_roster_${secondEvent.id}`;
  await dependencies.store.insert("subject_offerings", tenantId, {
    _id: "offering-physics",
    id: "offering-physics",
    tenantId,
    campusId,
    academicYearId: secondEvent.academicYearId,
    targetType: "SECTION",
    sectionId: "section-a",
    status: "ACTIVE",
  });
  await dependencies.store.insert("examination_rosters", tenantId, {
    _id: secondRosterId,
    id: secondRosterId,
    tenantId,
    eventId: secondEvent.id,
    campusId,
    academicYearId: secondEvent.academicYearId,
    status: "FROZEN",
    version: 1,
    candidateCount: 1,
  });
  await dependencies.store.insert(
    "examination_candidates",
    tenantId,
    candidate("student-concurrent", "01", secondEvent.id),
  );
  await dependencies.events.save(secondEvent);

  let releaseLogisticsReads: () => void = () => {};
  const logisticsReadsReady = new Promise<void>((resolve) => {
    releaseLogisticsReads = resolve;
  });
  let logisticsReadCount = 0;
  const synchronizedStore = new Proxy(dependencies.store, {
    get(target, property) {
      if (property === "list")
        return async (
          collection: PlanningCollection,
          scopedTenantId: string,
          filter?: Record<string, unknown>,
        ) => {
          const rows = await target.list(collection, scopedTenantId, filter);
          if (collection === "examination_logistics") {
            logisticsReadCount += 1;
            if (logisticsReadCount === 2) releaseLogisticsReads();
            await logisticsReadsReady;
          }
          return rows;
        };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as PlanningStore;
  const synchronizedDependencies = { ...dependencies, store: synchronizedStore };
  const outcomes = await Promise.allSettled([
    saveExaminationLogistics(
      { eventId, paperId, roomIds: ["room-a", "room-b"] },
      context(),
      synchronizedDependencies,
    ),
    saveExaminationLogistics(
      {
        eventId: secondEvent.id,
        paperId: "paper-concurrent",
        roomIds: ["room-a", "room-b"],
      },
      context(),
      synchronizedDependencies,
    ),
  ]);

  assert.equal(
    outcomes.filter((outcome) => outcome.status === "fulfilled").length,
    1,
    outcomes
      .map((outcome) =>
        outcome.status === "rejected" ? `rejected: ${String(outcome.reason)}` : "fulfilled",
      )
      .join("; "),
  );
  const rejected = outcomes.find((outcome) => outcome.status === "rejected");
  assert.equal(rejected?.status, "rejected");
  if (rejected?.status !== "rejected")
    throw new Error("overlapping allocation unexpectedly passed");
  assert.ok(rejected.reason instanceof ConflictError);
  const savedPlans = await dependencies.store.list("examination_logistics", tenantId);
  assert.equal(savedPlans.length, 1);
  const slots = savedPlans[0]?.reservationSlots;
  if (!Array.isArray(slots)) throw new Error("winning plan did not store its room slots");
  assert.equal(slots.length, savedPlans[0]?.eventId === eventId ? 240 : 180);
});

test("concurrent saves for one paper preserve the winning plan's reservation claims", async () => {
  const dependencies = await fixture();
  let releaseLogisticsReads: () => void = () => {};
  const logisticsReadsReady = new Promise<void>((resolve) => {
    releaseLogisticsReads = resolve;
  });
  let logisticsReadCount = 0;
  const synchronizedStore = new Proxy(dependencies.store, {
    get(target, property) {
      if (property === "list")
        return async (
          collection: PlanningCollection,
          scopedTenantId: string,
          filter?: Record<string, unknown>,
        ) => {
          const rows = await target.list(collection, scopedTenantId, filter);
          if (collection === "examination_logistics") {
            logisticsReadCount += 1;
            if (logisticsReadCount === 2) releaseLogisticsReads();
            await logisticsReadsReady;
          }
          return rows;
        };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as PlanningStore;
  const synchronizedDependencies = { ...dependencies, store: synchronizedStore };
  const input = { eventId, paperId, roomIds: ["room-a", "room-b"] };
  const outcomes = await Promise.allSettled([
    saveExaminationLogistics(input, context(), synchronizedDependencies),
    saveExaminationLogistics(input, context(), synchronizedDependencies),
  ]);

  assert.equal(
    outcomes.filter((outcome) => outcome.status === "fulfilled").length,
    1,
    outcomes
      .map((outcome) =>
        outcome.status === "rejected" ? `rejected: ${String(outcome.reason)}` : "fulfilled",
      )
      .join("; "),
  );
  const plan = await dependencies.store.get(
    "examination_logistics",
    tenantId,
    `exam_logistics_${eventId}_${paperId}`,
  );
  if (!plan) throw new Error("the winning room plan was not stored");
  const reservationSlots = plan.reservationSlots;
  if (!Array.isArray(reservationSlots)) throw new Error("room plan did not store its room slots");
  assert.equal(reservationSlots.length, 240);
});

test("generates deterministic capacity-bounded seating and pages only the active generation", async () => {
  const dependencies = await fixture();
  const plan = await saveExaminationLogistics(
    { eventId, paperId, roomIds: ["room-a", "room-b"] },
    context(),
    dependencies,
  );
  const generated = await generateExaminationSeating(
    { eventId, paperId, expectedVersion: plan.version },
    context(),
    { ...dependencies, makeGenerationId: () => "seat-generation-one" },
  );
  assert.equal(generated.candidateCount, 3);
  assert.equal(generated.rosterVersion, 1);
  const workspace = await getExaminationLogisticsWorkspace(
    { eventId, paperId, page: 1, pageSize: 2 },
    context(),
    dependencies,
  );
  assert.equal(workspace.seatingCurrent, true);
  assert.equal(workspace.seats.total, 3);
  assert.deepEqual(
    workspace.seats.items.map((seat) => [seat.studentId, seat.seatLabel]),
    [
      ["student-a", "R-A-001"],
      ["student-b", "R-A-002"],
    ],
  );
  const nextPage = await getExaminationLogisticsWorkspace(
    { eventId, paperId, page: 2, pageSize: 2 },
    context(),
    dependencies,
  );
  assert.deepEqual(
    nextPage.seats.items.map((seat) => seat.studentId),
    ["student-c"],
  );
});

test("does not treat seating as current after the roster changes", async () => {
  const dependencies = await fixture();
  const plan = await saveExaminationLogistics(
    { eventId, paperId, roomIds: ["room-a", "room-b"] },
    context(),
    dependencies,
  );
  await generateExaminationSeating({ eventId, paperId, expectedVersion: plan.version }, context(), {
    ...dependencies,
    makeGenerationId: () => "seat-generation-one",
  });
  const rosterId = `exam_roster_${eventId}`;
  await dependencies.store.replace("examination_rosters", tenantId, rosterId, 1, {
    _id: rosterId,
    id: rosterId,
    tenantId,
    eventId,
    campusId,
    academicYearId: "academic-year-2026",
    status: "AMENDED",
    version: 2,
    candidateCount: 2,
  });
  const workspace = await getExaminationLogisticsWorkspace(
    { eventId, paperId },
    context(),
    dependencies,
  );
  assert.equal(workspace.seatingCurrent, false);
  assert.equal(workspace.seats.total, 0);
});

test("requires examination read or manage permission within campus scope", async () => {
  const dependencies = await fixture();
  await assert.rejects(
    getExaminationLogisticsWorkspace({ eventId, paperId }, context("TEACHER"), dependencies),
    ForbiddenError,
  );
  await assert.rejects(
    saveExaminationLogistics(
      { eventId, paperId, roomIds: ["room-a", "room-b"] },
      context("TEACHER", ["academics.examination.read"]),
      dependencies,
    ),
    ForbiddenError,
  );
});

test("online exam staff can be assigned without booking a campus room", async () => {
  const deps = await fixture();
  await deps.events.save({ ...deps.exam, mode: "ONLINE", version: 4 }, deps.exam.version);
  const plan = await saveExaminationLogistics(
    {
      eventId,
      paperId,
      roomIds: [],
      invigilatorEmployeeIds: [],
      evaluatorEmployeeIds: ["teacher-ada"],
    },
    context(),
    deps,
  );
  assert.deepEqual(plan.roomIds, []);
  assert.deepEqual(plan.evaluatorEmployeeIds, ["teacher-ada"]);
});
