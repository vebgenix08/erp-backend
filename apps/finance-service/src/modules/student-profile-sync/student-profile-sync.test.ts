import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryFeeOrderRepository } from "../fee-orders/fee-orders.repository";
import { InMemoryPaymentRepository } from "../payments/payments.repository";
import { InMemoryRazorpayGatewayRepository } from "../razorpay-gateway/razorpay-gateway.repository";
import { InMemoryFeeOrderRecoveryRepository } from "../fee-order-recovery/fee-order-recovery.repository";
import { synchronizeStudentIdentity } from "./student-profile-sync.service";

test("updates finance identity snapshots idempotently without changing money or receipt facts", async () => {
  const tenantId = "tenant_sync";
  const studentId = "student_sync";
  const oldName = "Tanvitha";
  const updatedName = "Anvitha";
  const updatedRegistrationNumber = "REG/26-27/002";
  const at = new Date("2026-11-19T10:00:00.000Z");
  const feeOrders = new InMemoryFeeOrderRepository();
  const order = await feeOrders.create(tenantId, {
    studentId,
    studentName: oldName,
    registrationNumber: "REG/26-27/001",
    enrollmentId: "enrollment_sync",
    admissionApplicationId: "application_sync",
    campusId: "campus_sync",
    academicYearId: "2026-27",
    programId: "program_sync",
    classId: "class_sync",
    mappingId: "mapping_sync",
    structureId: "structure_sync",
    structureCode: "ANNUAL",
    structureName: "Annual Fee",
    scheduleId: "schedule_sync",
    scheduleCode: "2026-27",
    scheduleName: "Annual Fee Schedule",
    collectionPolicy: "PARTIAL_ALLOWED",
    currency: "INR",
    charges: [
      {
        id: "charge_sync",
        feeHeadId: "tuition",
        feeHeadCode: "TUITION",
        label: "Tuition",
        refundable: false,
        sequence: 1,
        amountMinor: 10000,
        paidMinor: 2500,
        balanceMinor: 7500,
      },
    ],
    totalMinor: 10000,
    paidMinor: 2500,
    balanceMinor: 7500,
    status: "PARTIALLY_PAID",
    createdBy: "admin_sync",
    createdAt: at,
    updatedAt: at,
  });
  const payments = new InMemoryPaymentRepository(feeOrders);
  const payment = await payments.collect(tenantId, "cashier_sync", {
    studentId,
    method: "CASH",
    reference: "cash ref",
    allocations: [{ feeOrderId: order.id, amountMinor: 2500 }],
    idempotencyKey: "payment_sync",
    paidAt: at.toISOString(),
  });
  const razorpay = new InMemoryRazorpayGatewayRepository();
  const gatewayOrder = await razorpay.createOrder({
    id: "gateway_sync",
    tenantId,
    studentId,
    studentName: oldName,
    campusId: "campus_sync",
    academicYearId: "2026-27",
    amountMinor: 7500,
    currency: "INR",
    allocations: [],
    idempotencyKey: "gateway_key_sync",
    gatewayOrderId: "rzp_sync",
    keyId: "rzp_test",
    status: "CREATED",
    createdBy: "admin_sync",
    createdAt: at,
    updatedAt: at,
  });
  await razorpay.recordAttempt({
    id: "attempt_sync",
    tenantId,
    dedupeKey: "attempt_key_sync",
    internalOrderId: gatewayOrder.id,
    gatewayOrderId: "rzp_sync",
    studentId,
    studentName: oldName,
    campusId: "campus_sync",
    academicYearId: "2026-27",
    amountMinor: 7500,
    currency: "INR",
    status: "ORDER_CREATED",
    source: "ORDER",
    actorId: "admin_sync",
    occurredAt: at,
  });
  const recoveries = new InMemoryFeeOrderRecoveryRepository();
  await recoveries.recordFailure(
    tenantId,
    "event_sync",
    {
      admissionApplicationId: "application_sync",
      studentId,
      studentName: oldName,
      registrationNumber: "REG/26-27/001",
      enrollmentId: "enrollment_sync",
      campusId: "campus_sync",
      academicYearId: "2026-27",
      programId: "program_sync",
      classId: "class_sync",
      enrolledAt: at.toISOString(),
      createdBy: "admin_sync",
    },
    "temporary mapping error",
    at,
  );

  const deps = { feeOrders, payments, razorpay, recoveries };
  const profile = {
    studentId,
    studentName: updatedName,
    registrationNumber: updatedRegistrationNumber,
    updatedAt: at.toISOString(),
  };
  const result = await synchronizeStudentIdentity(tenantId, profile, deps);
  const replay = await synchronizeStudentIdentity(tenantId, profile, deps);

  assert.deepEqual(result, {
    feeOrders: 1,
    financePayments: 1,
    gatewayRecords: 2,
    recoveryRecords: 1,
  });
  assert.deepEqual(replay, {
    feeOrders: 0,
    financePayments: 0,
    gatewayRecords: 0,
    recoveryRecords: 0,
  });
  const updatedOrder = await feeOrders.getById(tenantId, order.id);
  assert.equal(updatedOrder?.studentName, updatedName);
  assert.equal(updatedOrder?.registrationNumber, updatedRegistrationNumber);
  const savedPayment = await payments.getById(tenantId, payment.id);
  assert.equal(savedPayment?.studentName, updatedName);
  assert.equal(savedPayment?.receiptNumber, payment.receiptNumber);
  assert.equal(savedPayment?.amountMinor, payment.amountMinor);
  assert.equal(
    (await razorpay.getOrderByGatewayId(tenantId, "rzp_sync"))?.studentName,
    updatedName,
  );
  assert.equal((await razorpay.listAttempts(tenantId, 10))[0]?.studentName, updatedName);
  const recovery = await recoveries.getById(tenantId, (await recoveries.list(tenantId))[0]!.id);
  assert.equal(recovery?.studentName, updatedName);
  assert.equal(recovery?.registrationNumber, updatedRegistrationNumber);
  assert.equal(recovery?.payload.studentName, updatedName);
});
