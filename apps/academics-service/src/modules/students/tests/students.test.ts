import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";
import { saveDegreeBatch, resolveDegreePlacement } from "../../degree/degree.service";
import type { PlanningReferenceReader } from "../../planning-store/planning-reference.repository";
import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryEventPublisher, type StudentProfileUpdatedEvent } from "@school-erp/events";
import type { RequestContext } from "@school-erp/api";
import { InMemoryClassRepository } from "../../classes/classes.repository";
import { InMemorySectionRepository } from "../../sections/sections.repository";
import { InMemoryStudentRepository, studentRepositoryProvider } from "../students.repository";
import {
  enrollmentHistory,
  changeStudentEnrollment,
  createStudentFromAdmission as createStudentFromAdmissionUseCase,
  generateClassRegistrationNumbers,
  generateSectionRollNumbers,
  getStudent,
  getStudentByAdmissionApplicationId,
  listStudentLookupPage,
  listStudentPage,
  listStudents,
  setClassRepresentative,
  updateStudent,
} from "../students.service";
import type { StudentServiceDependencies } from "../students.service";
const input = {
  admissionApplicationId: "application_1",
  admissionNumber: "ADM/26-27/0001",
  campusId: "campus_1",
  academicYearId: "year_2026",
  classId: "class_1",
  studentName: "Aarav Sharma",
  phone: "9876543210",
  parentName: "Meera Sharma",
  confirmedBy: "admission_officer_1",
  confirmedAt: "2026-06-01T10:00:00.000Z",
};
async function dependencies() {
  const classes = new InMemoryClassRepository(),
    sections = new InMemorySectionRepository();
  await classes.create("tenant_one", {
    campusId: "campus_1",
    programId: "program_1",
    name: "Class 10",
    code: "CLASS-010",
  });
  await classes.create("tenant_one", {
    campusId: "campus_1",
    programId: "program_1",
    name: "Class 11",
    code: "CLASS-011",
  });
  const academicClass = await classes.getByCode("tenant_one", "campus_1", "CLASS-010"),
    nextClass = await classes.getByCode("tenant_one", "campus_1", "CLASS-011");
  await sections.create("tenant_one", {
    campusId: "campus_1",
    programId: "program_1",
    classId: nextClass!.id,
    name: "Section A",
    code: "SEC-001",
  });
  const section = await sections.getByCode("tenant_one", "campus_1", "SEC-001");
  await sections.create("tenant_one", {
    campusId: "campus_1",
    programId: "program_1",
    classId: academicClass!.id,
    name: "Section A",
    code: "SEC-002",
  });
  const primarySection = await sections.getByCode("tenant_one", "campus_1", "SEC-002");
  return {
    repository: new InMemoryStudentRepository(),
    classes,
    sections,
    academicClass,
    nextClass,
    section,
    primarySection,
  };
}
async function createStudentFromAdmission(
  command: unknown,
  tenantId: string,
  deps: StudentServiceDependencies,
) {
  const value = command as Record<string, unknown>;
  if (!value.sectionId && typeof value.campusId === "string" && typeof value.classId === "string") {
    const sectionRepository = await deps.sections;
    const matchingSections = await sectionRepository?.list(tenantId, {
      campusId: value.campusId as string,
      classId: value.classId as string,
      status: "ACTIVE",
    });
    const sectionId = matchingSections?.[0]?.id;
    if (sectionId)
      return createStudentFromAdmissionUseCase({ ...value, sectionId }, tenantId, deps);
  }
  return createStudentFromAdmissionUseCase(value, tenantId, deps);
}
const context = (tenantId = "tenant_one"): RequestContext => ({
  requestId: "request_1",
  method: "POST",
  path: "graphql:changeStudentEnrollment",
  headers: {},
  query: {},
  body: {},
  params: {},
  tenantContext: { tenantId, source: "jwt-claims", resolvedAt: new Date() },
  authContext: {
    source: "jwt-claims",
    authenticatedAt: new Date(),
    user: {
      id: "admin_1",
      permissions: [
        "academics.enrollment.create",
        "academics.student.read",
        "academics.student.update",
      ],
      source: "jwt-claims",
      scopes: [
        {
          assignmentId: "assignment_admin",
          roleId: "role_admin",
          roleCode: "TENANT_ADMIN",
          scope: { scopeType: "TENANT" },
          permissions: [
            "academics.enrollment.create",
            "academics.student.read",
            "academics.student.update",
          ],
        },
      ],
    },
  },
});
test("creates one authoritative student and enrollment from admission", async () => {
  const deps = await dependencies();
  const result = await createStudentFromAdmission(
    { ...input, classId: deps.academicClass!.id },
    "tenant_one",
    deps,
  );
  assert.equal(result.name, "Aarav Sharma");
  assert.equal(result.enrollment.programId, "program_1");
  assert.equal(result.enrollment.classId, deps.academicClass!.id);
  assert.equal(result.enrollment.sectionId, deps.primarySection!.id);
});

test("creates a class enrollment without a section or a section roll number", async () => {
  const deps = await dependencies();
  const student = await createStudentFromAdmissionUseCase(
    { ...input, classId: deps.academicClass!.id },
    "tenant_one",
    deps,
  );
  assert.equal(student.enrollment.classId, deps.academicClass!.id);
  assert.equal(student.enrollment.sectionId, undefined);
  assert.equal(student.enrollment.rollNumber, undefined);
});

test("student list and detail reads honor the campus scope attached to the read permission", async () => {
  const deps = await dependencies();
  const student = await createStudentFromAdmission(
    { ...input, classId: deps.academicClass!.id },
    "tenant_one",
    deps,
  );
  const scopedContext = context();
  scopedContext.authContext!.user!.role = "LIBRARIAN";
  scopedContext.authContext!.user!.scopes = [
    {
      assignmentId: "assignment_library",
      roleId: "role_library",
      roleCode: "LIBRARIAN",
      scope: { scopeType: "CAMPUS", campusIds: ["campus_1"] },
      permissions: ["academics.student.read"],
    },
  ];

  const page = await listStudentPage(
    scopedContext,
    { campusId: "campus_1", academicYearId: "year_2026" },
    deps,
  );
  assert.equal(page.items[0]?.id, student.id);
  assert.equal((await listStudents(scopedContext, { campusId: "campus_1" }, deps)).length, 1);
  await assert.rejects(
    listStudentPage(scopedContext, { campusId: "campus_2", academicYearId: "year_2026" }, deps),
    /outside the user's campus or class scope/,
  );

  const otherCampusContext = context();
  otherCampusContext.authContext!.user!.scopes = [
    {
      assignmentId: "assignment_other_campus",
      roleId: "role_library",
      roleCode: "LIBRARIAN",
      scope: { scopeType: "CAMPUS", campusIds: ["campus_2"] },
      permissions: ["academics.student.read"],
    },
  ];
  await assert.rejects(
    getStudent(student.id, otherCampusContext, deps),
    /outside the user's campus/,
  );
});

test("a permission granted by a different role cannot borrow another role's campus scope", async () => {
  const deps = await dependencies();
  const scopedContext = context();
  scopedContext.authContext!.user!.scopes = [
    {
      assignmentId: "assignment_structure_only",
      roleId: "role_library",
      roleCode: "LIBRARIAN",
      scope: { scopeType: "CAMPUS", campusIds: ["campus_1"] },
      permissions: ["academics.structure.read"],
    },
  ];
  await assert.rejects(
    listStudents(scopedContext, { campusId: "campus_1" }, deps),
    /not granted by an assigned role/,
  );
});

test("service student lookup requires its dedicated permission and returns limited fields", async () => {
  const deps = await dependencies();
  const student = await createStudentFromAdmission(
    { ...input, classId: deps.academicClass!.id },
    "tenant_one",
    deps,
  );
  const scopedContext = context();
  scopedContext.authContext!.user!.role = "LIBRARIAN";
  scopedContext.authContext!.user!.permissions = ["academics.student.directory.read"];
  scopedContext.authContext!.user!.scopes = [
    {
      assignmentId: "assignment_library",
      roleId: "role_library",
      roleCode: "LIBRARIAN",
      scope: { scopeType: "CAMPUS", campusIds: ["campus_1"] },
      permissions: ["academics.student.directory.read"],
    },
  ];

  const page = await listStudentLookupPage(
    scopedContext,
    { campusId: "campus_1", academicYearId: "year_2026", page: 1, pageSize: 20 },
    deps,
  );
  assert.deepEqual(page.items[0], {
    id: student.id,
    name: "Aarav Sharma",
    className: "Class 10",
    sectionName: "Section A",
    status: "ACTIVE",
  });
  assert.deepEqual(Object.keys(page.items[0] ?? {}).sort(), [
    "className",
    "id",
    "name",
    "sectionName",
    "status",
  ]);

  const privateContactSearch = await listStudentLookupPage(
    scopedContext,
    {
      campusId: "campus_1",
      academicYearId: "year_2026",
      search: "9876543210",
      page: 1,
      pageSize: 20,
    },
    deps,
  );
  assert.equal(privateContactSearch.total, 0);

  await assert.rejects(
    listStudentLookupPage(
      scopedContext,
      { campusId: "campus_2", academicYearId: "year_2026", page: 1, pageSize: 20 },
      deps,
    ),
    /outside the user's campus or class scope/,
  );
  await assert.rejects(
    listStudentPage(scopedContext, { campusId: "campus_1", academicYearId: "year_2026" }, deps),
    /permission academics\.student\.read is required/,
  );
});

test("creates a student when parent and guardian contact details are unavailable", async () => {
  const deps = await dependencies();
  const result = await createStudentFromAdmission(
    { ...input, parentName: undefined, parentPhone: undefined, classId: deps.academicClass!.id },
    "tenant_one",
    deps,
  );
  assert.equal(result.guardian.name, undefined);
  assert.equal(result.guardian.phone, undefined);
});
test("retries are idempotent by admission application", async () => {
  const deps = await dependencies();
  const command = { ...input, classId: deps.academicClass!.id };
  const first = await createStudentFromAdmission(command, "tenant_one", deps);
  const second = await createStudentFromAdmission(command, "tenant_one", deps);
  assert.equal(second.id, first.id);
  assert.equal(second.enrollment.id, first.enrollment.id);
  assert.equal(second.registrationNumber, first.registrationNumber);
});

test("reissues a collided registration number before creating an admitted student", async () => {
  const deps = await dependencies();
  const classId = deps.academicClass!.id;
  const existing = await createStudentFromAdmission({ ...input, classId }, "tenant_one", deps);
  const issued = [
    ...Array.from({ length: 12 }, () => existing.registrationNumber),
    "REG/26-27/000485",
  ];
  const cancelled: string[] = [];
  const created = await createStudentFromAdmission(
    {
      ...input,
      admissionApplicationId: "application_2",
      admissionNumber: "ADM/26-27/0002",
      studentName: "Dhanush",
      classId,
    },
    "tenant_one",
    {
      ...deps,
      numberIssuer: async (numberingContext) =>
        numberingContext.stream === "ROLL_NUMBER" ? "ROLL/001" : issued.shift()!,
      numberCanceller: async ({ idempotencyKey }) => {
        cancelled.push(idempotencyKey);
        return existing.registrationNumber!;
      },
    },
  );
  assert.equal(created.registrationNumber, "REG/26-27/000485");
  assert.equal(cancelled.length, 12);
  assert.equal(cancelled[11], "registration:application_2:unique-retry:11");
});

test("class confirmation enrolls the already-migrated student instead of creating a duplicate", async () => {
  const deps = await dependencies();
  const command = { ...input, classId: deps.academicClass!.id };
  const original = await createStudentFromAdmission(command, "tenant_one", deps);
  const storedEnrollments = (
    deps.repository as unknown as {
      enrollments: Map<string, { status: string }>;
    }
  ).enrollments;
  storedEnrollments.get(original.enrollment.id)!.status = "COMPLETED";

  const placed = await createStudentFromAdmission(
    {
      ...command,
      classId: deps.nextClass!.id,
      sectionId: deps.section!.id,
      confirmedAt: "2026-10-13T10:00:00.000Z",
    },
    "tenant_one",
    deps,
  );
  assert.equal(placed.id, original.id);
  assert.notEqual(placed.enrollment.id, original.enrollment.id);
  assert.equal(placed.enrollment.classId, deps.nextClass!.id);
  assert.equal(placed.admissionApplicationId, input.admissionApplicationId);
  const storedStudents = (
    deps.repository as unknown as {
      students: Map<string, { placementStatus?: string }>;
    }
  ).students;
  assert.equal(storedStudents.get(placed.id)?.placementStatus, "PLACED");
});
test("resolves the authoritative student from an admitted application", async () => {
  const deps = await dependencies();
  const created = await createStudentFromAdmission(
    { ...input, classId: deps.academicClass!.id },
    "tenant_one",
    deps,
  );
  const resolved = await getStudentByAdmissionApplicationId(
    input.admissionApplicationId,
    context(),
    deps,
  );
  assert.equal(resolved.id, created.id);
  assert.equal(resolved.admissionApplicationId, input.admissionApplicationId);
});
test("updates editable student and guardian details without changing controlled numbers", async () => {
  const deps = await dependencies();
  const publisher = new InMemoryEventPublisher();
  const created = await createStudentFromAdmission(
    { ...input, classId: deps.academicClass!.id },
    "tenant_one",
    { ...deps, publisher },
  );
  const updated = await updateStudent(
    created.id,
    {
      name: "Aarav R Sharma",
      dateOfBirth: "2011-08-17T00:00:00.000Z",
      gender: "MALE",
      phone: "9876543211",
      email: "aarav.sharma@example.com",
      address: "14 Vidya Nagar, Bengaluru",
      guardianName: "Meera R Sharma",
      guardianPhone: "9876543222",
      guardianRelation: "Mother",
    },
    context(),
    { ...deps, publisher },
  );
  assert.equal(updated.name, "Aarav R Sharma");
  assert.equal(updated.guardian.name, "Meera R Sharma");
  assert.equal(updated.guardian.phone, "9876543222");
  assert.equal(updated.admissionNumber, created.admissionNumber);
  assert.equal(updated.registrationNumber, created.registrationNumber);
  assert.equal(updated.enrollment.id, created.enrollment.id);
  assert.equal(publisher.events.length, 1);
  const profileEvent = publisher.events[0] as StudentProfileUpdatedEvent | undefined;
  assert.equal(profileEvent?.type, "academics.student.profile-updated.v1");
  assert.equal(profileEvent?.data.studentName, "Aarav R Sharma");
  assert.equal(profileEvent?.data.registrationNumber, created.registrationNumber);
  assert.equal(profileEvent?.data.phone, "9876543211");
  assert.equal(profileEvent?.data.email, "aarav.sharma@example.com");
  assert.equal(profileEvent?.data.dateOfBirth, "2011-08-17T00:00:00.000Z");
  assert.deepEqual(profileEvent?.data.guardian, {
    name: "Meera R Sharma",
    phone: "9876543222",
    relation: "Mother",
  });
});
test("does not update a student through another tenant context", async () => {
  const deps = await dependencies();
  const created = await createStudentFromAdmission(
    { ...input, classId: deps.academicClass!.id },
    "tenant_one",
    deps,
  );
  await assert.rejects(
    () =>
      updateStudent(
        created.id,
        {
          name: "Unauthorized Change",
          dateOfBirth: null,
          gender: null,
          phone: "9876543211",
          email: null,
          address: null,
          guardianName: "Unauthorized Guardian",
          guardianPhone: null,
          guardianRelation: null,
        },
        context("tenant_two"),
        deps,
      ),
    /student was not found/,
  );
});
test("rejects a class from another campus", async () => {
  const deps = await dependencies();
  await assert.rejects(
    () =>
      createStudentFromAdmission(
        { ...input, campusId: "campus_two", classId: deps.academicClass!.id },
        "tenant_one",
        deps,
      ),
    /does not belong/,
  );
});
test("rejects admission placement when the selected section belongs to another class", async () => {
  const deps = await dependencies();
  let issuedNumbers = 0;
  await assert.rejects(
    () =>
      createStudentFromAdmission(
        {
          ...input,
          classId: deps.academicClass!.id,
          sectionId: deps.section!.id,
        },
        "tenant_one",
        {
          ...deps,
          numberIssuer: async () => {
            issuedNumbers += 1;
            return "ROLL-001";
          },
        },
      ),
    /section does not belong to the selected class and campus/,
  );
  assert.equal(issuedNumbers, 0);
});
test("rejects admission placement into an inactive section", async () => {
  const deps = await dependencies();
  await deps.sections.update("tenant_one", deps.section!.id, { status: "INACTIVE" });
  await assert.rejects(
    () =>
      createStudentFromAdmission(
        {
          ...input,
          classId: deps.nextClass!.id,
          sectionId: deps.section!.id,
        },
        "tenant_one",
        deps,
      ),
    /section does not belong to the selected class and campus/,
  );
});
test("student repository paginates deterministically after tenant and enrollment filters", async () => {
  const deps = await dependencies();
  for (let index = 0; index < 4; index += 1)
    await createStudentFromAdmission(
      {
        ...input,
        admissionApplicationId: `application_${index}`,
        admissionNumber: `ADM/26-27/00${index + 1}`,
        studentName: ["Diya Rao", "Aarav Rao", "Kavya Rao", "Ishaan Rao"][index]!,
        phone: `98765432${10 + index}`,
        classId: deps.academicClass!.id,
      },
      "tenant_one",
      deps,
    );
  const first = await deps.repository.list("tenant_one", {
      campusId: "campus_1",
      limit: 2,
      offset: 0,
    }),
    second = await deps.repository.list("tenant_one", {
      campusId: "campus_1",
      limit: 2,
      offset: 2,
    });
  assert.equal(first.length, 2);
  assert.equal(second.length, 2);
  assert.equal(first[0]?.student.name, "Aarav Rao");
  assert.equal(second[0]?.student.name, "Ishaan Rao");
});
test("student page returns server metadata and deterministic sorting", async () => {
  const deps = await dependencies();
  for (let index = 0; index < 4; index += 1)
    await createStudentFromAdmission(
      {
        ...input,
        admissionApplicationId: `page_application_${index}`,
        admissionNumber: `ADM/26-27/10${index + 1}`,
        studentName: ["Diya Rao", "Aarav Rao", "Kavya Rao", "Ishaan Rao"][index]!,
        phone: `98765000${10 + index}`,
        classId: deps.academicClass!.id,
      },
      "tenant_one",
      deps,
    );
  const result = await deps.repository.listPage("tenant_one", {
    campusId: "campus_1",
    page: 2,
    pageSize: 2,
    sortBy: "name",
    sortDirection: "ASC",
  });
  assert.equal(result.total, 4);
  assert.equal(result.totalPages, 2);
  assert.equal(result.page, 2);
  assert.equal(result.items[0]?.student.name, "Ishaan Rao");
  assert.deepEqual(result.overall, {
    total: 4,
    active: 4,
    inactive: 0,
    missingSection: 0,
  });
  const inactivePage = await deps.repository.listPage("tenant_one", {
    campusId: "campus_1",
    status: "INACTIVE",
    page: 1,
    pageSize: 2,
  });
  assert.equal(inactivePage.total, 0);
  assert.deepEqual(inactivePage.overall, result.overall);
});
test("student search includes the active section roll number", async () => {
  const deps = await dependencies();
  const created = await createStudentFromAdmission(
    { ...input, classId: deps.academicClass!.id },
    "tenant_one",
    deps,
  );
  await deps.repository.setEnrollmentRollNumber("tenant_one", created.enrollment.id, "A-017");
  const result = await deps.repository.listPage("tenant_one", {
    campusId: "campus_1",
    search: "a-017",
    page: 1,
    pageSize: 20,
  });
  assert.equal(result.total, 1);
  assert.equal(result.items[0]?.student.id, created.id);
});
test("changes enrollment with history and publishes the fee-assignment event", async () => {
  const deps = await dependencies(),
    publisher = new InMemoryEventPublisher();
  const student = await createStudentFromAdmission(
    { ...input, classId: deps.academicClass!.id },
    "tenant_one",
    deps,
  );
  const changed = await changeStudentEnrollment(
    student.id,
    {
      campusId: "campus_1",
      academicYearId: "year_2026",
      classId: deps.nextClass!.id,
      sectionId: deps.section!.id,
      reason: "Promoted after annual review",
    },
    context(),
    { ...deps, publisher },
  );
  assert.notEqual(changed.enrollment.id, student.enrollment.id);
  assert.equal(changed.enrollment.classId, deps.nextClass!.id);
  assert.equal(changed.enrollment.sectionId, deps.section!.id);
  assert.equal(publisher.events[0]?.type, "academics.student.enrollment-changed.v1");
  assert.equal(
    (publisher.events[0]?.data as { previousEnrollmentId: string }).previousEnrollmentId,
    student.enrollment.id,
  );
});
test("rejects a section that does not belong to the selected class", async () => {
  const deps = await dependencies(),
    student = await createStudentFromAdmission(
      { ...input, classId: deps.academicClass!.id },
      "tenant_one",
      deps,
    );
  await assert.rejects(
    () =>
      changeStudentEnrollment(
        student.id,
        {
          campusId: "campus_1",
          academicYearId: "year_2026",
          classId: deps.academicClass!.id,
          sectionId: deps.section!.id,
          reason: "Correction",
        },
        context(),
        { ...deps, publisher: new InMemoryEventPublisher() },
      ),
    /section does not belong/,
  );
});
test("keeps exactly one class representative within the selected section", async () => {
  const deps = await dependencies();
  const first = await createStudentFromAdmission(
    {
      ...input,
      admissionApplicationId: "representative_application_1",
      admissionNumber: "ADM/26-27/0201",
      studentName: "Aarav Rao",
      phone: "9876543201",
      classId: deps.nextClass!.id,
      sectionId: deps.section!.id,
    },
    "tenant_one",
    deps,
  );
  const second = await createStudentFromAdmission(
    {
      ...input,
      admissionApplicationId: "representative_application_2",
      admissionNumber: "ADM/26-27/0202",
      studentName: "Diya Rao",
      phone: "9876543202",
      classId: deps.nextClass!.id,
      sectionId: deps.section!.id,
    },
    "tenant_one",
    deps,
  );
  const selection = {
    campusId: "campus_1",
    academicYearId: "year_2026",
    classId: deps.nextClass!.id,
    sectionId: deps.section!.id,
  };

  await setClassRepresentative({ ...selection, studentId: first.id }, context(), deps);
  const assigned = await setClassRepresentative(
    { ...selection, studentId: second.id },
    context(),
    deps,
  );
  assert.equal(assigned.id, second.id);
  assert.equal(assigned.enrollment.isClassRepresentative, true);

  const students = await deps.repository.list("tenant_one", selection);
  assert.equal(
    students.find((item) => item.student.id === first.id)?.enrollment.isClassRepresentative,
    false,
  );
  assert.equal(
    students.find((item) => item.student.id === second.id)?.enrollment.isClassRepresentative,
    true,
  );
  assert.equal(students.filter((item) => item.enrollment.isClassRepresentative).length, 1);
});
test("direct edits cannot bypass the campus transfer and finance workflow", async () => {
  const deps = await dependencies(),
    publisher = new InMemoryEventPublisher();
  await deps.classes.create("tenant_one", {
    campusId: "campus_2",
    programId: "program_2",
    name: "Class 10",
    code: "DEST-CLASS-010",
  });
  const destinationClass = await deps.classes.getByCode("tenant_one", "campus_2", "DEST-CLASS-010");
  await deps.sections.create("tenant_one", {
    campusId: "campus_2",
    programId: "program_2",
    classId: destinationClass!.id,
    name: "Section B",
    code: "DEST-SEC-002",
  });
  const destinationSection = await deps.sections.getByCode(
    "tenant_one",
    "campus_2",
    "DEST-SEC-002",
  );
  const student = await createStudentFromAdmission(
    { ...input, classId: deps.academicClass!.id },
    "tenant_one",
    deps,
  );
  await assert.rejects(
    changeStudentEnrollment(
      student.id,
      {
        campusId: "campus_2",
        academicYearId: "year_2026",
        classId: destinationClass!.id,
        sectionId: destinationSection!.id,
        reason: "Family relocation approved by administration",
      },
      context(),
      { ...deps, publisher },
    ),
    /Use Campus transfers/,
  );
  assert.equal(publisher.events.length, 0);
  assert.equal(
    (await deps.repository.getById("tenant_one", student.id))?.enrollment.id,
    student.enrollment.id,
  );
});
test("generates missing registration numbers for the selected class", async () => {
  const deps = await dependencies();
  const publisher = new InMemoryEventPublisher();
  const student = await createStudentFromAdmission(
    { ...input, classId: deps.academicClass!.id },
    "tenant_one",
    deps,
  );
  await deps.repository.setRegistrationNumber("tenant_one", student.id, "");
  const result = await generateClassRegistrationNumbers(
    {
      campusId: "campus_1",
      academicYearId: "year_2026",
      classId: deps.academicClass!.id,
      clientRequestId: "registration_batch_1",
    },
    context(),
    {
      ...deps,
      publisher,
      numberIssuer: async () => "REG/26-27/CLASS-010/000001",
    },
  );
  assert.equal(result.updated, 1);
  assert.equal(result.students[0]?.registrationNumber, "REG/26-27/CLASS-010/000001");
  assert.equal(publisher.events.length, 1);
  assert.equal(
    (publisher.events[0]?.data as StudentProfileUpdatedEvent["data"]).registrationNumber,
    "REG/26-27/CLASS-010/000001",
  );
});
test("generates and regenerates roll numbers only inside the selected section", async () => {
  const deps = await dependencies(),
    publisher = new InMemoryEventPublisher();
  const student = await createStudentFromAdmission(
    { ...input, classId: deps.academicClass!.id },
    "tenant_one",
    deps,
  );
  await changeStudentEnrollment(
    student.id,
    {
      campusId: "campus_1",
      academicYearId: "year_2026",
      classId: deps.nextClass!.id,
      sectionId: deps.section!.id,
      reason: "Promoted",
    },
    context(),
    { ...deps, publisher },
  );
  let next = 0;
  const numberIssuer = async () => String(++next).padStart(2, "0");
  const generated = await generateSectionRollNumbers(
    {
      campusId: "campus_1",
      academicYearId: "year_2026",
      classId: deps.nextClass!.id,
      sectionId: deps.section!.id,
      regenerate: false,
      clientRequestId: "roll_batch_1",
    },
    context(),
    { ...deps, numberIssuer },
  );
  assert.equal(generated.updated, 1);
  assert.equal(generated.students[0]?.enrollment.rollNumber, "01");
  const regenerated = await generateSectionRollNumbers(
    {
      campusId: "campus_1",
      academicYearId: "year_2026",
      classId: deps.nextClass!.id,
      sectionId: deps.section!.id,
      regenerate: true,
      clientRequestId: "roll_batch_2",
    },
    context(),
    { ...deps, numberIssuer },
  );
  assert.equal(regenerated.updated, 1);
  assert.equal(regenerated.students[0]?.enrollment.rollNumber, "02");
});

test("concurrent portal requests share startup and recover from one failed repository initialization", async () => {
  let attempts = 0;
  const create = studentRepositoryProvider(async () => {
    if (++attempts === 1) throw new Error("Index build interrupted");
    return new InMemoryStudentRepository();
  });
  const parallel = await Promise.allSettled([create(), create()]);
  assert.deepEqual(
    parallel.map((t) => t.status),
    ["rejected", "rejected"],
  );
  assert.equal(attempts, 1);
  const [first, second] = await Promise.all([create(), create()]);
  assert.equal(first, second);
  assert.equal(attempts, 2);
});

test("four degree intakes share a year, preserve placements and isolate school and PU programmes", async () => {
  const ctx = context(),
    store = new InMemoryPlanningStore(),
    tid = "tenant_one",
    programId = "program_1",
    campusId = "campus_1";
  const user = ctx.authContext!.user!;
  user.permissions!.push("academics.programs.update");
  user.scopes![0]!.permissions!.push("academics.programs.update");
  const students = await dependencies();
  const ids = [
    students.academicClass!.id,
    students.nextClass!.id,
    ...[3, 4, 5, 6, 7, 8].map((i) => "class" + i),
  ];
  for (const id of [programId, ...ids])
    await store.insert(id === programId ? "academics_programs" : "academics_classes", tid, {
      _id: id,
      id,
      tenantId: tid,
      campusId,
      programId,
      status: "ACTIVE",
      academicUnitId: "degree",
    });
  let type = "SCHOOL";
  const refs = {
    getProgramUnit: async () => ({ campusId, status: "ACTIVE", type }),
    getAcademicYear: async (_: string, id: string) => ({
      startDate: id + "-06-01",
      endDate: Number(id) + 1 + "-05-31",
    }),
  } as unknown as PlanningReferenceReader;
  const save = (year: number, version: number) =>
    saveDegreeBatch(
      {
        admissionYear: year,
        programId,
        version,
        durationYears: 4,
        semesters: [0, 1].map((i) => ({
          classId: ids[version * 2 + i],
          academicYearId: String(year + version),
          startDate: i ? year + version + 1 + "-01-01" : year + version + "-06-01",
          endDate: i ? year + version + 1 + "-05-31" : year + version + "-12-31",
        })),
      },
      ctx,
      { store, refs },
    );
  for (type of ["SCHOOL", "PU"]) await assert.rejects(() => save(2021, 0), /degree programme/);
  type = "DEGREE";
  for (let year = 2021; year <= 2024; year++) {
    for (let version = 0; version < 4; version++) await save(year, version);
    const i = 2 * (2024 - year);
    const result = await resolveDegreePlacement(store, tid, programId, {
      classId: ids[i]!,
      academicYearId: "2024",
    });
    assert.equal(result?.studyYear, 2025 - year);
    assert.equal(result?.semesterNumber, i + 1);
    assert.equal(result?.batchName, year + "–" + (year + 4));
  }
  await assert.rejects(() => save(2024, 0), /Refresh/);
  const deps = { ...students, degreeStore: store, publisher: new InMemoryEventPublisher() };
  const student = await createStudentFromAdmissionUseCase(
    { ...input, classId: ids[0], academicYearId: "2021" },
    tid,
    deps,
  );
  const original = student.enrollment.degree!;
  assert.equal(original.semesterNumber, 1);
  const move = {
    campusId,
    academicYearId: "2021",
    classId: ids[1],
    batchId: original.batchId,
    semesterNumber: 2,
    expectedEnrollmentId: student.enrollment.id,
    reason: "Semester complete",
  };
  const second = await changeStudentEnrollment(student.id, move, ctx, deps);
  assert.equal(second.enrollment.degree?.batchId, original.batchId);
  assert.equal(second.enrollment.degree?.semesterNumber, 2);
  const filtered = await listStudentPage(
    ctx,
    { campusId, academicYearId: "2021", batchId: original.batchId, semesterNumber: 1 },
    deps,
  );
  assert.equal(filtered.total, 0);
  assert.deepEqual(filtered.degreeOptions, [
    {
      batchId: original.batchId,
      batchName: original.batchName,
      classId: ids[1],
      semesterNumber: 2,
      studyYear: 1,
    },
  ]);
  const otherClass = await listStudentPage(
    ctx,
    { campusId, academicYearId: "2021", classId: ids[0] },
    deps,
  );
  assert.deepEqual(otherClass.degreeOptions, []);
  await assert.rejects(() => changeStudentEnrollment(student.id, move, ctx, deps), /Refresh/);
  await assert.rejects(
    () =>
      resolveDegreePlacement(
        store,
        tid,
        programId,
        { academicYearId: "2022", classId: ids[3]! },
        original,
      ),
    /one semester/,
  );
  await assert.rejects(
    () =>
      resolveDegreePlacement(
        store,
        tid,
        programId,
        { academicYearId: "2022", classId: ids[0]! },
        original,
      ),
    /original admission/,
  );
  const next = await resolveDegreePlacement(
    store,
    tid,
    programId,
    { academicYearId: "2022", classId: ids[2]! },
    second.enrollment.degree,
  );
  assert.equal(next?.studyYear, 2);
  assert.equal(next?.batchId, original.batchId);
  assert.equal((await deps.repository.degreeHistory(tid, student.id)).length, 2);
  assert.equal(
    (await deps.repository.listPage(tid, { batchId: original.batchId, semesterNumber: 1 })).total,
    0,
  );
  assert.equal(
    (await deps.repository.listPage(tid, { batchId: original.batchId, semesterNumber: 2 })).total,
    1,
  );
  const base = { ...move, expectedEnrollmentId: second.enrollment.id };
  await assert.rejects(
    () => changeStudentEnrollment(student.id, { ...base, degreeAction: "COMPLETE" }, ctx, deps),
    /final semester/,
  );
  const paused = await changeStudentEnrollment(
    student.id,
    { ...base, degreeAction: "BREAK" },
    ctx,
    deps,
  );
  assert.equal(paused.status, "INACTIVE");
  assert.equal(paused.enrollment.status, "ON_BREAK");
  await assert.rejects(
    () => changeStudentEnrollment(student.id, base, ctx, deps),
    /cannot be changed/,
  );
  const resumed = await changeStudentEnrollment(
    student.id,
    { ...base, degreeAction: "RESUME", academicYearId: "2022" },
    ctx,
    deps,
  );
  assert.equal(resumed.status, "ACTIVE");
  assert.equal(resumed.enrollment.degree?.batchId, original.batchId);
  assert.equal(resumed.enrollment.degree?.calendarYear, 2022);
  assert.equal(resumed.enrollment.degree?.semesterNumber, 2);
  await assert.rejects(
    () =>
      changeStudentEnrollment(
        student.id,
        { ...base, degreeAction: "RESUME", academicYearId: "2022" },
        ctx,
        deps,
      ),
    /Refresh/,
  );
  const repeat = await changeStudentEnrollment(
    student.id,
    {
      ...base,
      expectedEnrollmentId: resumed.enrollment.id,
      degreeAction: "REPEAT",
      academicYearId: "2023",
    },
    ctx,
    deps,
  );
  assert.equal(repeat.enrollment.degree?.entry, "REPEAT");
  assert.equal(repeat.enrollment.degree?.batchId, original.batchId);
  assert.equal((await deps.repository.degreeHistory(tid, student.id))[1]?.status, "INTERRUPTED");
});

for (const type of ["SCHOOL", "PU"])
  test(
    type +
      " academic promotion needs an approved next year, saves history and rejects stale submissions",
    async () => {
      const deps = await dependencies(),
        tenantId = "tenant_one",
        publisher = new InMemoryEventPublisher();
      const student = await createStudentFromAdmission(
        { ...input, classId: deps.academicClass!.id },
        tenantId,
        deps,
      );
      const degreeStore = new InMemoryPlanningStore();
      await degreeStore.insert("academics_programs", tenantId, {
        id: "program_1",
        _id: "program_1",
        tenantId,
        status: "ACTIVE",
        academicUnitId: "unit",
        campusId: "campus_1",
      });
      const references = {
        getProgramUnit: async () => ({ type, status: "ACTIVE", campusId: "campus_1" }),
        listAcademicYears: async () =>
          [2028, 2026, 2027].map((year) => ({
            id: "year_" + year,
            _id: "year_" + year,
            tenantId,
            startDate: year + "-06-01",
            endDate: year + 1 + "-05-31",
            status: year === 2026 ? "ACTIVE" : "DRAFT",
          })),
      };
      const dependenciesWithYears = { ...deps, degreeStore, publisher, references };
      const placement = {
        campusId: "campus_1",
        academicYearId: "year_2027",
        classId: deps.nextClass!.id,
        expectedEnrollmentId: student.enrollment.id,
        reason: "Annual promotion approved",
        promotionOutcome: "PROMOTE",
        academicApprovalConfirmed: true,
      };
      const apply = (overrides: Record<string, unknown>) =>
        changeStudentEnrollment(
          student.id,
          { ...placement, ...overrides },
          context(),
          dependenciesWithYears,
        );
      await assert.rejects(apply({ academicApprovalConfirmed: false }));
      await assert.rejects(apply({ academicYearId: "year_2028" }), /next academic year/);
      await assert.rejects(apply({ promotionOutcome: "REPEAT" }), /Repeat/);
      await assert.rejects(apply({ expectedEnrollmentId: "stale" }), /Placement changed/);
      const next = await apply({});
      assert.equal(next.enrollment.academicYearId, placement.academicYearId);
      assert.equal(next.enrollment.sectionId, undefined);
      assert.equal((await apply({})).enrollment.id, next.enrollment.id);
      assert.equal(publisher.events[0]?.id, publisher.events[1]?.id);
      await assert.rejects(apply({ sectionId: deps.section!.id }), /Placement changed/);
      await assert.rejects(
        apply({
          academicYearId: "year_2028",
          expectedEnrollmentId: next.enrollment.id,
          classId: deps.academicClass!.id,
        }),
        /next level/,
      );
      const repeated = await apply({
        academicYearId: "year_2028",
        expectedEnrollmentId: next.enrollment.id,
        promotionOutcome: "REPEAT",
      });
      assert.equal(repeated.enrollment.classId, next.enrollment.classId);
      const history = await enrollmentHistory(student.id, context(), deps);
      assert.deepEqual(
        history.map((row) => row.status),
        ["COMPLETED", "COMPLETED", "ACTIVE"],
      );
      assert.deepEqual(
        history.map((row) => row.promotionOutcome),
        [undefined, "PROMOTE", "REPEAT"],
      );
      assert.equal(
        (await deps.repository.getById(tenantId, student.id))?.enrollment.promotion
          ?.fromEnrollmentId,
        next.enrollment.id,
      );
    },
  );

test("school and PU level recognition never guesses an unfamiliar class", async () => {
  const { isNextClass } = await import("../study-level");
  assert.equal(isNextClass("UKG", "Grade 1"), true);
  assert.equal(isNextClass("Class 10", "1st Year"), true);
  assert.equal(isNextClass("I PU", "II PU"), true);
  assert.equal(isNextClass("Grade 2", "Grade 4"), false);
  assert.equal(isNextClass("Semester 1", "Semester 2"), false);
});

test("a withdrawal keeps the student searchable, ends roster access and is retry safe", async () => {
  const deps = await dependencies();
  const st = await createStudentFromAdmission(
    { ...input, classId: deps.academicClass!.id },
    "tenant_one",
    deps,
  );
  const payload = {
    withdraw: true,
    campusId: st.enrollment.campusId,
    academicYearId: st.enrollment.academicYearId,
    classId: st.enrollment.classId,
    sectionId: st.enrollment.sectionId,
    expectedEnrollmentId: st.enrollment.id,
    reason: "Left the institution",
  };
  const submit = (changes = {}) =>
    changeStudentEnrollment(st.id, { ...payload, ...changes }, context(), deps);
  await assert.rejects(submit({ expectedEnrollmentId: "stale" }), /changed/);
  await assert.rejects(submit({ reason: "" }));
  const row = await submit();
  assert.equal(row.status, "INACTIVE");
  assert.equal(row.enrollment.status, "WITHDRAWN");
  assert.equal((await submit()).id, st.id);
  assert.equal((await deps.repository.list("tenant_one", { status: "ACTIVE" })).length, 0);
  assert.equal((await deps.repository.list("tenant_one", { status: "INACTIVE" })).length, 1);
});

test("only authorized next-year Class 10 to PU moves can change campus and retain one enrollment", async () => {
  const deps = await dependencies(),
    tid = "tenant_one";
  const st = await createStudentFromAdmission(
    { ...input, classId: deps.academicClass!.id },
    tid,
    deps,
  );
  const target = await deps.classes.create(tid, {
    campusId: "south",
    programId: "pu",
    name: "I PUC",
    code: "PU1",
  });
  const store = new InMemoryPlanningStore();
  for (const [id, campusId] of [
    ["program_1", "campus_1"],
    ["pu", "south"],
  ] as const)
    await store.insert("academics_programs", tid, {
      id,
      _id: id,
      tenantId: tid,
      status: "ACTIVE",
      campusId,
      academicUnitId: id,
    });
  const refs = {
    listCampuses: async () => [{ id: "south", _id: "south", tenantId: tid, status: "ACTIVE" }],
    getProgramUnit: async (_: string, id: string) => ({
      type: id === "pu" ? "PU" : "SCHOOL",
      campusId: id === "pu" ? "south" : "campus_1",
      status: "ACTIVE",
    }),
    listAcademicYears: async () =>
      [2026, 2027].map((year) => ({
        id: "year_" + year,
        _id: "year_" + year,
        tenantId: tid,
        startDate: year + "-06-01",
        endDate: year + 1 + "-05-31",
        status: "ACTIVE",
      })),
  };
  const ctx = context(),
    user = ctx.authContext!.user!;
  const perform = (extras = {}) =>
    changeStudentEnrollment(
      st.id,
      {
        expectedEnrollmentId: st.enrollment.id,
        academicYearId: "year_2027",
        campusId: "south",
        classId: target.id,
        reason: "Approved progression to First PUC",
        promotionOutcome: "PROMOTE",
        academicApprovalConfirmed: true,
        ...extras,
      },
      ctx,
      { ...deps, degreeStore: store, references: refs, publisher: new InMemoryEventPublisher() },
    );
  await assert.rejects(perform(), /permission/);
  user.permissions.push("academics.campus-transfer.create");
  user.scopes![0]!.permissions!.push("academics.campus-transfer.create");
  await assert.rejects(perform({ academicYearId: "year_2026" }), /Campus transfers/);
  await assert.rejects(perform({ promotionOutcome: "CUSTOM" }), /Campus transfers/);
  const moved = await perform();
  assert.equal(moved.enrollment.campusId, "south");
  assert.equal((await perform()).enrollment.id, moved.enrollment.id);
  assert.equal((await deps.repository.enrollmentHistory(tid, st.id)).length, 2);
});
