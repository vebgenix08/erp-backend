import test from "node:test";
import assert from "node:assert/strict";
import { resolveAuthFromRequest } from "@school-erp/auth";
import { ConflictError, ForbiddenError, ValidationError } from "@school-erp/errors";
import { InMemoryEventPublisher, type StudentEnrollmentChangedEvent } from "@school-erp/events";
import { resolveTenantFromRequest } from "@school-erp/tenancy";
import { InMemoryApplicationRepository } from "../application.repository";
import {
  approveApplication,
  cancelApplication,
  checkApplicationDuplicates,
  confirmApplication as confirmApplicationUseCase,
  createApplication,
  getApplication,
  listApplicationPage,
  listApplications,
  rejectApplication,
  submitApplication,
  syncAdmissionPlacement,
  updateApplication,
} from "../application.service";

const allPermissions =
  "admissions.application.read admissions.application.create admissions.application.update admissions.application.approve admissions.admission.confirm";
function context(tenantId = "tenant_alpha") {
  const request = {
    requestId: "request_1",
    headers: {
      "x-user-id": "admission_officer_1",
      "x-user-permissions": allPermissions,
      "x-tenant-id": tenantId,
    },
  };
  const authContext = resolveAuthFromRequest(request);
  if (authContext.user) {
    authContext.user.scopes = [
      {
        assignmentId: "assignment_tenant_test",
        roleId: "role_tenant_test",
        roleCode: "TENANT_ADMIN",
        scope: { scopeType: "TENANT" },
        permissions: [...authContext.user.permissions],
      },
    ];
  }
  return {
    tenantContext: resolveTenantFromRequest(request),
    authContext,
    requestId: request.requestId,
  };
}
function scopedContext(scope: {
  scopeType: "CAMPUS" | "PROGRAM" | "CLASS" | "SECTION";
  [key: string]: unknown;
}) {
  const result = context();
  if (result.authContext.user) {
    result.authContext.user.scopes = [
      {
        assignmentId: "assignment_scoped_test",
        roleId: "role_scoped_test",
        roleCode: "ADMISSION_OFFICER",
        scope,
        permissions: [...result.authContext.user.permissions],
      },
    ];
  }
  return result;
}
function input(overrides: Record<string, unknown> = {}) {
  return {
    campusId: "campus_main",
    academicYearId: "2026-2027",
    academicTargetId: "class_10",
    sectionId: "section_a",
    studentName: "Aarav Sharma",
    phone: "+919876543210",
    parentName: "Meera Sharma",
    templateId: "admission_template",
    templateVersion: 4,
    documents: [],
    ...overrides,
  };
}

const validPlacementReader = {
  async getPlacement(_tenantId: string, classId: string, sectionId: string) {
    return {
      academicClass: {
        id: classId,
        campusId: "campus_main",
        programId: "program_primary",
        status: "ACTIVE" as const,
      },
      section: {
        id: sectionId,
        campusId: "campus_main",
        programId: "program_primary",
        classId,
        status: "ACTIVE" as const,
      },
    };
  },
};

function confirmApplication(
  id: Parameters<typeof confirmApplicationUseCase>[0],
  value: Parameters<typeof confirmApplicationUseCase>[1],
  auth: Parameters<typeof confirmApplicationUseCase>[2],
  deps?: Parameters<typeof confirmApplicationUseCase>[3],
) {
  return confirmApplicationUseCase(id, value, auth, {
    ...(deps ?? {}),
    placementReader: deps?.placementReader ?? validPlacementReader,
  });
}

test("application remains an unnumbered tenant-scoped draft until submission", async () => {
  const repository = new InMemoryApplicationRepository();
  const created = await createApplication(
    input({
      customFields: { bloodGroup: "O+" },
      documents: [
        {
          fileId: "file_birth",
          documentType: "BIRTH_CERTIFICATE",
          fileName: "birth-certificate.pdf",
        },
      ],
    }),
    context(),
    { repository },
  );
  assert.equal(created.status, "DRAFT");
  assert.equal(created.applicationNumber, undefined);
  assert.equal(created.tenantId, "tenant_alpha");
  assert.equal(created.templateVersion, 4);
  assert.equal(created.documents[0]?.fileId, "file_birth");
  const submitted = await submitApplication(created.id, context(), {
    repository,
  });
  assert.equal(submitted.status, "SUBMITTED");
  assert.equal(submitted.applicationNumber, "APP/26-27/0001");
  assert.equal(submitted.stageHistory.length, 2);
});

test("application can be created without parent or guardian details", async () => {
  const repository = new InMemoryApplicationRepository();
  const created = await createApplication(
    input({ parentName: undefined, parentPhone: undefined }),
    context(),
    { repository },
  );
  assert.equal(created.parentName, undefined);
  assert.equal(created.parentPhone, undefined);
});

test("application pages expose filtered totals and remain tenant isolated", async () => {
  const repository = new InMemoryApplicationRepository();
  for (let index = 1; index <= 12; index += 1) {
    await createApplication(
      input({ studentName: `Applicant ${String(index).padStart(2, "0")}` }),
      context(),
      { repository },
    );
  }
  await createApplication(
    input({ studentName: "Other Tenant Applicant" }),
    context("tenant_other"),
    { repository },
  );

  const first = await listApplicationPage(
    context(),
    { repository },
    {
      page: 1,
      pageSize: 10,
      search: "Applicant",
    },
  );
  const second = await listApplicationPage(
    context(),
    { repository },
    {
      page: 2,
      pageSize: 10,
      search: "Applicant",
    },
  );

  assert.equal(first.total, 12);
  assert.equal(first.totalPages, 2);
  assert.equal(first.items.length, 10);
  assert.equal(second.items.length, 2);
  assert.ok(first.items.every((item) => item.tenantId === "tenant_alpha"));
});

test("campus-scoped admission permissions filter paginated results and block cross-campus access", async () => {
  const repository = new InMemoryApplicationRepository();
  await createApplication(
    input({ studentName: "Aarav Campus One", campusId: "campus_one" }),
    context(),
    {
      repository,
    },
  );
  const otherCampus = await createApplication(
    input({ studentName: "Diya Campus Two", campusId: "campus_two" }),
    context(),
    { repository },
  );
  const scoped = scopedContext({ scopeType: "CAMPUS", campusIds: ["campus_one"] });

  const page = await listApplicationPage(scoped, { repository }, { page: 1, pageSize: 25 });
  assert.equal(page.total, 1);
  assert.equal(page.items[0]?.studentName, "Aarav Campus One");
  await assert.rejects(
    () => getApplication(otherCampus.id, scoped, { repository }),
    ForbiddenError,
  );
  await assert.rejects(
    () => updateApplication(otherCampus.id, { studentName: "Changed" }, scoped, { repository }),
    ForbiddenError,
  );
  await assert.rejects(
    () => createApplication(input({ campusId: "campus_two" }), scoped, { repository }),
    ForbiddenError,
  );
});

test("program-scoped admission access expands only to classes in the assigned campus and program", async () => {
  const repository = new InMemoryApplicationRepository();
  await createApplication(
    input({ studentName: "Program A", academicTargetId: "class_a" }),
    context(),
    {
      repository,
    },
  );
  await createApplication(
    input({ studentName: "Program B", academicTargetId: "class_b" }),
    context(),
    {
      repository,
    },
  );
  const scoped = scopedContext({
    scopeType: "PROGRAM",
    campusIds: ["campus_main"],
    programIds: ["program_a"],
  });
  const scopeReader = {
    async listForPrograms(_tenantId: string, campusIds: string[], programIds: string[]) {
      assert.deepEqual(campusIds, ["campus_main"]);
      assert.deepEqual(programIds, ["program_a"]);
      return [{ id: "class_a", campusId: "campus_main", programId: "program_a" }];
    },
  };

  const page = await listApplicationPage(
    scoped,
    { repository, scopeReader },
    { page: 1, pageSize: 25 },
  );
  assert.equal(page.total, 1);
  assert.equal(page.items[0]?.studentName, "Program A");
});

test("application pages filter by class, section, and inclusive creation dates", async () => {
  const repository = new InMemoryApplicationRepository();
  const beforeCreation = new Date(Date.now() - 1_000);
  await createApplication(
    input({ studentName: "Aarav Sharma", academicTargetId: "class_10", sectionId: "section_a" }),
    context(),
    { repository },
  );
  await createApplication(
    input({ studentName: "Diya Nair", academicTargetId: "class_10", sectionId: "section_b" }),
    context(),
    { repository },
  );
  const afterCreation = new Date(Date.now() + 1_000);

  const page = await listApplicationPage(
    context(),
    { repository },
    {
      academicTargetId: "class_10",
      sectionId: "section_a",
      createdFrom: beforeCreation,
      createdTo: afterCreation,
      page: 1,
      pageSize: 25,
    },
  );

  assert.equal(page.total, 1);
  assert.equal(page.items[0]?.studentName, "Aarav Sharma");
});

test("submission resolves and snapshots the Settings-owned academic year code", async () => {
  const repository = new InMemoryApplicationRepository();
  const created = await createApplication(
    input({ academicYearId: "academic_year_8f18a2" }),
    context(),
    { repository },
  );
  const submitted = await submitApplication(created.id, context(), {
    repository,
    academicYears: {
      getCode: async (tenantId, academicYearId) => {
        assert.equal(tenantId, "tenant_alpha");
        assert.equal(academicYearId, "academic_year_8f18a2");
        return "26-27";
      },
    },
  });
  assert.equal(submitted.applicationNumber, "APP/26-27/0001");
  assert.equal(submitted.academicYearCode, "26-27");
});

test("application numbers increment independently for each tenant and academic year", async () => {
  const repository = new InMemoryApplicationRepository();
  const first = await createApplication(
    input({ studentName: "Aarav Sharma" }),
    context("tenant_alpha"),
    { repository },
  );
  const second = await createApplication(
    input({ studentName: "Diya Nair" }),
    context("tenant_alpha"),
    { repository },
  );
  const other = await createApplication(
    input({ studentName: "Kabir Khan" }),
    context("tenant_beta"),
    { repository },
  );
  assert.equal(
    (await submitApplication(first.id, context("tenant_alpha"), { repository })).applicationNumber,
    "APP/26-27/0001",
  );
  assert.equal(
    (
      await submitApplication(second.id, context("tenant_alpha"), {
        repository,
      })
    ).applicationNumber,
    "APP/26-27/0002",
  );
  assert.equal(
    (await submitApplication(other.id, context("tenant_beta"), { repository })).applicationNumber,
    "APP/26-27/0001",
  );
});

test("only drafts can be edited and only submitted applications can be reviewed", async () => {
  const repository = new InMemoryApplicationRepository(),
    created = await createApplication(input(), context(), { repository });
  const edited = await updateApplication(created.id, { parentName: "Arun Sharma" }, context(), {
    repository,
  });
  assert.equal(edited.parentName, "Arun Sharma");
  await assert.rejects(
    () => approveApplication(created.id, {}, context(), { repository }),
    ConflictError,
  );
  await submitApplication(created.id, context(), { repository });
  await assert.rejects(
    () =>
      updateApplication(created.id, { studentName: "Changed" }, context(), {
        repository,
      }),
    ConflictError,
  );
  const approved = await approveApplication(
    created.id,
    { remarks: "Documents verified" },
    context(),
    { repository },
  );
  assert.equal(approved.status, "APPROVED");
  assert.equal(approved.reviews[0]?.remarks, "Documents verified");
  assert.equal(approved.approvedBy, "admission_officer_1");
});

test("pending applications can receive a class before confirmation, but confirmed placement is locked", async () => {
  const repository = new InMemoryApplicationRepository();
  const created = await createApplication(input(), context(), { repository });
  await submitApplication(created.id, context(), { repository });
  await approveApplication(created.id, {}, context(), { repository });
  const approvedRecord = (await repository.getById("tenant_alpha", created.id))!;
  const legacyWithoutClass = { ...approvedRecord, academicTargetId: "" };
  await repository.replace("tenant_alpha", legacyWithoutClass);

  await assert.rejects(
    () => confirmApplication(created.id, {}, context(), { repository }),
    ConflictError,
  );
  const assigned = await updateApplication(
    created.id,
    { academicTargetId: "class_11", sectionId: "section_a" },
    context(),
    { repository },
  );
  assert.equal(assigned.academicTargetId, "class_11");
  assert.equal(assigned.sectionId, "section_a");

  const confirmed = await confirmApplication(
    created.id,
    { duplicateReviewAcknowledged: true },
    context(),
    { repository, eventPublisher: new InMemoryEventPublisher() },
  );
  assert.equal(confirmed.status, "CONFIRMED");
  await assert.rejects(
    () =>
      updateApplication(created.id, { academicTargetId: "class_12" }, context(), { repository }),
    ConflictError,
  );
});

test("admission can be confirmed with an active class and no section", async () => {
  const repository = new InMemoryApplicationRepository();
  const created = await createApplication(input({ sectionId: "" }), context(), { repository });
  await submitApplication(created.id, context(), { repository });
  await approveApplication(created.id, {}, context(), { repository });
  const publisher = new InMemoryEventPublisher();

  await confirmApplication(created.id, {}, context(), { repository, eventPublisher: publisher });

  const stored = await repository.getById("tenant_alpha", created.id);
  assert.equal(stored?.status, "CONFIRMED");
  assert.equal(publisher.events.length, 1);
});

test("admission rejects inactive or mismatched class and section references", async () => {
  const invalidPlacements = [
    {
      name: "inactive class",
      academicClass: {
        id: "class_10",
        campusId: "campus_main",
        programId: "program_primary",
        status: "INACTIVE" as const,
      },
      section: {
        id: "section_a",
        campusId: "campus_main",
        programId: "program_primary",
        classId: "class_10",
        status: "ACTIVE" as const,
      },
      message: /select an active class from this campus/,
    },
    {
      name: "class from another campus",
      academicClass: {
        id: "class_10",
        campusId: "campus_other",
        programId: "program_primary",
        status: "ACTIVE" as const,
      },
      section: {
        id: "section_a",
        campusId: "campus_other",
        programId: "program_primary",
        classId: "class_10",
        status: "ACTIVE" as const,
      },
      message: /select an active class from this campus/,
    },
    {
      name: "inactive section",
      academicClass: {
        id: "class_10",
        campusId: "campus_main",
        programId: "program_primary",
        status: "ACTIVE" as const,
      },
      section: {
        id: "section_a",
        campusId: "campus_main",
        programId: "program_primary",
        classId: "class_10",
        status: "INACTIVE" as const,
      },
      message: /select an active section that belongs to the selected class/,
    },
    {
      name: "section from another campus",
      academicClass: {
        id: "class_10",
        campusId: "campus_main",
        programId: "program_primary",
        status: "ACTIVE" as const,
      },
      section: {
        id: "section_a",
        campusId: "campus_other",
        programId: "program_primary",
        classId: "class_10",
        status: "ACTIVE" as const,
      },
      message: /select an active section that belongs to the selected class/,
    },
    {
      name: "section assigned to another class",
      academicClass: {
        id: "class_10",
        campusId: "campus_main",
        programId: "program_primary",
        status: "ACTIVE" as const,
      },
      section: {
        id: "section_a",
        campusId: "campus_main",
        programId: "program_primary",
        classId: "class_9",
        status: "ACTIVE" as const,
      },
      message: /select an active section that belongs to the selected class/,
    },
    {
      name: "section assigned to another program",
      academicClass: {
        id: "class_10",
        campusId: "campus_main",
        programId: "program_primary",
        status: "ACTIVE" as const,
      },
      section: {
        id: "section_a",
        campusId: "campus_main",
        programId: "program_secondary",
        classId: "class_10",
        status: "ACTIVE" as const,
      },
      message: /select an active section that belongs to the selected class/,
    },
  ];

  for (const invalid of invalidPlacements) {
    const repository = new InMemoryApplicationRepository();
    const publisher = new InMemoryEventPublisher();
    const created = await createApplication(input(), context(), { repository });
    await submitApplication(created.id, context(), { repository });
    await approveApplication(created.id, {}, context(), { repository });

    await assert.rejects(
      () =>
        confirmApplication(created.id, {}, context(), {
          repository,
          eventPublisher: publisher,
          placementReader: {
            async getPlacement() {
              return {
                academicClass: invalid.academicClass,
                section: invalid.section,
              };
            },
          },
        }),
      invalid.message,
      invalid.name,
    );

    assert.equal((await repository.getById("tenant_alpha", created.id))?.status, "APPROVED");
    assert.equal(publisher.events.length, 0);
  }
});

test("rejection requires a reason and records immutable review history", async () => {
  const repository = new InMemoryApplicationRepository(),
    created = await createApplication(input(), context(), { repository });
  await submitApplication(created.id, context(), { repository });
  await assert.rejects(
    () => rejectApplication(created.id, {}, context(), { repository }),
    ValidationError,
  );
  const rejected = await rejectApplication(
    created.id,
    { reason: "Eligibility documents are incomplete" },
    context(),
    { repository },
  );
  assert.equal(rejected.status, "REJECTED");
  assert.equal(rejected.rejectionReason, "Eligibility documents are incomplete");
  assert.equal(rejected.reviews.length, 1);
});

test("retrying an enquiry conversion returns the existing application", async () => {
  const repository = new InMemoryApplicationRepository();
  const first = await createApplication(input({ enquiryId: "enquiry_1" }), context(), {
    repository,
  });
  const retry = await createApplication(
    input({ enquiryId: "enquiry_1", studentName: "Another Name" }),
    context(),
    { repository },
  );
  assert.equal(retry.id, first.id);
  assert.equal(retry.studentName, first.studentName);
  assert.equal((await repository.list("tenant_alpha")).length, 1);
});

test("listing never crosses tenant boundaries and cancellation records its reason", async () => {
  const repository = new InMemoryApplicationRepository();
  const alpha = await createApplication(input(), context("tenant_alpha"), {
    repository,
  });
  await createApplication(input({ studentName: "Diya Nair" }), context("tenant_beta"), {
    repository,
  });
  assert.equal((await listApplications(context("tenant_alpha"), { repository })).length, 1);
  const cancelled = await cancelApplication(
    alpha.id,
    { reason: "Applicant requested cancellation" },
    context("tenant_alpha"),
    { repository },
  );
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(cancelled.cancellationReason, "Applicant requested cancellation");
});

test("only a matching confirmed admission follows the latest class and optional section", async () => {
  const repository = new InMemoryApplicationRepository();
  const publisher = new InMemoryEventPublisher();
  const created = await createApplication(input(), context(), { repository });
  const at = "2026-12-01T12:00:00.000Z";
  const event: StudentEnrollmentChangedEvent = {
    id: "change_1",
    source: "erp.academics",
    type: "academics.student.enrollment-changed.v1",
    occurredAt: at,
    tenantId: created.tenantId,
    data: {
      admissionApplicationId: created.id,
      studentId: "student_1",
      studentName: created.studentName,
      registrationNumber: "registration_1",
      enrollmentId: "enrollment_2",
      previousEnrollmentId: "enrollment_1",
      campusId: created.campusId,
      academicYearId: created.academicYearId,
      programId: "program_primary",
      classId: "class_9",
      enrolledAt: at,
      createdBy: "admin_1",
      reason: "Class correction",
    },
  };
  assert.equal(await syncAdmissionPlacement(event, repository), false);
  await submitApplication(created.id, context(), { repository });
  await approveApplication(created.id, {}, context(), { repository });
  const confirmed = await confirmApplication(created.id, {}, context(), {
    repository,
    eventPublisher: publisher,
  });
  assert.equal(await syncAdmissionPlacement({ ...event, tenantId: "other" }, repository), false);
  for (const mismatch of [
    { campusId: "other" },
    { academicYearId: "2027-2028" },
    { admissionApplicationId: "other" },
  ]) {
    assert.equal(
      await syncAdmissionPlacement({ ...event, data: { ...event.data, ...mismatch } }, repository),
      false,
    );
  }
  await assert.rejects(syncAdmissionPlacement({ ...event, source: "other" }, repository));
  const beforePlacement = (await repository.getById(created.tenantId, created.id))!;
  assert.equal(await syncAdmissionPlacement(event, repository), true);
  assert.equal(await repository.replace(created.tenantId, beforePlacement), null);
  assert.equal(await syncAdmissionPlacement(event, repository), false);
  const after = await getApplication(created.id, context(), { repository });
  assert.equal(after.academicTargetId, "class_9");
  assert.equal(after.sectionId, undefined);
  assert.equal("placementChangedAt" in after, false);
  assert.equal(after.admissionNumber, confirmed.admissionNumber);
  assert.equal(after.confirmedAt, confirmed.confirmedAt);
  assert.deepEqual(after.stageHistory, confirmed.stageHistory);
  assert.equal(
    await syncAdmissionPlacement(
      {
        ...event,
        data: { ...event.data, enrolledAt: "2026-12-02T12:00:00.000Z", sectionId: "section_c" },
      },
      repository,
    ),
    true,
  );
  assert.equal(await syncAdmissionPlacement(event, repository), false);
  assert.equal(
    (await getApplication(created.id, context(), { repository })).sectionId,
    "section_c",
  );
  assert.equal(publisher.events.length, 1);
});

test("confirmation assigns an admission number and publishes one integration event", async () => {
  const repository = new InMemoryApplicationRepository();
  const publisher = new InMemoryEventPublisher();
  const created = await createApplication(input(), context(), { repository });
  await submitApplication(created.id, context(), { repository });
  await approveApplication(created.id, { remarks: "Eligibility verified" }, context(), {
    repository,
  });

  const confirmed = await confirmApplication(created.id, {}, context(), {
    repository,
    eventPublisher: publisher,
  });
  assert.equal(confirmed.status, "CONFIRMED");
  assert.equal(confirmed.admissionNumber, "ADM/26-27/0001");
  assert.equal(publisher.events.length, 1);
  assert.equal(publisher.events[0]?.type, "admissions.admission.confirmed.v1");
  assert.equal(publisher.events[0]?.tenantId, "tenant_alpha");

  const retried = await confirmApplication(created.id, {}, context(), {
    repository,
    eventPublisher: publisher,
  });
  assert.equal(retried.admissionNumber, confirmed.admissionNumber);
  assert.equal(publisher.events.length, 1);
  assert.equal((await repository.getById("tenant_alpha", created.id))?.pendingEvents.length, 0);
});

test("confirmation retains the event when publishing fails", async () => {
  const repository = new InMemoryApplicationRepository();
  const created = await createApplication(input(), context(), { repository });
  await submitApplication(created.id, context(), { repository });
  await approveApplication(created.id, {}, context(), { repository });

  await assert.rejects(
    () =>
      confirmApplication(created.id, {}, context(), {
        repository,
        eventPublisher: {
          publish: async () => {
            throw new Error("event bus unavailable");
          },
        },
      }),
    /event bus unavailable/,
  );

  const stored = await repository.getById("tenant_alpha", created.id);
  assert.equal(stored?.status, "CONFIRMED");
  assert.equal(stored?.pendingEvents.length, 1);

  const publisher = new InMemoryEventPublisher();
  await confirmApplication(created.id, {}, context(), {
    repository,
    eventPublisher: publisher,
  });
  assert.equal(publisher.events.length, 1);
  assert.equal((await repository.getById("tenant_alpha", created.id))?.pendingEvents.length, 0);
});

test("a confirmed admission can safely replay student creation after a worker failure", async () => {
  const repository = new InMemoryApplicationRepository();
  const publisher = new InMemoryEventPublisher();
  const created = await createApplication(input(), context(), { repository });
  await submitApplication(created.id, context(), { repository });
  await approveApplication(created.id, {}, context(), { repository });
  const confirmed = await confirmApplication(created.id, {}, context(), {
    repository,
    eventPublisher: publisher,
  });

  const retried = await confirmApplication(created.id, { retryStudentCreation: true }, context(), {
    repository,
    eventPublisher: publisher,
    placementReader: {
      async getPlacement() {
        throw new Error("confirmed replay must not revalidate current placement");
      },
    },
  });

  assert.equal(retried.status, "CONFIRMED");
  assert.equal(retried.admissionNumber, confirmed.admissionNumber);
  assert.equal(publisher.events.length, 2);
  assert.deepEqual(publisher.events[1]?.data, publisher.events[0]?.data);
  assert.equal((await repository.getById("tenant_alpha", created.id))?.pendingEvents.length, 0);
});

test("potential duplicates require an explicit reviewed acknowledgement", async () => {
  const repository = new InMemoryApplicationRepository();
  const original = await createApplication(
    input({
      studentName: "Aarav Sharma",
      phone: "+91 98765 43210",
      email: "aarav@example.edu",
    }),
    context(),
    { repository },
  );
  await submitApplication(original.id, context(), { repository });
  await approveApplication(original.id, {}, context(), { repository });
  await confirmApplication(original.id, {}, context(), { repository });

  const duplicate = await createApplication(
    input({
      studentName: "Aarav S Sharma",
      phone: "9876543210",
      email: "aarav@example.edu",
    }),
    context(),
    { repository },
  );
  await submitApplication(duplicate.id, context(), { repository });
  await approveApplication(duplicate.id, {}, context(), { repository });
  const check = await checkApplicationDuplicates(duplicate.id, context(), {
    repository,
  });
  assert.equal(check.hasPotentialDuplicates, true);
  assert.deepEqual(check.matches[0]?.reasons, ["PHONE", "EMAIL"]);
  await assert.rejects(
    () => confirmApplication(duplicate.id, {}, context(), { repository }),
    ConflictError,
  );
  const confirmed = await confirmApplication(
    duplicate.id,
    { duplicateReviewAcknowledged: true },
    context(),
    { repository },
  );
  assert.equal(confirmed.status, "CONFIRMED");
});
