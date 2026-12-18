import test from "node:test";
import assert from "node:assert/strict";
import type { StudentEnrolledEventData } from "@school-erp/events";
import { InMemoryFeeConfigurationRepository } from "../../fee-configuration/fee-configuration.repository";
import { generateFeeOrderFromEnrollment } from "../fee-orders.service";
import { InMemoryFeeOrderRepository } from "../fee-orders.repository";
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
  await generateFeeOrderFromEnrollment(placement, tenantId, deps);
  await generateFeeOrderFromEnrollment(placement, tenantId, deps);
  await generateFeeOrderFromEnrollment(unplaced, tenantId, deps);
  const current = await deps.orders.getById(tenantId, order.id);
  assert.deepEqual(current, {
    ...partial,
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
