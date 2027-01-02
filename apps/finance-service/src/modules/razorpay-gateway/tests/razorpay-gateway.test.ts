import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import type { RequestContext } from "@school-erp/api";
import { InMemoryFeeOrderRepository } from "../../fee-orders/fee-orders.repository";
import { InMemoryPaymentRepository } from "../../payments/payments.repository";
import {
  verifyRazorpayCheckoutSignature,
  verifyRazorpayWebhookSignature,
  type RazorpayApi,
} from "../razorpay-client";
import { InMemoryRazorpayCredentialStore } from "../razorpay-credential-store";
import { InMemoryRazorpayGatewayRepository } from "../razorpay-gateway.repository";
import {
  createRazorpayOrder,
  getFeeOrderPaymentAvailability,
  getRazorpayGatewayConfig,
  getStudentPortalRazorpayAvailability,
  listRazorpayPaymentAttemptPage,
  listRazorpayPaymentAttempts,
  processRazorpayWebhook,
  recordRazorpayCheckoutOutcome,
  reconcileRazorpayOrders,
  saveRazorpayGatewayConfig,
  testRazorpayGatewayConnection,
  verifyRazorpayPayment,
  type RazorpayGatewayDependencies,
} from "../razorpay-gateway.service";

const keySecret = "test_key_secret_123";
const webhookSecret = "test_webhook_secret_123";

function context(): RequestContext {
  return {
    requestId: "request_1",
    method: "POST",
    path: "/finance",
    headers: {},
    query: {},
    body: {},
    params: {},
    tenantContext: { tenantId: "tenant_one", source: "jwt-claims", resolvedAt: new Date() },
    authContext: {
      source: "jwt-claims",
      authenticatedAt: new Date(),
      user: {
        id: "admin_1",
        permissions: ["finance.payment-gateway.manage", "finance.payment.collect"],
        scopes: [
          {
            assignmentId: "test_scope",
            roleId: "tenant_admin",
            roleCode: "TENANT_ADMIN",
            scope: { scopeType: "TENANT" },
            permissions: ["finance.payment-gateway.manage", "finance.payment.collect"],
          },
        ],
        source: "jwt-claims",
      },
    },
  };
}

async function fixture() {
  const feeOrders = new InMemoryFeeOrderRepository();
  const at = new Date("2026-10-01T00:00:00.000Z");
  const feeOrder = await feeOrders.create("tenant_one", {
    admissionApplicationId: "application_1",
    studentId: "student_1",
    studentName: "Aarav Sharma",
    registrationNumber: "REG-1",
    enrollmentId: "enrollment_1",
    campusId: "campus_1",
    academicYearId: "year_2026",
    programId: "program_1",
    classId: "class_1",
    mappingId: "mapping_1",
    structureId: "structure_1",
    structureCode: "FST-1",
    structureName: "Annual Fee",
    scheduleId: "schedule_1",
    scheduleCode: "FS-1",
    scheduleName: "Annual",
    collectionPolicy: "PARTIAL_ALLOWED",
    currency: "INR",
    charges: [
      {
        id: "charge_1",
        feeHeadId: "head_1",
        feeHeadCode: "FH-1",
        label: "Tuition Fee",
        refundable: true,
        sequence: 1,
        amountMinor: 50_000,
        paidMinor: 0,
        balanceMinor: 50_000,
      },
    ],
    totalMinor: 50_000,
    paidMinor: 0,
    balanceMinor: 50_000,
    status: "OPEN",
    createdBy: "admin_1",
    createdAt: at,
    updatedAt: at,
  });
  const repository = new InMemoryRazorpayGatewayRepository();
  const credentials = new InMemoryRazorpayCredentialStore();
  const payments = new InMemoryPaymentRepository(feeOrders);
  let createCalls = 0;
  let orderPayments: Awaited<ReturnType<RazorpayApi["fetchOrderPayments"]>> = [];
  const client: RazorpayApi = {
    async createOrder(input) {
      createCalls += 1;
      return {
        id: "order_gateway_1",
        amount: input.amount,
        currency: input.currency,
        status: "created",
      };
    },
    async fetchPayment(paymentId) {
      return {
        id: paymentId,
        order_id: "order_gateway_1",
        amount: 50_000,
        currency: "INR",
        status: "captured",
        captured: true,
        created_at: 1,
        method: "netbanking",
        bank: "HDFC",
      };
    },
    async fetchOrderPayments() {
      return orderPayments;
    },
    async testConnection() {},
  };
  const deps: RazorpayGatewayDependencies = {
    repository,
    credentials,
    payments,
    feeOrders,
    client: () => client,
  };
  await saveRazorpayGatewayConfig(
    {
      enabled: true,
      mode: "TEST",
      keyId: "rzp_test_example",
      keySecret,
      webhookSecret,
    },
    context(),
    deps,
  );
  return {
    deps,
    repository,
    credentials,
    payments,
    feeOrders,
    feeOrder,
    getCreateCalls: () => createCalls,
    setOrderPayments: (value: typeof orderPayments) => {
      orderPayments = value;
    },
  };
}

test("student portal checkout is available only when enabled with saved credentials", async () => {
  const setup = await fixture();
  assert.deepEqual(await getStudentPortalRazorpayAvailability("tenant_one", setup.deps), {
    enabled: true,
    minimumAnnualInstallmentMinor: 0,
  });
  await saveRazorpayGatewayConfig({ enabled: false, mode: "TEST" }, context(), setup.deps);
  assert.deepEqual(await getStudentPortalRazorpayAvailability("tenant_one", setup.deps), {
    enabled: false,
    minimumAnnualInstallmentMinor: 0,
  });
});

test("rotates test API credentials while retaining the saved webhook secret", async () => {
  const setup = await fixture();

  await saveRazorpayGatewayConfig(
    {
      enabled: true,
      mode: "TEST",
      keyId: "rzp_test_replacement",
      keySecret: "replacement_test_key_secret",
    },
    context(),
    setup.deps,
  );

  assert.deepEqual(await setup.credentials.get("tenant_one"), {
    keyId: "rzp_test_replacement",
    keySecret: "replacement_test_key_secret",
    webhookSecret,
  });
  assert.equal((await setup.repository.getConfig("tenant_one"))?.enabled, true);
});

test("rejects an API key ID without its matching key secret", async () => {
  const setup = await fixture();
  await assert.rejects(
    saveRazorpayGatewayConfig(
      { enabled: true, mode: "TEST", keyId: "rzp_test_replacement" },
      context(),
      setup.deps,
    ),
    /key ID and key secret must be saved together/,
  );
});

function orderInput(feeOrderId: string) {
  return {
    studentId: "student_1",
    allocations: [{ feeOrderId, amountMinor: 50_000 }],
    idempotencyKey: "checkout_request_1",
  };
}

test("uses constant-time HMAC verification for checkout and webhook signatures", () => {
  const checkout = createHmac("sha256", keySecret).update("order_1|payment_1").digest("hex");
  const body = JSON.stringify({ event: "payment.captured" });
  const webhook = createHmac("sha256", webhookSecret).update(body).digest("hex");
  assert.equal(verifyRazorpayCheckoutSignature("order_1", "payment_1", checkout, keySecret), true);
  assert.equal(verifyRazorpayCheckoutSignature("order_1", "payment_2", checkout, keySecret), false);
  assert.equal(verifyRazorpayWebhookSignature(body, webhook, webhookSecret), true);
  assert.equal(verifyRazorpayWebhookSignature(`${body} `, webhook, webhookSecret), false);
});

test("campus collectors see only checkout availability for assigned orders", async () => {
  const state = await fixture();
  const ctx = context();
  const user = ctx.authContext!.user!;
  const scope = user.scopes![0]!;
  user.permissions = ["finance.payment.collect"];
  scope.permissions = ["finance.payment.collect"];
  scope.roleCode = "ACCOUNTANT";
  scope.scope = { scopeType: "CAMPUS", campusIds: ["campus_1"] };
  const check = () => getFeeOrderPaymentAvailability(state.feeOrder.id, ctx, state.deps);
  assert.deepEqual(await check(), { enabled: true, minimumAnnualInstallmentMinor: 0 });
  await assert.rejects(getRazorpayGatewayConfig(ctx, state.deps), /permission/);
  scope.scope = { scopeType: "CAMPUS", campusIds: ["another_campus"] };
  await assert.rejects(check(), /not found/);
  user.permissions = [];
  await assert.rejects(check(), /permission/);
  assert.equal(state.getCreateCalls(), 0);
});

test("creates one gateway order for a repeated client request", async () => {
  const state = await fixture();
  const first = await createRazorpayOrder(orderInput(state.feeOrder.id), context(), state.deps);
  const second = await createRazorpayOrder(orderInput(state.feeOrder.id), context(), state.deps);
  assert.equal(first.gatewayOrderId, "order_gateway_1");
  assert.equal(second.id, first.id);
  assert.equal(first.amountMinor, 50_000);
  assert.equal(state.getCreateCalls(), 1);
});

test("allows annual-fee installments only at or above the configured minimum", async () => {
  const state = await fixture();
  await saveRazorpayGatewayConfig(
    { enabled: true, mode: "TEST", minimumAnnualInstallmentMinor: 10_000 },
    context(),
    state.deps,
  );

  const partial = await createRazorpayOrder(
    {
      ...orderInput(state.feeOrder.id),
      allocations: [{ feeOrderId: state.feeOrder.id, amountMinor: 15_000 }],
      idempotencyKey: "annual-installment-valid",
    },
    context(),
    state.deps,
  );
  assert.equal(partial.amountMinor, 15_000);
  assert.equal(
    (await getStudentPortalRazorpayAvailability("tenant_one", state.deps))
      .minimumAnnualInstallmentMinor,
    10_000,
  );

  await assert.rejects(
    () =>
      createRazorpayOrder(
        {
          ...orderInput(state.feeOrder.id),
          allocations: [{ feeOrderId: state.feeOrder.id, amountMinor: 5_000 }],
          idempotencyKey: "annual-installment-below-minimum",
        },
        context(),
        state.deps,
      ),
    /below the minimum amount set by the institution/,
  );
});

test("does not allow partial online payment on a general or exam charge", async () => {
  const state = await fixture();
  const generalOrder = { ...state.feeOrder, sourceType: "GENERAL" as const };
  await state.feeOrders.replace("tenant_one", generalOrder);
  await saveRazorpayGatewayConfig(
    { enabled: true, mode: "TEST", minimumAnnualInstallmentMinor: 10_000 },
    context(),
    state.deps,
  );

  await assert.rejects(
    () =>
      createRazorpayOrder(
        {
          ...orderInput(generalOrder.id),
          allocations: [{ feeOrderId: generalOrder.id, amountMinor: 15_000 }],
          idempotencyKey: "general-charge-partial",
        },
        context(),
        state.deps,
      ),
    /only annual fee orders with a partial payment schedule/,
  );
});

test("annual installments without an admin minimum accept editable amounts but keep a floor and respect full-only schedules", async () => {
  const state = await fixture();
  const pay = (amountMinor: number) =>
    createRazorpayOrder(
      {
        ...orderInput(state.feeOrder.id),
        allocations: [{ feeOrderId: state.feeOrder.id, amountMinor }],
        idempotencyKey: "annual-minimum-" + amountMinor,
      },
      context(),
      state.deps,
    );
  await assert.rejects(() => pay(99), /below the minimum/);
  assert.equal((await pay(12345)).amountMinor, 12345);
  await state.feeOrders.replace("tenant_one", { ...state.feeOrder, collectionPolicy: "FULL_ONLY" });
  await assert.rejects(() => pay(12346), /partial payment schedule/);
  assert.equal(state.getCreateCalls(), 1);
});

test("does not return a cached checkout order after the tenant disables online payments", async () => {
  const state = await fixture();
  const input = orderInput(state.feeOrder.id);
  await createRazorpayOrder(input, context(), state.deps);
  await saveRazorpayGatewayConfig({ enabled: false, mode: "TEST" }, context(), state.deps);

  await assert.rejects(
    () => createRazorpayOrder(input, context(), state.deps),
    /online payments are disabled/,
  );
  assert.equal(state.getCreateCalls(), 1);
});

test("keeps checkout disabled when Razorpay connection verification fails", async () => {
  const state = await fixture();
  await saveRazorpayGatewayConfig({ enabled: false, mode: "TEST" }, context(), state.deps);
  const failingDeps: RazorpayGatewayDependencies = {
    ...state.deps,
    client: () => ({
      async createOrder() {
        throw new Error("should not create an order");
      },
      async fetchPayment() {
        throw new Error("not used");
      },
      async fetchOrderPayments() {
        return [];
      },
      async testConnection() {
        throw new Error("credential rejected");
      },
    }),
  };

  await assert.rejects(
    () => saveRazorpayGatewayConfig({ enabled: true, mode: "TEST" }, context(), failingDeps),
    /connection could not be verified/,
  );
  assert.equal((await state.repository.getConfig("tenant_one"))?.enabled, false);
  assert.deepEqual(await getStudentPortalRazorpayAvailability("tenant_one", state.deps), {
    enabled: false,
    minimumAnnualInstallmentMinor: 0,
  });
});

test("hides legacy enabled checkout until its current credentials are reverified", async () => {
  const state = await fixture();
  const config = await state.repository.getConfig("tenant_one");
  assert.ok(config);
  await state.repository.saveConfig({ ...config, connectionVerifiedAt: null });

  assert.deepEqual(await getStudentPortalRazorpayAvailability("tenant_one", state.deps), {
    enabled: false,
    minimumAnnualInstallmentMinor: 0,
  });
  await assert.rejects(
    () =>
      createRazorpayOrder(
        { ...orderInput(state.feeOrder.id), idempotencyKey: "legacy_order" },
        context(),
        state.deps,
      ),
    /verify Razorpay connection/,
  );

  await testRazorpayGatewayConnection(context(), state.deps);
  assert.deepEqual(await getStudentPortalRazorpayAvailability("tenant_one", state.deps), {
    enabled: false,
    minimumAnnualInstallmentMinor: 0,
  });
  await saveRazorpayGatewayConfig({ enabled: true, mode: "TEST" }, context(), state.deps);
  assert.deepEqual(await getStudentPortalRazorpayAvailability("tenant_one", state.deps), {
    enabled: true,
    minimumAnnualInstallmentMinor: 0,
  });
});

test("does not expose checkout when stored credentials do not match the configured mode", async () => {
  const state = await fixture();
  await state.deps.credentials?.save("tenant_one", {
    keyId: "rzp_live_mismatched_key",
    keySecret,
    webhookSecret,
  });

  assert.deepEqual(await getStudentPortalRazorpayAvailability("tenant_one", state.deps), {
    enabled: false,
    minimumAnnualInstallmentMinor: 0,
  });
  await assert.rejects(
    () =>
      createRazorpayOrder(
        { ...orderInput(state.feeOrder.id), idempotencyKey: "wrong_mode" },
        context(),
        state.deps,
      ),
    /key ID does not match the selected mode/,
  );
});

test("rejects live mode outside the production stage", async () => {
  const state = await fixture();
  const previousStage = process.env.STAGE;
  process.env.STAGE = "dev";
  try {
    await assert.rejects(
      () =>
        saveRazorpayGatewayConfig(
          {
            enabled: false,
            mode: "LIVE",
            keyId: "rzp_live_testkeyid",
            keySecret: "live_key_secret_123",
            webhookSecret: "live_webhook_secret_123",
          },
          context(),
          state.deps,
        ),
      /Live Razorpay mode is available only in production/,
    );
  } finally {
    if (previousStage === undefined) delete process.env.STAGE;
    else process.env.STAGE = previousStage;
  }
});

test("rejects a forged checkout response and records only a captured payment", async () => {
  const state = await fixture();
  const order = await createRazorpayOrder(orderInput(state.feeOrder.id), context(), state.deps);
  await assert.rejects(
    () =>
      verifyRazorpayPayment(
        {
          gatewayOrderId: order.gatewayOrderId,
          gatewayPaymentId: "payment_1",
          signature: "0".repeat(64),
        },
        context(),
        state.deps,
      ),
    /signature is invalid/,
  );
  assert.equal((await state.payments.list("tenant_one")).length, 0);
  const signature = createHmac("sha256", keySecret)
    .update(`${order.gatewayOrderId}|payment_1`)
    .digest("hex");
  const payment = await verifyRazorpayPayment(
    { gatewayOrderId: order.gatewayOrderId, gatewayPaymentId: "payment_1", signature },
    context(),
    state.deps,
  );
  assert.equal(payment.method, "ONLINE");
  assert.equal(payment.gatewayTransactionId, "payment_1");
  assert.equal(payment.gatewayMethod, "netbanking");
  assert.equal(payment.gatewayBank, "HDFC");
  assert.equal(payment.reference, undefined);
  assert.equal(payment.paidAt, new Date(1_000).toISOString());
  assert.equal((await state.payments.list("tenant_one")).length, 1);
});

test("deduplicates a valid payment.captured webhook", async () => {
  const state = await fixture();
  const order = await createRazorpayOrder(orderInput(state.feeOrder.id), context(), state.deps);
  const config = await state.repository.getConfig("tenant_one");
  assert.ok(config);
  const body = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "payment_webhook_1",
          order_id: order.gatewayOrderId,
          amount: 50_000,
          currency: "INR",
          status: "captured",
          captured: true,
          created_at: 1_800_000_000,
          method: "upi",
        },
      },
    },
  });
  const signature = createHmac("sha256", webhookSecret).update(body).digest("hex");
  const first = await processRazorpayWebhook(
    config.webhookKey,
    "event_1",
    signature,
    body,
    state.deps,
  );
  const second = await processRazorpayWebhook(
    config.webhookKey,
    "event_1",
    signature,
    body,
    state.deps,
  );
  assert.deepEqual(first, { accepted: true, duplicate: false });
  assert.deepEqual(second, { accepted: true, duplicate: true });
  const recordedPayments = await state.payments.list("tenant_one");
  assert.equal(recordedPayments.length, 1);
  assert.equal(recordedPayments[0]?.collectedBy, "admin_1");
  assert.equal(recordedPayments[0]?.gatewayTransactionId, "payment_webhook_1");
  assert.equal(recordedPayments[0]?.gatewayMethod, "upi");
  assert.equal(recordedPayments[0]?.reference, undefined);
  assert.equal(
    recordedPayments[0]?.paidAt.toISOString(),
    new Date(1_800_000_000_000).toISOString(),
  );
  assert.equal(
    (await state.repository.listAttempts("tenant_one", 50)).filter(
      (item) => item.status === "CAPTURED",
    ).length,
    1,
  );
});

test("rejects an invalid webhook signature before recording a payment", async () => {
  const state = await fixture();
  const order = await createRazorpayOrder(orderInput(state.feeOrder.id), context(), state.deps);
  const config = await state.repository.getConfig("tenant_one");
  assert.ok(config);
  const body = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "payment_forged_webhook",
          order_id: order.gatewayOrderId,
          amount: 50_000,
          currency: "INR",
          status: "captured",
          captured: true,
        },
      },
    },
  });

  await assert.rejects(
    () =>
      processRazorpayWebhook(config.webhookKey, "event_forged_1", "0".repeat(64), body, state.deps),
    /webhook signature is invalid/,
  );
  assert.equal((await state.payments.list("tenant_one")).length, 0);
  assert.equal(
    (await state.repository.listAttempts("tenant_one", 50)).some(
      (attempt) => attempt.status === "CAPTURED",
    ),
    false,
  );
});

test("stores a failed webhook once without creating a receipt", async () => {
  const state = await fixture();
  const order = await createRazorpayOrder(orderInput(state.feeOrder.id), context(), state.deps);
  const config = await state.repository.getConfig("tenant_one");
  assert.ok(config);
  const body = JSON.stringify({
    event: "payment.failed",
    payload: {
      payment: {
        entity: {
          id: "payment_failed_1",
          order_id: order.gatewayOrderId,
          amount: 50_000,
          currency: "INR",
          status: "failed",
          captured: false,
          method: "upi",
          error_code: "BAD_REQUEST_ERROR",
          error_description: "Payment was declined",
          error_source: "bank",
          error_step: "payment_authorization",
          error_reason: "payment_failed",
        },
      },
    },
  });
  const signature = createHmac("sha256", webhookSecret).update(body).digest("hex");
  const first = await processRazorpayWebhook(
    config.webhookKey,
    "event_failed_1",
    signature,
    body,
    state.deps,
  );
  const second = await processRazorpayWebhook(
    config.webhookKey,
    "event_failed_1",
    signature,
    body,
    state.deps,
  );
  assert.deepEqual(first, { accepted: true, duplicate: false });
  assert.deepEqual(second, { accepted: true, duplicate: true });
  assert.equal((await state.payments.list("tenant_one")).length, 0);
  const failures = (await state.repository.listAttempts("tenant_one", 50)).filter(
    (item) => item.status === "FAILED",
  );
  assert.equal(failures.length, 1);
  assert.equal(failures[0]?.errorCode, "BAD_REQUEST_ERROR");
  assert.equal(failures[0]?.paymentMethod, "upi");
});

test("deduplicates the same failed payment across checkout and webhook callbacks", async () => {
  const state = await fixture();
  const order = await createRazorpayOrder(orderInput(state.feeOrder.id), context(), state.deps);
  await recordRazorpayCheckoutOutcome(
    {
      gatewayOrderId: order.gatewayOrderId,
      gatewayPaymentId: "payment_cross_source_failed_1",
      clientAttemptId: "client_attempt_failed_1",
      status: "FAILED",
      paymentMethod: "card",
      errorDescription: "Payment was declined",
    },
    context(),
    state.deps,
  );
  const config = await state.repository.getConfig("tenant_one");
  assert.ok(config);
  const body = JSON.stringify({
    event: "payment.failed",
    payload: {
      payment: {
        entity: {
          id: "payment_cross_source_failed_1",
          order_id: order.gatewayOrderId,
          amount: 50_000,
          currency: "INR",
          status: "failed",
          captured: false,
          method: "card",
          error_description: "Payment was declined",
        },
      },
    },
  });
  const signature = createHmac("sha256", webhookSecret).update(body).digest("hex");
  await processRazorpayWebhook(
    config.webhookKey,
    "event_cross_source_failed_1",
    signature,
    body,
    state.deps,
  );
  const failures = (await listRazorpayPaymentAttempts(50, context(), state.deps)).filter(
    (item) => item.gatewayPaymentId === "payment_cross_source_failed_1",
  );
  assert.equal(failures.length, 1);
  assert.equal((await state.payments.list("tenant_one")).length, 0);
});

test("stores checkout cancellation idempotently without changing finance records", async () => {
  const state = await fixture();
  const order = await createRazorpayOrder(orderInput(state.feeOrder.id), context(), state.deps);
  const input = {
    gatewayOrderId: order.gatewayOrderId,
    clientAttemptId: "client_attempt_1",
    status: "CANCELLED",
    errorDescription: "Online payment was cancelled",
  };
  await recordRazorpayCheckoutOutcome(input, context(), state.deps);
  await recordRazorpayCheckoutOutcome(input, context(), state.deps);
  assert.equal((await state.payments.list("tenant_one")).length, 0);
  const cancellations = (await state.repository.listAttempts("tenant_one", 50)).filter(
    (item) => item.status === "CANCELLED",
  );
  assert.equal(cancellations.length, 1);
});

test("paginates deduplicated gateway activity with an accurate total", async () => {
  const state = await fixture();
  const order = await createRazorpayOrder(orderInput(state.feeOrder.id), context(), state.deps);
  await recordRazorpayCheckoutOutcome(
    {
      gatewayOrderId: order.gatewayOrderId,
      clientAttemptId: "client_attempt_page_1",
      status: "CANCELLED",
      errorDescription: "Online payment was cancelled",
    },
    context(),
    state.deps,
  );

  const first = await listRazorpayPaymentAttemptPage(1, 0, context(), state.deps);
  const second = await listRazorpayPaymentAttemptPage(1, 1, context(), state.deps);

  assert.equal(first.total, 2);
  assert.equal(first.limit, 1);
  assert.equal(first.offset, 0);
  assert.equal(first.items.length, 1);
  assert.equal(second.total, 2);
  assert.equal(second.offset, 1);
  assert.equal(second.items.length, 1);
  assert.ok(first.items[0]?.id !== second.items[0]?.id);
});

test("reconciles a captured payment when checkout and webhook responses were lost", async () => {
  const state = await fixture();
  const order = await createRazorpayOrder(orderInput(state.feeOrder.id), context(), state.deps);
  state.setOrderPayments([
    {
      id: "payment_reconciled_1",
      order_id: order.gatewayOrderId,
      amount: 50_000,
      currency: "INR",
      status: "captured",
      captured: true,
      created_at: 2,
      method: "upi",
    },
  ]);
  const result = await reconcileRazorpayOrders(
    { tenantId: "tenant_one", staleAfterMinutes: 2, now: new Date(Date.now() + 3 * 60_000) },
    state.deps,
  );
  assert.equal(result.captured, 1);
  assert.equal((await state.payments.list("tenant_one")).length, 1);
  assert.equal(
    (await state.repository.getOrderByGatewayId("tenant_one", order.gatewayOrderId))?.status,
    "PAID",
  );
});

test("reconciles a captured retry after an earlier failed payment attempt", async () => {
  const state = await fixture();
  const order = await createRazorpayOrder(orderInput(state.feeOrder.id), context(), state.deps);
  await state.repository.markOrderFailed("tenant_one", order.gatewayOrderId);
  state.setOrderPayments([
    {
      id: "payment_reconciled_retry_1",
      order_id: order.gatewayOrderId,
      amount: 50_000,
      currency: "INR",
      status: "captured",
      captured: true,
      created_at: 3,
      method: "netbanking",
    },
  ]);

  const result = await reconcileRazorpayOrders(
    { tenantId: "tenant_one", staleAfterMinutes: 2, now: new Date(Date.now() + 3 * 60_000) },
    state.deps,
  );

  assert.equal(result.captured, 1);
  assert.equal((await state.payments.list("tenant_one")).length, 1);
  assert.equal(
    (await state.repository.getOrderByGatewayId("tenant_one", order.gatewayOrderId))?.status,
    "PAID",
  );
});

test("flags a captured checkout when the fee order was paid in another channel", async () => {
  const state = await fixture();
  const order = await createRazorpayOrder(orderInput(state.feeOrder.id), context(), state.deps);
  await state.payments.collect("tenant_one", "cashier_1", {
    studentId: "student_1",
    method: "CASH",
    allocations: [{ feeOrderId: state.feeOrder.id, amountMinor: 50_000 }],
    idempotencyKey: "cash-payment-before-razorpay-reconcile",
  });
  state.setOrderPayments([
    {
      id: "payment_reconciled_closed_fee_order",
      order_id: order.gatewayOrderId,
      amount: 50_000,
      currency: "INR",
      status: "captured",
      captured: true,
      created_at: 4,
      method: "card",
    },
  ]);

  const result = await reconcileRazorpayOrders(
    { tenantId: "tenant_one", staleAfterMinutes: 2, now: new Date(Date.now() + 3 * 60_000) },
    state.deps,
  );
  const flaggedOrder = await state.repository.getOrderByGatewayId(
    "tenant_one",
    order.gatewayOrderId,
  );
  const attempts = await state.repository.listAttempts("tenant_one", 50);

  assert.equal(result.reviewRequired, 1);
  assert.equal(result.captured, 0);
  assert.equal(result.errors, 0);
  assert.equal((await state.payments.list("tenant_one")).length, 1);
  assert.equal(flaggedOrder?.status, "REVIEW_REQUIRED");
  assert.equal(flaggedOrder?.gatewayPaymentId, "payment_reconciled_closed_fee_order");
  assert.ok(attempts.some((item) => item.status === "CAPTURED_REVIEW_REQUIRED"));

  const retry = await reconcileRazorpayOrders(
    { tenantId: "tenant_one", staleAfterMinutes: 2, now: new Date(Date.now() + 4 * 60_000) },
    state.deps,
  );
  assert.equal(retry.checked, 0);
});

test("acknowledges a captured webhook that cannot be applied to a closed fee order", async () => {
  const state = await fixture();
  const order = await createRazorpayOrder(orderInput(state.feeOrder.id), context(), state.deps);
  await state.payments.collect("tenant_one", "cashier_1", {
    studentId: "student_1",
    method: "CASH",
    allocations: [{ feeOrderId: state.feeOrder.id, amountMinor: 50_000 }],
    idempotencyKey: "cash-payment-before-captured-webhook",
  });
  const config = await state.repository.getConfig("tenant_one");
  assert.ok(config);
  const body = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "payment_webhook_closed_fee_order",
          order_id: order.gatewayOrderId,
          amount: 50_000,
          currency: "INR",
          status: "captured",
          captured: true,
          created_at: 1_800_000_000,
          method: "card",
        },
      },
    },
  });
  const signature = createHmac("sha256", webhookSecret).update(body).digest("hex");

  const result = await processRazorpayWebhook(
    config.webhookKey,
    "event_closed_fee_order",
    signature,
    body,
    state.deps,
  );

  assert.deepEqual(result, { accepted: true, duplicate: false, reviewRequired: true });
  assert.equal((await state.payments.list("tenant_one")).length, 1);
  assert.equal(
    (await state.repository.getOrderByGatewayId("tenant_one", order.gatewayOrderId))?.status,
    "REVIEW_REQUIRED",
  );
  assert.ok(
    (await state.repository.listAttempts("tenant_one", 50)).some(
      (item) => item.status === "CAPTURED_REVIEW_REQUIRED",
    ),
  );
});

test("reconciles a failed payment without creating a finance receipt", async () => {
  const state = await fixture();
  const order = await createRazorpayOrder(orderInput(state.feeOrder.id), context(), state.deps);
  state.setOrderPayments([
    {
      id: "payment_reconciled_failed_1",
      order_id: order.gatewayOrderId,
      amount: 50_000,
      currency: "INR",
      status: "failed",
      captured: false,
      created_at: 2,
      method: "card",
      error_reason: "payment_failed",
    },
  ]);
  const result = await reconcileRazorpayOrders(
    { tenantId: "tenant_one", staleAfterMinutes: 2, now: new Date(Date.now() + 3 * 60_000) },
    state.deps,
  );
  assert.equal(result.failed, 1);
  assert.equal((await state.payments.list("tenant_one")).length, 0);
  assert.equal(
    (await state.repository.getOrderByGatewayId("tenant_one", order.gatewayOrderId))?.status,
    "FAILED",
  );
});

test("portal checkout rejects a mismatched year or campus, even on replay", async () => {
  const state = await fixture();
  const input = orderInput(state.feeOrder.id);
  const pay = (year: string, campus: string) =>
    createRazorpayOrder(input, context(), state.deps, { academicYearId: year, campusId: campus });
  await assert.rejects(() => pay("draft", "campus_1"), /active academic year/);
  assert.equal(state.getCreateCalls(), 0);
  await pay("year_2026", "campus_1");
  await assert.rejects(() => pay("year_2026", "other"), /current campus/);
  assert.equal(state.getCreateCalls(), 1);
});
