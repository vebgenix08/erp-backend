import test from "node:test";
import assert from "node:assert/strict";
import type { RequestContext } from "@school-erp/api";
import { ConflictError, ForbiddenError, ValidationError } from "@school-erp/errors";
import type { PlanningReferenceReader } from "../../planning-store/planning-reference.repository";
import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";
import { PlanningExaminationRepository } from "../examinations.repository";
import {
  deleteExaminationEvent,
  getExaminationEventWorkspace,
  listExaminationEventPage,
  saveExaminationEvent,
  transitionExaminationEvent,
} from "../examinations.service";

const tenantId = "tenant-examinations";
const campusId = "campus-main";
const academicYearId = "year-2026";
const programId = "program-degree";
const classId = "class-year-one";
const offeringId = "offering-mathematics-a";
const now = () => new Date("2026-11-23T10:00:00.000Z");

function context(
  role = "TENANT_ADMIN",
  permissions: string[] = [],
  campusIds = [campusId],
): RequestContext {
  return {
    requestId: `request-${role}`,
    path: "graphql:examinations",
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
        email: `${role.toLowerCase()}@example.com`,
        role,
        source: "jwt-claims",
        permissions: permissions as never,
        scopes:
          role === "TENANT_ADMIN"
            ? []
            : [
                {
                  assignmentId: "assignment-campus",
                  roleId: `role-${role}`,
                  roleCode: role,
                  scope: { scopeType: "CAMPUS", campusIds },
                },
              ],
      },
    },
  } as RequestContext;
}

function eventInput(overrides: Record<string, unknown> = {}) {
  return {
    campusId,
    academicYearId,
    examinationSchemeId: "scheme-active",
    programIds: [programId],
    classIds: [classId],
    name: "Semester 1 Examination",
    eventType: "UNIVERSITY",
    mode: "ON_CAMPUS",
    startDate: "2026-11-23",
    endDate: "2026-11-25",
    papers: [
      {
        id: "paper-math",
        subjectOfferingId: offeringId,
        examDate: "2026-11-24",
        startTime: "09:00",
        durationMinutes: 180,
        maximumMarks: 100,
        passingMarks: 40,
      },
    ],
    ...overrides,
  };
}

async function fixture() {
  const store = new InMemoryPlanningStore();
  await store.insert("academics_programs", tenantId, {
    _id: programId,
    id: programId,
    tenantId,
    campusId,
    status: "ACTIVE",
  });
  await store.insert("academics_classes", tenantId, {
    _id: classId,
    id: classId,
    tenantId,
    campusId,
    academicYearId,
    programId,
    name: "Grade 2",
    status: "ACTIVE",
  });
  await store.insert("academics_sections", tenantId, {
    _id: "section-a",
    id: "section-a",
    tenantId,
    campusId,
    academicYearId,
    programId,
    classId,
    name: "A",
    status: "ACTIVE",
  });
  await store.insert("subject_offerings", tenantId, {
    _id: offeringId,
    id: offeringId,
    tenantId,
    campusId,
    academicYearId,
    programId,
    classId,
    sectionId: "section-a",
    targetType: "SECTION",
    curriculumSubjectId: "curriculum-mathematics",
    status: "ACTIVE",
  });
  await store.insert("curriculum_subjects", tenantId, {
    _id: "curriculum-mathematics",
    id: "curriculum-mathematics",
    tenantId,
    subjectCatalogueId: "subject-mathematics",
  });
  await store.insert("subject_catalogue", tenantId, {
    _id: "subject-mathematics",
    id: "subject-mathematics",
    tenantId,
    name: "Applied Mathematics",
  });
  await store.insert("examination_schemes", tenantId, {
    _id: "scheme-active",
    id: "scheme-active",
    tenantId,
    campusId,
    academicYearId,
    programId,
    status: "ACTIVE",
    version: 1,
    components: [
      { id: "component-final", code: "FINAL", name: "Final examination", maximumMarks: 100 },
    ],
  });
  const references = {
    listCampuses: async () => [{ _id: campusId, id: campusId, tenantId, name: "Main Campus" }],
    listAcademicYears: async () => [
      { _id: academicYearId, id: academicYearId, tenantId, name: "2026-27" },
    ],
  } as unknown as PlanningReferenceReader;
  return {
    store,
    references,
    repository: new PlanningExaminationRepository(store),
    now,
  };
}

test("creates an audited draft event with a versioned paper schedule", async () => {
  const dependencies = await fixture();
  const event = await saveExaminationEvent(eventInput(), context(), dependencies);

  assert.equal(event.status, "DRAFT");
  assert.equal(event.version, 1);
  assert.equal(event.papers.length, 1);
  assert.equal(event.paperCount, 1);
  assert.equal(event.papers[0]?.maximumMarks, 100);
  assert.equal(event.papers[0]?.schemeComponentId, "component-final");
  assert.deepEqual(
    event.history.map((item) => [item.action, item.version]),
    [["CREATED", 1]],
  );
  const workspace = await getExaminationEventWorkspace({ id: event.id }, context(), dependencies);
  assert.equal(workspace.canManage, true);
  assert.deepEqual(workspace.issues, []);
  assert.equal(workspace.event.papers[0]?.subjectName, "Applied Mathematics");
  assert.equal(workspace.event.papers[0]?.componentName, "Final examination");
  assert.equal(workspace.event.papers[0]?.className, "Grade 2");
  assert.equal(workspace.event.papers[0]?.sectionName, "A");
});

test("requires each paper to map a component when the result scheme has several components", async () => {
  const dependencies = await fixture();
  const scheme = await dependencies.store.get("examination_schemes", tenantId, "scheme-active");
  if (!scheme) throw new Error("expected the active scheme to exist");
  await dependencies.store.replace("examination_schemes", tenantId, scheme.id, 1, {
    ...scheme,
    _id: scheme.id,
    version: 2,
    components: [
      { id: "component-internal", code: "IA", name: "Internal", maximumMarks: 20 },
      { id: "component-final", code: "SA", name: "Final", maximumMarks: 80 },
    ],
  });

  const event = await saveExaminationEvent(eventInput(), context(), dependencies);
  const workspace = await getExaminationEventWorkspace({ id: event.id }, context(), dependencies);
  assert.ok(workspace.issues.some((issue) => issue.code === "EXAMINATION_COMPONENT_REQUIRED"));

  const mapped = await saveExaminationEvent(
    eventInput({
      id: event.id,
      expectedVersion: event.version,
      papers: [{ ...eventInput().papers[0], schemeComponentId: "component-final" }],
    }),
    context(),
    dependencies,
  );
  assert.equal(mapped.papers[0]?.schemeComponentId, "component-final");
  const mappedWorkspace = await getExaminationEventWorkspace(
    { id: event.id },
    context(),
    dependencies,
  );
  assert.ok(
    !mappedWorkspace.issues.some((issue) => issue.code === "EXAMINATION_COMPONENT_REQUIRED"),
  );
});

test("blocks planning until every required result component has a scheduled paper", async () => {
  const dependencies = await fixture();
  const scheme = await dependencies.store.get("examination_schemes", tenantId, "scheme-active");
  if (!scheme) throw new Error("expected the active scheme to exist");
  await dependencies.store.replace("examination_schemes", tenantId, scheme.id, 1, {
    ...scheme,
    _id: scheme.id,
    version: 2,
    components: [
      {
        id: "component-internal",
        code: "IA",
        name: "Periodic Assessment",
        maximumMarks: 100,
        mandatory: true,
      },
      {
        id: "component-final",
        code: "SA",
        name: "Term Examination",
        maximumMarks: 100,
        mandatory: true,
      },
      {
        id: "component-project",
        code: "PR",
        name: "Project",
        maximumMarks: 50,
        mandatory: false,
      },
    ],
  });
  await dependencies.store.insert("subject_offerings", tenantId, {
    _id: "offering-science-a",
    id: "offering-science-a",
    tenantId,
    campusId,
    academicYearId,
    programId,
    classId,
    sectionId: "section-a",
    targetType: "SECTION",
    curriculumSubjectId: "curriculum-science",
    status: "ACTIVE",
  });

  const created = await saveExaminationEvent(
    eventInput({
      papers: [{ ...eventInput().papers[0], schemeComponentId: "component-final" }],
    }),
    context(),
    dependencies,
  );
  const initialWorkspace = await getExaminationEventWorkspace(
    { id: created.id },
    context(),
    dependencies,
  );
  assert.ok(
    initialWorkspace.issues.some(
      (issue) =>
        issue.code === "REQUIRED_RESULT_COMPONENT_UNSCHEDULED" &&
        issue.message.includes("Periodic Assessment"),
    ),
  );
  assert.ok(
    !initialWorkspace.issues.some((issue) => issue.message.includes("Project")),
    "an omitted optional component should not prevent planning",
  );
  await assert.rejects(
    transitionExaminationEvent(
      { id: created.id, action: "PLAN", expectedVersion: created.version },
      context(),
      dependencies,
    ),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) => field.message.includes("Periodic Assessment")),
  );

  const completedSchedule = await saveExaminationEvent(
    eventInput({
      id: created.id,
      expectedVersion: created.version,
      papers: [
        { ...eventInput().papers[0], schemeComponentId: "component-final" },
        {
          id: "paper-math-internal",
          subjectOfferingId: offeringId,
          schemeComponentId: "component-internal",
          examDate: "2026-11-24",
          startTime: "12:30",
          durationMinutes: 60,
          maximumMarks: 100,
          passingMarks: 40,
        },
      ],
    }),
    context(),
    dependencies,
  );
  const completedWorkspace = await getExaminationEventWorkspace(
    { id: completedSchedule.id },
    context(),
    dependencies,
  );
  assert.deepEqual(completedWorkspace.issues, []);
  const planned = await transitionExaminationEvent(
    { id: completedSchedule.id, action: "PLAN", expectedVersion: completedSchedule.version },
    context(),
    dependencies,
  );
  assert.equal(planned.status, "PLANNED");
  const validated = await transitionExaminationEvent(
    { id: completedSchedule.id, action: "VALIDATE", expectedVersion: planned.version },
    context(),
    dependencies,
  );
  assert.equal(validated.status, "VALIDATED");
});

test("requires current campus/year references and rejects offerings outside the event scope", async () => {
  const dependencies = await fixture();
  await assert.rejects(
    saveExaminationEvent(eventInput({ campusId: "missing-campus" }), context(), dependencies),
    /selected campus was not found/,
  );
  await assert.rejects(
    saveExaminationEvent(
      eventInput({ papers: [{ ...eventInput().papers[0], subjectOfferingId: "other-offering" }] }),
      context(),
      dependencies,
    ),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) =>
        field.message.includes("each paper must use an offering from the selected campus and year"),
      ),
  );
});

test("rejects duplicate event names within the campus and academic year", async () => {
  const dependencies = await fixture();
  await saveExaminationEvent(eventInput(), context(), dependencies);
  await assert.rejects(
    saveExaminationEvent(
      eventInput({ name: "  semester 1 examination " }),
      context(),
      dependencies,
    ),
    /already exists for this campus and year/,
  );
});

test("checks paper overlaps for the same section before planning", async () => {
  const dependencies = await fixture();
  await dependencies.store.insert("subject_offerings", tenantId, {
    _id: "offering-physics-a",
    id: "offering-physics-a",
    tenantId,
    campusId,
    academicYearId,
    programId,
    classId,
    sectionId: "section-a",
    status: "ACTIVE",
  });
  const event = await saveExaminationEvent(
    eventInput({
      papers: [
        eventInput().papers[0],
        {
          id: "paper-physics",
          subjectOfferingId: "offering-physics-a",
          examDate: "2026-11-24",
          startTime: "11:00",
          durationMinutes: 120,
          maximumMarks: 100,
          passingMarks: 40,
        },
      ],
    }),
    context(),
    dependencies,
  );
  await assert.rejects(
    transitionExaminationEvent(
      { id: event.id, action: "PLAN", expectedVersion: event.version },
      context(),
      dependencies,
    ),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) => field.message.includes("overlap")),
  );
});

test("uses optimistic versions and prevents editing after publication", async () => {
  const dependencies = await fixture();
  const created = await saveExaminationEvent(eventInput(), context(), dependencies);
  const planned = await transitionExaminationEvent(
    { id: created.id, action: "PLAN", expectedVersion: created.version },
    context(),
    dependencies,
  );
  assert.equal(planned.paperCount, created.papers.length);
  const validated = await transitionExaminationEvent(
    { id: created.id, action: "VALIDATE", expectedVersion: planned.version },
    context(),
    dependencies,
  );
  assert.equal(validated.paperCount, created.papers.length);
  await assert.rejects(
    transitionExaminationEvent(
      { id: created.id, action: "PUBLISH", expectedVersion: validated.version },
      context(),
      dependencies,
    ),
    /freeze a non-empty candidate roster/,
  );
  await dependencies.store.insert("examination_rosters", tenantId, {
    _id: `exam_roster_${created.id}`,
    id: `exam_roster_${created.id}`,
    tenantId,
    eventId: created.id,
    status: "FROZEN",
    version: 1,
    candidateCount: 1,
  });
  await dependencies.store.insert("examination_candidates", tenantId, {
    _id: `exam_candidate_${created.id}_candidate-one`,
    id: `exam_candidate_${created.id}_candidate-one`,
    tenantId,
    eventId: created.id,
    enrollmentId: "enrollment-candidate-one",
    studentId: "student-candidate-one",
    campusId,
    academicYearId,
    programId,
    classId,
    sectionId: "section-a",
    studentName: "Candidate One",
    admissionNumber: "ADM/26-27/000001",
    registrationNumber: "REG/26-27/000001",
    status: "ACTIVE",
    version: 1,
    history: [],
    createdAt: now().toISOString(),
    updatedAt: now().toISOString(),
  });
  await assert.rejects(
    transitionExaminationEvent(
      { id: created.id, action: "PUBLISH", expectedVersion: validated.version },
      context(),
      dependencies,
    ),
    /assign rooms and generate a current seating plan for every paper/,
  );
  const logisticsId = `exam_logistics_${created.id}_paper-math`;
  await dependencies.store.insert("examination_logistics", tenantId, {
    _id: logisticsId,
    id: logisticsId,
    tenantId,
    eventId: created.id,
    paperId: "paper-math",
    campusId,
    roomIds: ["room-main"],
    version: 2,
    candidateCount: 1,
    rosterVersion: 1,
    seatingGeneration: "generation-1",
    seatingRoomIds: ["room-main"],
  });
  const published = await transitionExaminationEvent(
    { id: created.id, action: "PUBLISH", expectedVersion: validated.version },
    context(),
    dependencies,
  );
  await dependencies.store.replace(
    "examination_rosters",
    tenantId,
    `exam_roster_${created.id}`,
    1,
    {
      _id: `exam_roster_${created.id}`,
      id: `exam_roster_${created.id}`,
      tenantId,
      eventId: created.id,
      status: "AMENDED",
      version: 2,
      candidateCount: 1,
    },
  );
  await assert.rejects(
    transitionExaminationEvent(
      { id: created.id, action: "START", expectedVersion: published.version },
      context(),
      dependencies,
    ),
    /assign rooms and generate a current seating plan for every paper/,
  );
  await assert.rejects(
    saveExaminationEvent(
      eventInput({ id: created.id, expectedVersion: published.version }),
      context(),
      dependencies,
    ),
    /only draft or planned examination events can be edited/,
  );
  await assert.rejects(
    transitionExaminationEvent(
      { id: created.id, action: "START", expectedVersion: created.version },
      context(),
      dependencies,
    ),
    /version is stale/,
  );
  assert.deepEqual(published.history.map((item) => item.toStatus).filter(Boolean), [
    "PLANNED",
    "VALIDATED",
    "PUBLISHED",
  ]);
});

test("requires a cancellation reason and preserves the event history", async () => {
  const dependencies = await fixture();
  const event = await saveExaminationEvent(eventInput(), context(), dependencies);
  await assert.rejects(
    transitionExaminationEvent(
      { id: event.id, action: "CANCEL", expectedVersion: event.version },
      context(),
      dependencies,
    ),
    (error: unknown) =>
      error instanceof ValidationError &&
      error.details.fields.some((field) =>
        field.message.includes("cancellation reason is required"),
      ),
  );
  const cancelled = await transitionExaminationEvent(
    {
      id: event.id,
      action: "CANCEL",
      expectedVersion: event.version,
      reason: "University rescheduled the examination",
    },
    context(),
    dependencies,
  );
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(cancelled.history.at(-1)?.reason, "University rescheduled the examination");
});

test("enforces read/manage permissions and campus scope", async () => {
  const dependencies = await fixture();
  await assert.rejects(
    listExaminationEventPage({}, context("TEACHER"), dependencies),
    (error: unknown) => error instanceof ForbiddenError,
  );
  await assert.rejects(
    saveExaminationEvent(
      eventInput(),
      context("EXAM_COORDINATOR", ["academics.examination.manage"], ["campus-other"]),
      dependencies,
    ),
    (error: unknown) => error instanceof ForbiddenError,
  );
});

test("deletes only draft records and paginates on the server", async () => {
  const dependencies = await fixture();
  const event = await saveExaminationEvent(eventInput(), context(), dependencies);
  assert.equal(
    await deleteExaminationEvent(
      { id: event.id, expectedVersion: event.version },
      context(),
      dependencies,
    ),
    true,
  );
  const page = await listExaminationEventPage(
    { campusId, academicYearId, page: 1, pageSize: 10 },
    context(),
    dependencies,
  );
  assert.equal(page.total, 0);

  const next = await saveExaminationEvent(eventInput(), context(), dependencies);
  const planned = await transitionExaminationEvent(
    { id: next.id, action: "PLAN", expectedVersion: next.version },
    context(),
    dependencies,
  );
  await assert.rejects(
    deleteExaminationEvent(
      { id: next.id, expectedVersion: planned.version },
      context(),
      dependencies,
    ),
    (error: unknown) => error instanceof ConflictError,
  );
});

test("filters paginated examination events by type, mode, class and overlapping dates", async () => {
  const dependencies = await fixture();
  const matching = await saveExaminationEvent(eventInput(), context(), dependencies);
  await saveExaminationEvent(
    eventInput({
      name: "Online Board Examination",
      eventType: "BOARD",
      mode: "ONLINE",
      startDate: "2026-12-01",
      endDate: "2026-12-03",
      papers: [
        {
          id: "paper-board",
          subjectOfferingId: offeringId,
          examDate: "2026-12-02",
          startTime: "10:00",
          durationMinutes: 120,
          maximumMarks: 100,
          passingMarks: 35,
        },
      ],
    }),
    context(),
    dependencies,
  );

  const page = await listExaminationEventPage(
    {
      campusId,
      academicYearId,
      eventType: "UNIVERSITY",
      mode: "ON_CAMPUS",
      classId,
      dateFrom: "2026-11-24",
      dateTo: "2026-11-24",
      page: 1,
      pageSize: 10,
    },
    context(),
    dependencies,
  );
  assert.equal(page.total, 1);
  assert.equal(page.items[0]?.id, matching.id);

  await assert.rejects(
    listExaminationEventPage(
      { campusId, academicYearId, dateFrom: "2026-12-20", dateTo: "2026-12-01" },
      context(),
      dependencies,
    ),
    (error: unknown) => error instanceof ValidationError,
  );
});

test("filters examination pages by the selected class and section", async () => {
  const dependencies = await fixture();
  await dependencies.store!.insert("academics_sections", tenantId, {
    _id: "section-b",
    id: "section-b",
    tenantId,
    campusId,
    academicYearId,
    programId,
    classId,
    name: "B",
    status: "ACTIVE",
  });
  const offeringB = "offering-mathematics-b";
  await dependencies.store!.insert("subject_offerings", tenantId, {
    _id: offeringB,
    id: offeringB,
    tenantId,
    campusId,
    academicYearId,
    programId,
    classId,
    sectionId: "section-b",
    targetType: "SECTION",
    curriculumSubjectId: "curriculum-mathematics",
    status: "ACTIVE",
  });

  const sectionAEvent = await saveExaminationEvent(eventInput(), context(), dependencies);
  const sectionBEvent = await saveExaminationEvent(
    eventInput({
      name: "Section B Examination",
      papers: [
        {
          id: "paper-math-b",
          subjectOfferingId: offeringB,
          examDate: "2026-11-24",
          startTime: "09:00",
          durationMinutes: 180,
          maximumMarks: 100,
          passingMarks: 40,
        },
      ],
    }),
    context(),
    dependencies,
  );

  const page = await listExaminationEventPage(
    { campusId, academicYearId, classId, sectionId: "section-b", page: 1, pageSize: 10 },
    context(),
    dependencies,
  );
  assert.equal(page.total, 1);
  assert.equal(page.items[0]?.id, sectionBEvent.id);
  assert.notEqual(page.items[0]?.id, sectionAEvent.id);

  await assert.rejects(
    listExaminationEventPage(
      { campusId, academicYearId, sectionId: "section-b", page: 1, pageSize: 10 },
      context(),
      dependencies,
    ),
    (error: unknown) => error instanceof ValidationError,
  );
});

test("a reporting period needs both dates in order", async () => {
  const deps = await fixture();
  for (const fields of [
    { attendanceFrom: "2026-06-01" },
    { attendanceFrom: "2026-11-01", attendanceTo: "2026-09-01" },
  ]) {
    await assert.rejects(
      saveExaminationEvent(eventInput(fields), context(), deps),
      ValidationError,
    );
  }
  const created = await saveExaminationEvent(
    eventInput({ attendanceFrom: "2026-06-01", attendanceTo: "2026-11-01" }),
    context(),
    deps,
  );
  assert.equal(created.attendanceTo, "2026-11-01");
});

test("online and external events require real roster entries without local seating", async () => {
  for (const mode of ["ONLINE", "EXTERNAL"]) {
    const deps = await fixture();
    let item = await saveExaminationEvent(eventInput({ mode }), context(), deps);
    const transition = (action: string) =>
      transitionExaminationEvent(
        { id: item.id, action, expectedVersion: item.version },
        context(),
        deps,
      );
    item = await transition("PLAN");
    item = await transition("VALIDATE");
    await assert.rejects(transition("PUBLISH"), /roster/);
    const id = "exam_roster_" + item.id;
    await deps.store.insert("examination_rosters", tenantId, {
      id,
      _id: id,
      tenantId,
      eventId: item.id,
      status: "FROZEN",
      candidateCount: 1,
      version: 1,
    });
    await assert.rejects(transition("PUBLISH"), /roster/);
    await deps.store.insert("examination_candidates", tenantId, {
      id: "candidate",
      _id: "candidate",
      tenantId,
      eventId: item.id,
      status: "ACTIVE",
      sectionId: "section-a",
      classId,
    });
    item = await transition("PUBLISH");
    item = await transition("START");
    assert.equal(item.status, "IN_PROGRESS");
  }
});

test("rechecks required papers before publishing and starting a previously validated event", async () => {
  const deps = await fixture();
  let item = await saveExaminationEvent(eventInput({ mode: "EXTERNAL" }), context(), deps);
  const transition = (action: string) =>
    transitionExaminationEvent(
      { id: item.id, action, expectedVersion: item.version },
      context(),
      deps,
    );
  item = await transition("PLAN");
  item = await transition("VALIDATE");
  const rosterId = "exam_roster_" + item.id;
  await deps.store.insert("examination_rosters", tenantId, {
    id: rosterId,
    _id: rosterId,
    tenantId,
    eventId: item.id,
    status: "FROZEN",
    candidateCount: 1,
    version: 1,
  });
  await deps.store.insert("examination_candidates", tenantId, {
    id: "candidate",
    _id: "candidate",
    tenantId,
    eventId: item.id,
    studentId: "student-one",
    status: "ACTIVE",
    sectionId: "section-a",
    classId,
  });
  const original = await deps.store.get("examination_schemes", tenantId, "scheme-active");
  if (!original) throw new Error("Expected an active examination scheme");
  const setComponents = (version: number, mandatory: boolean) =>
    deps.store.replace("examination_schemes", tenantId, original.id, version, {
      ...original,
      _id: original.id,
      version: version + 1,
      components: [
        { id: "component-final", code: "FINAL", name: "Final examination", maximumMarks: 100 },
        {
          id: "component-periodic",
          code: "PA",
          name: "Periodic Assessment",
          maximumMarks: 20,
          mandatory,
        },
      ],
    });
  const missingComponent = (error: unknown) =>
    error instanceof ValidationError &&
    error.details.fields.some((field) => field.message.includes("Periodic Assessment"));
  await setComponents(1, true);
  await assert.rejects(transition("PUBLISH"), missingComponent);
  assert.equal((await deps.repository.get(tenantId, item.id))?.status, "VALIDATED");
  await setComponents(2, false);
  item = await transition("PUBLISH");
  await setComponents(3, true);
  await assert.rejects(transition("START"), missingComponent);
  assert.equal((await deps.repository.get(tenantId, item.id))?.status, "PUBLISHED");
  await setComponents(4, false);
  item = await transition("START");
  assert.equal(item.status, "IN_PROGRESS");
});
