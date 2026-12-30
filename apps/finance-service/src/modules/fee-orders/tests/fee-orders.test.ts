import { validateFeeOrderFilter } from "../fee-orders.validator";
import test from "node:test";
import assert from "node:assert/strict";
import type { StudentEnrolledEventData } from "@school-erp/events";
import { InMemoryFeeConfigurationRepository } from "../../fee-configuration/fee-configuration.repository";
import { generateFeeOrderFromEnrollment, unresolvedTransferCharges } from "../fee-orders.service";
import { InMemoryFeeOrderRepository } from "../fee-orders.repository";
import { InMemoryPaymentRepository } from "../../payments/payments.repository";
import { getStudentPortalFeeLedger } from "../../student-portal/student-portal.service";
import { toFeeOrderView } from "../fee-orders.mapper";
import { InMemoryFeeOrderRecoveryRepository } from "../../fee-order-recovery/fee-order-recovery.repository";
import {
  recordFeeOrderFailure,
  retryFeeOrderRecoveriesForMapping,
} from "../../fee-order-recovery/fee-order-recovery.service";

const tenantId = "tenant_alpha";
const student: StudentEnrolledEventData = {
  admissionApplicationId: "application_1",
  studentId: "student_1",
  studentName: "Aarav Sharma",
  registrationNumber: "REG-20262027-00001",
  enrollmentId: "enrollment_1",
  campusId: "campus_main",
  academicYearId: "2026-2027",
  programId: "program_secondary",
  classId: "class_10",
  sectionId: "section_a",
  enrolledAt: "2026-06-01T00:00:00.000Z",
  createdBy: "admission_officer_1",
};

async function configuredRepositories() {
  const configuration = new InMemoryFeeConfigurationRepository();
  const orders = new InMemoryFeeOrderRepository();
  const head = await configuration.createFeeHead(tenantId, "admin_1", {
    name: "Annual Tuition Fee",
    category: "TUITION",
  });
  const schedule = await configuration.createSchedule(tenantId, "admin_1", {
    campusId: student.campusId,
    academicYearId: student.academicYearId,
    name: "Annual collection",
    pattern: "ANNUAL",
    collectionPolicy: "PARTIAL_ALLOWED",
  });
  const structure = await configuration.createStructure(tenantId, "admin_1", {
    campusId: student.campusId,
    academicYearId: student.academicYearId,
    name: "Class 10 Annual Fee",
    components: [{ feeHeadId: head.id, amountMinor: 2_500_001 }],
  });
  await configuration.createMapping(tenantId, "admin_1", {
    campusId: student.campusId,
    academicYearId: student.academicYearId,
    structureId: structure.id,
    scheduleId: schedule.id,
    target: { programId: student.programId, classId: student.classId },
  });
  return { configuration, orders };
}

async function configureTargetCampus(deps: Awaited<ReturnType<typeof configuredRepositories>>) {
  const targetSchedule = await deps.configuration.createSchedule(tenantId, "admin_1", {
    campusId: "campus_north",
    academicYearId: student.academicYearId,
    name: "North annual collection",
    pattern: "ANNUAL",
    collectionPolicy: "PARTIAL_ALLOWED",
  });
  const head = (
    await deps.configuration.snapshot(tenantId, {
      campusId: student.campusId,
      academicYearId: student.academicYearId,
    })
  ).feeHeads[0]!;
  const targetStructure = await deps.configuration.createStructure(tenantId, "admin_1", {
    campusId: "campus_north",
    academicYearId: student.academicYearId,
    name: "North Class 10 Annual Fee",
    components: [{ feeHeadId: head.id, amountMinor: 3_000_000 }],
  });
  await deps.configuration.createMapping(tenantId, "admin_1", {
    campusId: "campus_north",
    academicYearId: student.academicYearId,
    structureId: targetStructure.id,
    scheduleId: targetSchedule.id,
    target: { programId: student.programId, classId: student.classId },
  });
}

test("generates a frozen fee order from the active class mapping", async () => {
  const deps = await configuredRepositories();
  const order = await generateFeeOrderFromEnrollment(student, tenantId, deps);
  assert.equal(order.orderNumber, "FEE-20262027-000001");
  assert.equal(order.totalMinor, 2_500_001);
  assert.equal(order.balanceMinor, 2_500_001);
  assert.equal(order.charges.length, 1);
  assert.equal(
    JSON.stringify(order.charges.map((item) => item.amountMinor)),
    JSON.stringify([2_500_001]),
  );
  assert.equal(
    JSON.stringify(order.charges.map((item) => item.label)),
    JSON.stringify(["Annual Tuition Fee"]),
  );
  assert.equal(order.status, "OPEN");
});

test("student enrollment retries do not duplicate fee liability", async () => {
  const deps = await configuredRepositories();
  const first = await generateFeeOrderFromEnrollment(student, tenantId, deps);
  const retry = await generateFeeOrderFromEnrollment(student, tenantId, deps);
  assert.equal(retry.id, first.id);
  assert.equal((await deps.orders.list(tenantId)).length, 1);
});

test("late section placement follows the student without changing the annual fee ledger", async () => {
  const deps = await configuredRepositories();
  const { sectionId: _section, ...unplaced } = student;
  const order = await generateFeeOrderFromEnrollment(unplaced, tenantId, deps);
  const original = await deps.orders.getById(tenantId, order.id);
  if (!original) throw new Error("missing annual fee order");
  const payment = 500_000;
  const partial = {
    ...original,
    charges: original.charges.map((charge) => ({
      ...charge,
      paidMinor: payment,
      balanceMinor: charge.amountMinor - payment,
    })),
    paidMinor: payment,
    balanceMinor: original.totalMinor - payment,
    status: "PARTIALLY_PAID" as const,
  };
  await deps.orders.replace(tenantId, partial);
  const placement = {
    ...student,
    previousEnrollmentId: student.enrollmentId,
    enrollmentId: "enrollment_section_a",
    enrolledAt: "2026-06-02T00:00:00.000Z",
  };
  const placed = await generateFeeOrderFromEnrollment(placement, tenantId, deps);
  await generateFeeOrderFromEnrollment(placement, tenantId, deps);
  await generateFeeOrderFromEnrollment(unplaced, tenantId, deps);
  const current = await deps.orders.getById(tenantId, order.id);
  assert.deepEqual(current, {
    ...partial,
    updatedAt: new Date(placed.updatedAt),
    enrollmentId: placement.enrollmentId,
    sectionId: student.sectionId,
    enrolledAt: placement.enrolledAt,
  });
  const cleared = {
    ...unplaced,
    previousEnrollmentId: placement.enrollmentId,
    enrollmentId: "enrollment_no_section",
    enrolledAt: "2026-06-03T00:00:00.000Z",
  };
  await generateFeeOrderFromEnrollment(cleared, tenantId, deps);
  await generateFeeOrderFromEnrollment(placement, tenantId, deps);
  const rows = await deps.orders.list(tenantId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.enrollmentId, cleared.enrollmentId);
  assert.equal(rows[0]?.sectionId, undefined);
  assert.equal(rows[0]?.paidMinor, payment);
});

async function configureNewClass(
  deps: Awaited<ReturnType<typeof configuredRepositories>>,
  amountMinor = 2_500_001,
) {
  const scope = { campusId: student.campusId, academicYearId: student.academicYearId };
  const snapshot = await deps.configuration.snapshot(tenantId, scope);
  const structure = await deps.configuration.createStructure(tenantId, "admin_1", {
    ...scope,
    name: "Class 9 Annual Fee",
    components: [{ feeHeadId: snapshot.feeHeads[0]!.id, amountMinor }],
  });
  return deps.configuration.createMapping(tenantId, "admin_1", {
    ...scope,
    structureId: structure.id,
    scheduleId: snapshot.schedules[0]!.id,
    target: { programId: student.programId, classId: "class_9" },
  });
}

const { sectionId: _previousSection, ...withoutSection } = student;
const correction = {
  ...withoutSection,
  previousEnrollmentId: student.enrollmentId,
  enrollmentId: "enrollment_2",
  enrolledAt: "2026-07-03T12:00:00.000Z",
  classId: "class_9",
};

test("a class correction moves a migrated partially paid order and payment filters without rebilling", async () => {
  const deps = await configuredRepositories();
  const mapping = await configureNewClass(deps);
  const first = await generateFeeOrderFromEnrollment(student, tenantId, deps);
  const payments = new InMemoryPaymentRepository(deps.orders);
  const payment = await payments.collect(tenantId, "cashier", {
    studentId: student.studentId,
    method: "CASH",
    idempotencyKey: "partial-payment",
    allocations: [{ feeOrderId: first.id, amountMinor: 1_500_000 }],
  });
  const original = (await deps.orders.getById(tenantId, first.id))!;
  delete original.enrolledAt;
  original.sourceId = "legacy_order";
  await deps.orders.replace(tenantId, original);
  const current = await generateFeeOrderFromEnrollment(correction, tenantId, deps);
  assert.equal(current.classId, correction.classId);
  assert.equal(current.enrollmentId, correction.enrollmentId);
  assert.equal(current.sectionId, undefined);
  assert.equal(current.mappingId, mapping.id);
  assert.equal(current.structureId, mapping.structureId);
  assert.equal(current.structureName, "Class 9 Annual Fee");
  assert.equal(current.status, "PARTIALLY_PAID");
  assert.equal(current.id, original.id);
  assert.equal(current.sourceId, original.sourceId);
  assert.equal(current.orderNumber, original.orderNumber);
  assert.deepEqual(current.charges, original.charges);
  assert.equal(current.balanceMinor, original.balanceMinor);
  assert.equal(current.paidMinor, payment.amountMinor);
  assert.deepEqual(await payments.getById(tenantId, payment.id), payment);
  assert.equal((await payments.listPage(tenantId, { classId: student.classId })).total, 0);
  assert.equal((await payments.listPage(tenantId, { classId: correction.classId })).total, 1);
  await generateFeeOrderFromEnrollment(correction, tenantId, deps);
  await generateFeeOrderFromEnrollment(student, tenantId, deps);
  const rows = await deps.orders.list(tenantId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.classId, correction.classId);
});

test("non-equivalent fees require review, even on retry, without changing a paid order", async () => {
  const deps = await configuredRepositories();
  await configureNewClass(deps, 2_000_000);
  const first = await generateFeeOrderFromEnrollment(student, tenantId, deps);
  const payments = new InMemoryPaymentRepository(deps.orders);
  await payments.collect(tenantId, "cashier", {
    studentId: student.studentId,
    method: "CASH",
    idempotencyKey: "full-payment",
    allocations: [{ feeOrderId: first.id, amountMinor: first.totalMinor }],
  });
  const before = (await deps.orders.getById(tenantId, first.id))!;
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(
      generateFeeOrderFromEnrollment(correction, tenantId, deps),
      /Review the annual fee mapping/,
    );
  }
  const after = (await deps.orders.getById(tenantId, first.id))!;
  assert.equal(after.classId, correction.classId);
  assert.equal(after.placementReviewRequired, true);
  assert.equal(toFeeOrderView(after).structureName, "Annual fee (under review)");
  const ledger = await getStudentPortalFeeLedger(
    tenantId,
    student.studentId,
    student.academicYearId,
    undefined,
    { orders: deps.orders, payments },
  );
  assert.equal(ledger.orders[0]?.title, "Annual fee (under review)");
  assert.equal(after.mappingId, before.mappingId);
  assert.equal(after.totalMinor, before.totalMinor);
  assert.deepEqual(after.charges, before.charges);
  assert.equal(after.paidMinor, before.paidMinor);
  assert.equal(after.status, "PAID");
  assert.equal(after.balanceMinor, 0);
  assert.equal((await deps.orders.list(tenantId)).length, 1);
});

test("an enrollment event leaves a closed or cancelled annual order intact", async () => {
  for (const status of ["CLOSED", "CANCELLED"] as const) {
    const deps = await configuredRepositories();
    const first = await generateFeeOrderFromEnrollment(student, tenantId, deps);
    const original = (await deps.orders.getById(tenantId, first.id))!;
    const closed = { ...original, status, balanceMinor: 0 };
    await deps.orders.replace(tenantId, closed);
    await generateFeeOrderFromEnrollment(correction, tenantId, deps);
    assert.deepEqual(await deps.orders.list(tenantId), [closed]);
  }
});

test("a missing mapping can be recovered after placement, keeping other charges and ignoring older changes", async () => {
  const deps = await configuredRepositories();
  const first = await generateFeeOrderFromEnrollment(student, tenantId, deps);
  const original = (await deps.orders.getById(tenantId, first.id))!;
  const { id: _id, tenantId: _tenantId, orderNumber: _orderNumber, ...source } = original;
  const extra = await deps.orders.create(tenantId, {
    ...source,
    sourceType: "GENERAL",
    sourceId: "extra",
    enrollmentId: "general:extra:student_1",
    structureName: "Library fee",
  });
  const other = await deps.orders.create(tenantId, {
    ...source,
    sourceType: "GENERAL",
    sourceId: "elsewhere",
    enrollmentId: "general:other:student_1",
    campusId: "campus_other",
  });
  const recoveries = new InMemoryFeeOrderRecoveryRepository();
  await assert.rejects(
    generateFeeOrderFromEnrollment(correction, tenantId, deps),
    /Review the annual fee mapping/,
  );
  await recordFeeOrderFailure(tenantId, "class_change", correction, new Error("mapping missing"), {
    repository: recoveries,
  });
  const mapping = await configureNewClass(deps);
  assert.deepEqual(
    await retryFeeOrderRecoveriesForMapping(tenantId, mapping, "admin_1", {
      repository: recoveries,
      generate: (payload, owner) => generateFeeOrderFromEnrollment(payload, owner, deps),
    }),
    { attempted: 1, resolved: 1 },
  );
  const delayed = {
    ...student,
    previousEnrollmentId: student.enrollmentId,
    enrollmentId: "old",
    enrolledAt: "2026-06-02T00:00:00.000Z",
  };
  await generateFeeOrderFromEnrollment(delayed, tenantId, deps);
  const order = (await deps.orders.getById(tenantId, first.id))!;
  assert.equal(order.classId, correction.classId);
  assert.equal(order.mappingId, mapping.id);
  assert.equal(order.placementReviewRequired, undefined);
  assert.equal(order.balanceMinor, first.totalMinor);
  const additional = (await deps.orders.getById(tenantId, extra.id))!;
  assert.equal(additional.classId, correction.classId);
  assert.equal(additional.structureName, extra.structureName);
  assert.equal(additional.enrollmentId, extra.enrollmentId);
  assert.equal(additional.sectionId, undefined);
  assert.deepEqual(await deps.orders.getById(tenantId, other.id), other);
  assert.equal((await deps.orders.list(tenantId)).length, 3);
});

test("promotion before class mapping automatically creates the missing annual order", async () => {
  const configuration = new InMemoryFeeConfigurationRepository();
  const orders = new InMemoryFeeOrderRepository();
  const recoveries = new InMemoryFeeOrderRecoveryRepository();
  const head = await configuration.createFeeHead(tenantId, "admin_1", {
    name: "Annual Tuition Fee",
    category: "TUITION",
  });
  const schedule = await configuration.createSchedule(tenantId, "admin_1", {
    campusId: student.campusId,
    academicYearId: student.academicYearId,
    name: "Annual collection",
    pattern: "ANNUAL",
    collectionPolicy: "PARTIAL_ALLOWED",
  });
  const structure = await configuration.createStructure(tenantId, "admin_1", {
    campusId: student.campusId,
    academicYearId: student.academicYearId,
    name: "Class 10 Annual Fee",
    components: [{ feeHeadId: head.id, amountMinor: 2_500_001 }],
  });

  await assert.rejects(
    () => generateFeeOrderFromEnrollment(student, tenantId, { configuration, orders }),
    /no active fee mapping/,
  );
  await recordFeeOrderFailure(
    tenantId,
    "event_promoted_before_mapping",
    student,
    new Error("no active fee mapping exists for the enrolled class"),
    { repository: recoveries },
  );
  const mapping = await configuration.createMapping(tenantId, "admin_1", {
    campusId: student.campusId,
    academicYearId: student.academicYearId,
    structureId: structure.id,
    scheduleId: schedule.id,
    target: { programId: student.programId, classId: student.classId },
  });

  const result = await retryFeeOrderRecoveriesForMapping(tenantId, mapping, "admin_1", {
    repository: recoveries,
    generate: (payload, owner) =>
      generateFeeOrderFromEnrollment(payload, owner, { configuration, orders }),
  });

  const created = await orders.getByStudentAcademicYear(
    tenantId,
    student.studentId,
    student.academicYearId,
  );
  assert.deepEqual(result, { attempted: 1, resolved: 1 });
  assert.equal(created?.totalMinor, 2_500_001);
  assert.equal((await orders.list(tenantId)).length, 1);
  assert.equal((await recoveries.list(tenantId, { status: "PENDING" })).length, 0);
});

test("promotion creates one annual fee order for the new academic year", async () => {
  const deps = await configuredRepositories();
  const previousYearOrder = await generateFeeOrderFromEnrollment(student, tenantId, deps);
  const previousYearOrderRecord = await deps.orders.getById(tenantId, previousYearOrder.id);
  if (!previousYearOrderRecord) throw new Error("previous-year order was not persisted");
  const { closedAt: _closedAt, ...previousYearOrderInput } = previousYearOrderRecord;
  const previousYearPartiallyPaid = {
    ...previousYearOrderInput,
    paidMinor: 500_000,
    balanceMinor: previousYearOrder.totalMinor - 500_000,
    status: "PARTIALLY_PAID" as const,
    updatedAt: new Date("2026-07-01T00:00:00.000Z"),
  };
  await deps.orders.replace(tenantId, previousYearPartiallyPaid);
  const nextAcademicYearId = "2027-2028";
  const nextSchedule = await deps.configuration.createSchedule(tenantId, "admin_1", {
    campusId: student.campusId,
    academicYearId: nextAcademicYearId,
    name: "Annual fee schedule 2027-28",
    pattern: "ANNUAL",
    collectionPolicy: "PARTIAL_ALLOWED",
  });
  const existingHead = (
    await deps.configuration.snapshot(tenantId, {
      campusId: student.campusId,
      academicYearId: student.academicYearId,
    })
  ).feeHeads[0]!;
  const nextStructure = await deps.configuration.createStructure(tenantId, "admin_1", {
    campusId: student.campusId,
    academicYearId: nextAcademicYearId,
    name: "Class 10 Annual Fee 2027-28",
    components: [{ feeHeadId: existingHead.id, amountMinor: 2_750_000 }],
  });
  await deps.configuration.createMapping(tenantId, "admin_1", {
    campusId: student.campusId,
    academicYearId: nextAcademicYearId,
    structureId: nextStructure.id,
    scheduleId: nextSchedule.id,
    target: { programId: student.programId, classId: student.classId },
  });

  const promotedEnrollment = {
    ...student,
    enrollmentId: "enrollment_2027",
    academicYearId: nextAcademicYearId,
    enrolledAt: "2027-06-01T00:00:00.000Z",
  };
  const created = await generateFeeOrderFromEnrollment(promotedEnrollment, tenantId, deps);
  const retry = await generateFeeOrderFromEnrollment(promotedEnrollment, tenantId, deps);
  const preservedPreviousYearOrder = await deps.orders.getById(tenantId, previousYearOrder.id);

  assert.ok(created.id !== previousYearOrder.id);
  assert.equal(created.academicYearId, nextAcademicYearId);
  assert.equal(created.totalMinor, 2_750_000);
  assert.equal(retry.id, created.id);
  assert.equal(preservedPreviousYearOrder?.paidMinor, 500_000);
  assert.equal(preservedPreviousYearOrder?.balanceMinor, previousYearOrder.totalMinor - 500_000);
  assert.equal(preservedPreviousYearOrder?.status, "PARTIALLY_PAID");
  assert.equal((await deps.orders.list(tenantId)).length, 2);
});

test("mapping retry keeps an existing partially paid annual order unchanged", async () => {
  const deps = await configuredRepositories();
  const initialOrder = await generateFeeOrderFromEnrollment(student, tenantId, deps);
  const original = await deps.orders.getById(tenantId, initialOrder.id);
  if (!original) throw new Error("fee order was not persisted");
  const partiallyPaid = {
    ...original,
    paidMinor: 500_000,
    balanceMinor: original.totalMinor - 500_000,
    status: "PARTIALLY_PAID" as const,
    updatedAt: new Date("2026-07-01T00:00:00.000Z"),
  };
  await deps.orders.replace(tenantId, partiallyPaid);

  const changedEnrollment = {
    ...student,
    enrollmentId: "enrollment_reassigned",
    sectionId: "section_b",
  };
  const recoveries = new InMemoryFeeOrderRecoveryRepository();
  await recordFeeOrderFailure(
    tenantId,
    "event_reassigned",
    changedEnrollment,
    new Error("fee mapping was not ready when enrollment changed"),
    { repository: recoveries },
  );
  const mapping = (
    await deps.configuration.snapshot(tenantId, {
      campusId: student.campusId,
      academicYearId: student.academicYearId,
    })
  ).mappings[0]!;
  const result = await retryFeeOrderRecoveriesForMapping(tenantId, mapping, "admin_1", {
    repository: recoveries,
    generate: (payload, owner) => generateFeeOrderFromEnrollment(payload, owner, deps),
  });

  const afterRetry = await deps.orders.getById(tenantId, initialOrder.id);
  assert.deepEqual(result, { attempted: 1, resolved: 1 });
  assert.equal((await deps.orders.list(tenantId)).length, 1);
  assert.equal(afterRetry?.paidMinor, partiallyPaid.paidMinor);
  assert.equal(afterRetry?.balanceMinor, partiallyPaid.balanceMinor);
  assert.equal(afterRetry?.status, "PARTIALLY_PAID");
  assert.equal(afterRetry?.updatedAt.toISOString(), partiallyPaid.updatedAt.toISOString());
});

test("filters fee orders to the selected additional-fee assignment", async () => {
  const deps = await configuredRepositories();
  const annualOrder = await generateFeeOrderFromEnrollment(student, tenantId, deps);
  const { closedAt: _closedAt, ...annualOrderInput } = annualOrder;
  const createInput = (sourceId: string) =>
    ({
      ...annualOrderInput,
      sourceType: "GENERAL",
      sourceId,
    }) as unknown as Parameters<typeof deps.orders.create>[1];
  await deps.orders.create(tenantId, createInput("additional_fee_library"));
  await deps.orders.create(tenantId, createInput("additional_fee_trip"));

  const result = await deps.orders.listPage(tenantId, {
    sourceType: "GENERAL",
    sourceId: "additional_fee_library",
  });

  assert.equal(result.total, 1);
  assert.equal(result.items[0]?.sourceId, "additional_fee_library");
});

test("class or section reassignment does not duplicate annual fee liability", async () => {
  const deps = await configuredRepositories();
  const first = await generateFeeOrderFromEnrollment(student, tenantId, deps);
  const reassigned = await generateFeeOrderFromEnrollment(
    { ...student, enrollmentId: "enrollment_2", sectionId: "section_b" },
    tenantId,
    deps,
  );
  assert.equal(reassigned.id, first.id);
  assert.equal((await deps.orders.list(tenantId)).length, 1);
});

test("campus transfer preserves source payment and applies transfer credit to the destination order", async () => {
  const deps = await configuredRepositories();
  const created = await generateFeeOrderFromEnrollment(student, tenantId, deps);
  const stored = await deps.orders.getById(tenantId, created.id);
  if (!stored) throw new Error("fee order was not persisted");
  await deps.orders.replace(tenantId, {
    ...stored,
    paidMinor: 500_000,
    balanceMinor: stored.totalMinor - 500_000,
    status: "PARTIALLY_PAID",
    updatedAt: new Date(),
  });

  await configureTargetCampus(deps);
  const destination = await generateFeeOrderFromEnrollment(
    {
      ...student,
      transferId: "transfer_1",
      enrollmentId: "enrollment_transfer",
      campusId: "campus_north",
    },
    tenantId,
    deps,
  );
  const source = await deps.orders.getById(tenantId, created.id);
  assert.equal(source?.status, "CLOSED");
  assert.equal(source?.closureReason, "CAMPUS_TRANSFER");
  assert.equal(source?.closedBalanceMinor, 2_000_001);
  assert.equal(source?.balanceMinor, 0);
  assert.equal(destination.totalMinor, 3_000_000);
  assert.equal(destination.transferCreditMinor, 500_000);
  assert.equal(destination.balanceMinor, 2_500_000);
  assert.equal(destination.paidMinor, 0);
  assert.equal((await deps.orders.list(tenantId)).length, 2);
  const returned = await generateFeeOrderFromEnrollment(
    { ...student, transferId: "transfer_2", enrollmentId: "return_enrollment" },
    tenantId,
    deps,
  );
  assert.equal(returned.transferCreditMinor, 500_000);
  assert.equal(returned.transferSourceOrderId, destination.id);
  assert.equal(destination.transferSourceOrderId, created.id);
  assert.equal(returned.balanceMinor, 2_000_001);
  assert.equal((await deps.orders.getById(tenantId, destination.id))?.status, "CLOSED");
});

test("retrying a campus transfer after destination write failure preserves the paid credit", async () => {
  const deps = await configuredRepositories();
  const created = await generateFeeOrderFromEnrollment(student, tenantId, deps);
  const stored = await deps.orders.getById(tenantId, created.id);
  if (!stored) throw new Error("fee order was not persisted");
  await deps.orders.replace(tenantId, {
    ...stored,
    paidMinor: 500_000,
    balanceMinor: stored.totalMinor - 500_000,
    status: "PARTIALLY_PAID",
    updatedAt: new Date(),
  });
  await configureTargetCampus(deps);

  const create = deps.orders.create.bind(deps.orders);
  let failDestinationWrite = true;
  deps.orders.create = async (createTenantId, input) => {
    if (failDestinationWrite && input.enrollmentId === "enrollment_transfer") {
      failDestinationWrite = false;
      throw new Error("simulated transient destination order write failure");
    }
    return create(createTenantId, input);
  };
  const transfer = {
    ...student,
    transferId: "transfer_retry",
    enrollmentId: "enrollment_transfer",
    campusId: "campus_north",
  };

  await assert.rejects(
    () => generateFeeOrderFromEnrollment(transfer, tenantId, deps),
    /simulated transient destination order write failure/,
  );
  const closedSource = await deps.orders.getById(tenantId, created.id);
  assert.equal(closedSource?.status, "CLOSED");
  assert.equal(closedSource?.paidMinor, 500_000);
  assert.equal(closedSource?.transferId, "transfer_retry");

  const destination = await generateFeeOrderFromEnrollment(transfer, tenantId, deps);
  assert.equal(destination.transferCreditMinor, 500_000);
  assert.equal(destination.balanceMinor, 2_500_000);
  assert.equal((await deps.orders.list(tenantId)).length, 2);
});

test("campus transfer with an additional fee liability is held for finance review", async () => {
  const deps = await configuredRepositories();
  const created = await generateFeeOrderFromEnrollment(student, tenantId, deps);
  const stored = await deps.orders.getById(tenantId, created.id);
  if (!stored) throw new Error("fee order was not persisted");
  const { id: _id, tenantId: _tenantId, orderNumber: _orderNumber, ...generalInput } = stored;
  await deps.orders.create(tenantId, {
    ...generalInput,
    sourceType: "GENERAL",
    sourceId: "general_charge_1",
    enrollmentId: "general:general_charge_1:student_1",
    structureName: "Examination Fee",
  });

  const rows = await deps.orders.list(tenantId);
  const hold = unresolvedTransferCharges(rows, student.campusId);
  assert.equal(hold?.assessment.additionalOutstandingMinor, stored.totalMinor);
  assert.equal(hold?.assessment.additionalOrderIds.length, 1);
  assert.equal(
    unresolvedTransferCharges(
      rows.map((row) => ({ ...row, status: "CANCELLED" })),
      student.campusId,
    ),
    undefined,
  );
  assert.equal(unresolvedTransferCharges(rows, "other"), undefined);
  await assert.rejects(
    () =>
      generateFeeOrderFromEnrollment(
        { ...student, enrollmentId: "enrollment_transfer", campusId: "campus_north" },
        tenantId,
        deps,
      ),
    /additional fee liabilities/,
  );
  assert.equal((await deps.orders.list(tenantId)).length, 2);
});

test("paid additional fees do not block a campus transfer", async () => {
  const deps = await configuredRepositories();
  const created = await generateFeeOrderFromEnrollment(student, tenantId, deps);
  const stored = await deps.orders.getById(tenantId, created.id);
  if (!stored) throw new Error("fee order was not persisted");
  const { id: _id, tenantId: _tenantId, orderNumber: _orderNumber, ...generalInput } = stored;
  await deps.orders.create(tenantId, {
    ...generalInput,
    sourceType: "GENERAL",
    sourceId: "paid_activity_fee",
    enrollmentId: "general:paid_activity_fee:student_1",
    structureName: "Activity Fee",
    paidMinor: generalInput.totalMinor,
    balanceMinor: 0,
    status: "PAID",
  });
  await configureTargetCampus(deps);

  const destination = await generateFeeOrderFromEnrollment(
    {
      ...student,
      transferId: "transfer_paid_additional",
      enrollmentId: "enrollment_transfer",
      campusId: "campus_north",
    },
    tenantId,
    deps,
  );

  assert.equal(destination.campusId, "campus_north");
  assert.equal(destination.status, "OPEN");
});

test("rejects enrollment when no active fee mapping exists", async () => {
  const configuration = new InMemoryFeeConfigurationRepository();
  const orders = new InMemoryFeeOrderRepository();
  await assert.rejects(
    () =>
      generateFeeOrderFromEnrollment(student, tenantId, {
        configuration,
        orders,
      }),
    /no active fee mapping/,
  );
  assert.equal((await orders.list(tenantId)).length, 0);
});

test("directory balances reject empty, conflicting and oversized student filters", () => {
  assert.throws(() => validateFeeOrderFilter({ studentIds: [] }));
  assert.throws(() => validateFeeOrderFilter({ studentIds: ["alice"], studentId: "alice" }));
  assert.throws(() => validateFeeOrderFilter({ studentIds: Array(101).fill("alice") }));
  assert.deepEqual(validateFeeOrderFilter({ studentIds: ["alice", "alice", "bob"] }).studentIds, [
    "alice",
    "bob",
  ]);
});
