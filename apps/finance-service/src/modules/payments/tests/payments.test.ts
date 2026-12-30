import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { PNG } from "pngjs";
import type { RequestContext } from "@school-erp/api";
import type { AuthAccessScope, Permission } from "@school-erp/auth";
import { InMemoryFeeOrderRepository } from "../../fee-orders/fee-orders.repository";
import {
  createReceiptCollisionKey,
  InMemoryPaymentRepository,
  isDuplicateReceiptNumber,
} from "../payments.repository";
import {
  collectPayment,
  getReceipt,
  getReceiptDocument,
  listPaymentPage,
} from "../payments.service";
import { InMemoryReceiptTemplateRepository } from "../../receipt-template/receipt-template.repository";
import {
  downsamplePngLogo,
  fitReceiptInstitutionName,
  receiptCopyBadgeLayout,
  receiptCopyScale,
  wrapReceiptText,
} from "../receipt-pdf.renderer";
import { receiptAcademicYearLabel, receiptAffiliationLine } from "../receipt-branding.repository";
import {
  gatewayTransactionId,
  officePaymentReference,
  paymentBankOrUpi,
  paymentChannelLabel,
  paymentReceivedBy,
} from "../gateway-payment-display";

test("receipt PDF preserves the approved scale for half-page and full-page copies", () => {
  assert.equal(Math.round(receiptCopyScale(403, 571) * 1000) / 1000, 1.033);
  assert.equal(Math.round(receiptCopyScale(547, 794) * 1000) / 1000, 1.403);
});

test("receipt copy badge preserves the approved inset geometry", () => {
  const scale = receiptCopyScale(547, 794);
  const badge = receiptCopyBadgeLayout(24, 547, 818, scale);

  assert.equal(Math.round((24 + 547 - badge.x - badge.width) * 100) / 100, 19.64);
  assert.equal(Math.round((badge.textX - badge.x) * 100) / 100, 11.22);
  assert.equal(Math.round(badge.height * 100) / 100, 25.25);
  assert.equal(Math.round(badge.textSize * 100) / 100, 10.52);
});

test("online receipt display keeps gateway IDs out of method and office reference fields", () => {
  const legacyGatewayPayment = {
    method: "ONLINE" as const,
    reference: "pay_gateway_123456",
    gatewayMethod: "pay_gateway_123456",
    gatewayBank: "pay_gateway_123456",
  };

  assert.equal(gatewayTransactionId(legacyGatewayPayment), "pay_gateway_123456");
  assert.equal(officePaymentReference(legacyGatewayPayment), undefined);
  assert.equal(paymentChannelLabel(legacyGatewayPayment), "Razorpay");
  assert.equal(paymentReceivedBy(legacyGatewayPayment), "System – Razorpay");
  assert.equal(
    paymentChannelLabel({
      ...legacyGatewayPayment,
      gatewayMethod: "net banking",
      gatewayBank: "HDFC",
    }),
    "Net Banking · HDFC",
  );
});

test("receipt does not repeat an office payment method as Bank / UPI", () => {
  assert.equal(paymentBankOrUpi({ method: "UPI" }), "-");
  assert.equal(
    paymentBankOrUpi({
      method: "ONLINE",
      gatewayMethod: "netbanking",
      gatewayBank: "HDFC",
    }),
    "Net Banking · HDFC",
  );
});

test("receipt affiliation is campus academic-unit specific and includes its number", () => {
  assert.equal(
    receiptAffiliationLine({
      curriculumOrAffiliationId: "CBSE",
      affiliationName: "CBSE, New Delhi",
      affiliationNumber: "830123",
    }),
    "Affiliated to CBSE, New Delhi | Affiliation No. 830123",
  );
  assert.equal(
    receiptAffiliationLine({ curriculumOrAffiliationId: "STATE_BOARD" }),
    "Affiliated to State Board",
  );
  assert.equal(receiptAffiliationLine({ curriculumOrAffiliationId: "UNSPECIFIED" }), undefined);
});

test("receipt allocator retries only the receipt number unique-index collision", () => {
  assert.equal(
    isDuplicateReceiptNumber({
      code: 11000,
      message: "duplicate key error index: tenantId_1_receiptNumber_1",
    }),
    true,
  );
  assert.equal(
    isDuplicateReceiptNumber({
      message: "duplicate key error index: tenantId_1_receiptNumber_1",
    }),
    true,
  );
  assert.equal(isDuplicateReceiptNumber({ code: 11000, keyPattern: { idempotencyKey: 1 } }), false);
  assert.equal(isDuplicateReceiptNumber(new Error("network timeout")), false);
});

test("receipt collision retries use a fresh numbering idempotency key", () => {
  const first = createReceiptCollisionKey("payment-request-1", 1);
  const second = createReceiptCollisionKey("payment-request-1", 1);
  assert.notEqual(first, second);
  assert.match(first, /^payment-request-1:receipt-collision:1:/);
});

test("receipt academic year uses the code without repeating the Academic Year label", () => {
  assert.equal(
    receiptAcademicYearLabel({ name: "Academic Year 2026-2027", code: "2026-27" }),
    "2026-27",
  );
  assert.equal(
    receiptAcademicYearLabel({ name: "Academic Year 2026-2027", code: "" }),
    "2026-2027",
  );
});

test("receipt institution name shrinks to fit without truncating the text", async () => {
  const document = await PDFDocument.create();
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const name = "Taata Education Trust (R). Bannigola";
  const availableWidth = 150;
  const fitted = fitReceiptInstitutionName(name, bold, 15, availableWidth);

  assert.equal(fitted.text, name);
  assert.ok(fitted.size < 15);
  assert.ok(bold.widthOfTextAtSize(fitted.text, fitted.size) <= availableWidth);
});

test("receipt header wraps long addresses without dropping the final location", async () => {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const address = "No 41, Main Road, Bannigola, Karnataka 583120, India";
  const lines = wrapReceiptText(address, font, 9.5, 115);

  assert.ok(lines.length > 1);
  assert.equal(lines.join(" "), address);
  assert.ok(lines.at(-1)?.endsWith("India"));
});

test("receipt PDF text keeps the automated payment label readable in standard PDF fonts", async () => {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);

  assert.equal(wrapReceiptText("System – Razorpay", font, 6.5, 120).join(" "), "System - Razorpay");
});

test("receipt logo PNGs are downsampled to a print-suitable size", () => {
  const source = new PNG({ width: 1200, height: 900 });
  let seed = 17;
  for (let index = 0; index < source.data.length; index += 1) {
    seed = (seed * 48271) % 2_147_483_647;
    source.data[index] = seed & 0xff;
  }
  const original = PNG.sync.write(source, { deflateLevel: 1 });
  const optimized = downsamplePngLogo(original);
  const decoded = PNG.sync.read(Buffer.from(optimized));

  assert.equal(decoded.width, 640);
  assert.equal(decoded.height, 480);
  assert.ok(optimized.byteLength < original.byteLength / 2);
});

function context(tenantId = "tenant_one"): RequestContext {
  return {
    requestId: "request",
    method: "POST",
    path: "/payments",
    headers: {},
    query: {},
    body: {},
    params: {},
    tenantContext: { tenantId, source: "x-tenant-id", resolvedAt: new Date() },
    authContext: {
      source: "headers",
      authenticatedAt: new Date(),
      user: {
        id: "cashier_1",
        permissions: ["finance.payment.collect", "finance.payment.read", "finance.receipt.read"],
        scopes: [
          {
            assignmentId: "test_scope",
            roleId: "tenant_admin",
            roleCode: "TENANT_ADMIN",
            scope: { scopeType: "TENANT" },
            permissions: [
              "finance.payment.collect",
              "finance.payment.read",
              "finance.receipt.read",
            ],
          },
        ],
        source: "headers",
      },
    },
  };
}

function scopedContext(scope: AuthAccessScope, permissions: Permission[]): RequestContext {
  const base = context();
  const auth = base.authContext!;
  return {
    ...base,
    authContext: {
      ...auth,
      user: {
        ...auth.user!,
        permissions,
        scopes: [
          {
            assignmentId: "scoped_test_role",
            roleId: "scoped_test_role",
            roleCode: "TEST",
            scope,
            permissions,
          },
        ],
      },
    },
  };
}

const receiptBranding = {
  institutionName: "Vebgenix Academy",
  campusName: "Central Campus",
  academicYearName: "2026 - 2027",
  admissionNumber: "ADM/2026-27/000101",
  className: "Class 10",
  collectedByName: "Finance Officer",
};

async function repositories(collectionPolicy: "FULL_ONLY" | "PARTIAL_ALLOWED" = "PARTIAL_ALLOWED") {
  const orders = new InMemoryFeeOrderRepository();
  const at = new Date("2026-06-01T00:00:00.000Z");
  const order = await orders.create("tenant_one", {
    admissionApplicationId: "application_1",
    studentId: "student_1",
    studentName: "Aarav Sharma",
    registrationNumber: "REG-20262027-00001",
    enrollmentId: "enrollment_1",
    campusId: "campus_1",
    academicYearId: "year_2026",
    programId: "program_1",
    classId: "class_10",
    mappingId: "mapping_1",
    structureId: "structure_1",
    structureCode: "FST-0001",
    structureName: "Class 10 Annual Fee",
    scheduleId: "schedule_1",
    scheduleCode: "FS-0001",
    scheduleName: "Annual Full Payment",
    collectionPolicy,
    currency: "INR",
    charges: [
      {
        id: "charge_1",
        feeHeadId: "head_1",
        feeHeadCode: "FH-0001",
        label: "Annual Tuition Fee",
        refundable: true,
        sequence: 1,
        amountMinor: 250_000,
        paidMinor: 0,
        balanceMinor: 250_000,
      },
    ],
    totalMinor: 250_000,
    paidMinor: 0,
    balanceMinor: 250_000,
    status: "OPEN",
    createdBy: "admin_1",
    createdAt: at,
    updatedAt: at,
  });
  return { orders, order, payments: new InMemoryPaymentRepository(orders) };
}

function input(orderId: string, amountMinor = 250_000) {
  return {
    studentId: "student_1",
    method: "UPI" as const,
    reference: "UPI-2026-001",
    idempotencyKey: "payment-request-1",
    allocations: [{ feeOrderId: orderId, amountMinor }],
  };
}

test("transfer credit counts once towards settlement and is explained on the receipt", async () => {
  const { orders, order, payments } = await repositories();
  await orders.replace("tenant_one", {
    ...order,
    transferCreditMinor: 10_000,
    balanceMinor: 240_000,
    charges: order.charges.map((charge) => ({
      ...charge,
      creditMinor: 10_000,
      balanceMinor: 240_000,
    })),
  });
  const first = await collectPayment(
    { ...input(order.id, 40_000), note: "Office deposit" },
    context(),
    { repository: payments },
  );
  const partial = (await orders.getById("tenant_one", order.id))!;
  assert.equal(partial.balanceMinor, 200_000);
  assert.equal(partial.status, "PARTIALLY_PAID");
  const deps = { repository: payments, feeOrderRepository: orders, receiptBranding };
  const receipt = await getReceipt(first.id, context(), deps);
  assert.match(receipt.note ?? "", /100.00 paid at the previous campus/);
  assert.match(receipt.note ?? "", /Office deposit/);
  assert.match(receipt.documentHtml, /paid at the previous campus/);
  assert.equal((await payments.getById("tenant_one", first.id))?.note, "Office deposit");
  const data = receipt.templateData as {
    feeItems: { previousPaid: number }[];
    summary: { totalPaidBefore: number };
  };
  assert.equal(data.feeItems[0]?.previousPaid, 100);
  assert.equal(data.summary.totalPaidBefore, 100);
  const second = await collectPayment(
    { ...input(order.id, 200_000), idempotencyKey: "remaining_fee" },
    context(),
    { repository: payments },
  );
  const paid = (await orders.getById("tenant_one", order.id))!;
  assert.equal(paid.balanceMinor, 0);
  assert.equal(paid.paidMinor, 240_000);
  assert.equal(paid.status, "PAID");
  assert.equal(paid.charges[0]?.balanceMinor, 0);
  assert.equal(paid.charges[0]?.creditMinor, 10_000);
  await assert.rejects(
    collectPayment({ ...input(order.id, 10_000), idempotencyKey: "already_paid" }, context(), {
      repository: payments,
    }),
    /not payable|balance/,
  );
  const pdf = await getReceiptDocument(second.id, context(), deps);
  assert.equal((await PDFDocument.load(pdf.bytes)).getPageCount(), 1);
});

test("a regenerated receipt uses the corrected fee label without editing the payment", async () => {
  const { orders, order, payments } = await repositories();
  const payment = await collectPayment(input(order.id), context(), { repository: payments });
  const originalPayment = await payments.getById("tenant_one", payment.id);
  const current = (await orders.getById("tenant_one", order.id))!;
  await orders.replace("tenant_one", {
    ...current,
    classId: "class_9",
    structureName: "Class 9 Annual Fee",
  });
  const receipt = await getReceipt(payment.id, context(), {
    repository: payments,
    feeOrderRepository: orders,
    receiptBranding: { ...receiptBranding, className: "Class 9" },
  });
  assert.equal(receipt.allocations[0]?.label, `${order.orderNumber} · Class 9 Annual Fee`);
  assert.match(receipt.documentHtml, /Class 9 Annual Fee/);
  assert.doesNotMatch(receipt.documentHtml, /Class 10 Annual Fee/);
  assert.deepEqual(await payments.getById("tenant_one", payment.id), originalPayment);
});

test("payment reports enrich class, section, and collector names only when requested", async () => {
  const { orders, order, payments } = await repositories();
  const payment = await collectPayment(input(order.id), context(), { repository: payments });
  const paymentReportDetails = async () => ({
    [payment.id]: { classSection: "Class 10 · Section A", collectedByName: "Finance Officer" },
  });
  const regularPage = await listPaymentPage(
    { campusId: "campus_1", academicYearId: "year_2026" },
    context(),
    { repository: payments, paymentReportDetails },
  );
  assert.equal("classSection" in (regularPage.items[0] ?? {}), false);

  const reportPage = await listPaymentPage(
    { campusId: "campus_1", academicYearId: "year_2026", includeReportDetails: true },
    context(),
    { repository: payments, feeOrderRepository: orders, paymentReportDetails },
  );
  assert.equal(reportPage.items[0]?.classSection, "Class 10 · Section A");
  assert.equal(reportPage.items[0]?.collectedByName, "Finance Officer");
});

test("payment history class filter matches payments allocated to that class's fee orders", async () => {
  const { orders, order, payments } = await repositories();
  const secondOrder = await orders.create("tenant_one", {
    ...order,
    studentId: "student_2",
    studentName: "Maya Rao",
    registrationNumber: "REG-20262027-00002",
    enrollmentId: "enrollment_2",
    classId: "class_2",
  });
  await collectPayment(input(order.id), context(), { repository: payments });
  await collectPayment(
    {
      ...input(secondOrder.id),
      studentId: "student_2",
      idempotencyKey: "payment-request-2",
    },
    context(),
    { repository: payments },
  );

  const classTenPayments = await listPaymentPage(
    { campusId: "campus_1", academicYearId: "year_2026", classId: "class_10" },
    context(),
    { repository: payments },
  );
  const classTwoPayments = await listPaymentPage(
    { campusId: "campus_1", academicYearId: "year_2026", classId: "class_2" },
    context(),
    { repository: payments },
  );
  const emptyClassPayments = await listPaymentPage(
    { campusId: "campus_1", academicYearId: "year_2026", classId: "class_3" },
    context(),
    { repository: payments },
  );

  assert.equal(classTenPayments.total, 1);
  assert.equal(classTenPayments.items[0]?.studentName, "Aarav Sharma");
  assert.equal(classTwoPayments.total, 1);
  assert.equal(classTwoPayments.items[0]?.studentName, "Maya Rao");
  assert.equal(emptyClassPayments.total, 0);
});

test("payment history combines multiple classes, payment methods, and fee statuses", async () => {
  const { orders, order, payments } = await repositories();
  const paidOrder = await orders.create("tenant_one", {
    ...order,
    studentId: "student_2",
    studentName: "Maya Rao",
    registrationNumber: "REG-20262027-00002",
    enrollmentId: "enrollment_2",
    classId: "class_2",
  });

  await collectPayment(input(order.id, 100_000), context(), { repository: payments });
  await collectPayment(
    {
      ...input(paidOrder.id),
      studentId: "student_2",
      idempotencyKey: "payment-request-2",
      method: "CASH",
    },
    context(),
    { repository: payments },
  );

  const combined = await listPaymentPage(
    {
      campusId: "campus_1",
      academicYearId: "year_2026",
      classIds: ["class_10", "class_2"],
      feeOrderStatuses: ["PARTIALLY_PAID", "PAID"],
      methods: ["UPI", "CASH"],
      statuses: ["SUCCESS"],
    },
    context(),
    { repository: payments },
  );
  assert.equal(combined.total, 2);

  const paidCash = await listPaymentPage(
    {
      campusId: "campus_1",
      academicYearId: "year_2026",
      classIds: ["class_10", "class_2"],
      feeOrderStatuses: ["PAID"],
      methods: ["CASH"],
    },
    context(),
    { repository: payments },
  );
  assert.equal(paidCash.total, 1);
  assert.equal(paidCash.items[0]?.studentName, "Maya Rao");
});

test("transfer history links the original receipt once, without changing collections or crossing campus permissions", async () => {
  const { orders, order, payments } = await repositories();
  const first = await collectPayment(input(order.id, 10_000), context(), { repository: payments });
  const source = (await orders.getById("tenant_one", order.id))!;
  await orders.replace("tenant_one", {
    ...source,
    transferId: "move-1",
    status: "CLOSED",
    closureReason: "CAMPUS_TRANSFER",
    closedBalanceMinor: source.balanceMinor,
    balanceMinor: 0,
  });
  const destination = await orders.create("tenant_one", {
    ...order,
    sourceId: "enrol-2",
    enrollmentId: "enrol-2",
    campusId: "north",
    classId: "class_11",
    transferId: "move-1",
    transferCreditMinor: 10_000,
    balanceMinor: 240_000,
    charges: order.charges.map((ch) => ({ ...ch, balanceMinor: 240_000, creditMinor: 10_000 })),
  });
  const second = await collectPayment(
    { ...input(destination.id, 240_000), idempotencyKey: "north-deposit" },
    context(),
    { repository: payments },
  );
  const other = await orders.create("tenant_one", {
    ...order,
    sourceId: "other",
    enrollmentId: "other",
    sourceType: "GENERAL",
  });
  await collectPayment({ ...input(other.id, 25_000), idempotencyKey: "other" }, context(), {
    repository: payments,
  });
  const deps = { repository: payments, feeOrderRepository: orders };
  const originalReceipt = await getReceipt(first.id, context(), { ...deps, receiptBranding });
  assert.equal(originalReceipt.receiptNumber, first.receiptNumber);
  assert.match(
    originalReceipt.note ?? "",
    /2,400.00 of the original fee was closed on campus transfer/,
  );
  assert.equal(
    (originalReceipt.templateData as { feeItems: { balance: number }[] }).feeItems[0]?.balance,
    0,
  );
  const filter = { campusId: "north", academicYearId: "year_2026", includeTransferReceipts: true };
  const result = await listPaymentPage(filter, context(), deps);
  assert.equal(result.total, 2);
  assert.deepEqual(result.items.map((x) => x.id).sort(), [first.id, second.id].sort());
  assert.equal(
    (
      await listPaymentPage(
        { ...filter, classId: "class_11", studentId: "student_1" },
        context(),
        deps,
      )
    ).total,
    2,
  );
  assert.equal(
    (await listPaymentPage({ ...filter, classId: "class_10" }, context(), deps)).total,
    0,
  );
  assert.equal(
    (await listPaymentPage({ ...filter, includeTransferReceipts: false }, context(), deps)).total,
    1,
  );
  assert.equal(
    (
      await listPaymentPage({ ...filter, includeReportDetails: true }, context(), {
        ...deps,
        paymentReportDetails: async () => ({}),
      })
    ).total,
    1,
  );
  assert.equal(
    (await listPaymentPage({ ...filter, search: first.receiptNumber }, context(), deps)).total,
    1,
  );
  assert.equal(
    (await listPaymentPage({ ...filter, academicYearId: "different" }, context(), deps)).total,
    0,
  );
  const limited = scopedContext({ scopeType: "CAMPUS", campusIds: ["north"] }, [
    "finance.payment.read",
  ]);
  assert.deepEqual(
    (await listPaymentPage(filter, limited, deps)).items.map((x) => x.id),
    [second.id],
  );
  const previousOnly = scopedContext({ scopeType: "CAMPUS", campusIds: ["campus_1"] }, [
    "finance.payment.read",
  ]);
  assert.equal((await listPaymentPage(filter, previousOnly, deps)).total, 0);
  await assert.rejects(
    listPaymentPage({ includeTransferReceipts: true }, context(), deps),
    /campus and academic year/,
  );
});

test("campus and class scopes constrain payment history on the server", async () => {
  const { orders, order, payments } = await repositories();
  const otherCampusOrder = await orders.create("tenant_one", {
    ...order,
    studentId: "student_2",
    studentName: "Maya Rao",
    registrationNumber: "REG-20262027-00002",
    enrollmentId: "enrollment_2",
    campusId: "campus_2",
    classId: "class_20",
  });
  await collectPayment(input(order.id), context(), { repository: payments });
  await collectPayment(
    { ...input(otherCampusOrder.id), studentId: "student_2", idempotencyKey: "payment-request-2" },
    context(),
    { repository: payments },
  );

  const campusResult = await listPaymentPage(
    {},
    scopedContext({ scopeType: "CAMPUS", campusIds: ["campus_1"] }, ["finance.payment.read"]),
    { repository: payments },
  );
  const classResult = await listPaymentPage(
    {},
    scopedContext({ scopeType: "CLASS", campusIds: ["campus_1"], classIds: ["class_10"] }, [
      "finance.payment.read",
    ]),
    { repository: payments, feeOrderRepository: orders },
  );
  assert.equal(campusResult.total, 1);
  assert.equal(campusResult.items[0]?.studentName, "Aarav Sharma");
  assert.equal(classResult.total, 1);
  assert.equal(classResult.items[0]?.studentName, "Aarav Sharma");
});

test("a scoped cashier cannot collect against another class fee order or read its receipt", async () => {
  const { orders, order, payments } = await repositories();
  const otherClassOrder = await orders.create("tenant_one", {
    ...order,
    studentId: "student_2",
    studentName: "Maya Rao",
    registrationNumber: "REG-20262027-00002",
    enrollmentId: "enrollment_2",
    classId: "class_2",
  });
  const scopedCashier = scopedContext(
    { scopeType: "CLASS", campusIds: ["campus_1"], classIds: ["class_10"] },
    ["finance.payment.collect", "finance.receipt.read"],
  );
  await assert.rejects(
    collectPayment({ ...input(otherClassOrder.id), studentId: "student_2" }, scopedCashier, {
      repository: payments,
      feeOrderRepository: orders,
    }),
    /outside the user's assigned campus or academic scope/,
  );
  assert.equal((await payments.list("tenant_one")).length, 0);

  const otherPayment = await collectPayment(
    { ...input(otherClassOrder.id), studentId: "student_2", idempotencyKey: "other_payment" },
    context(),
    { repository: payments },
  );
  await assert.rejects(
    getReceipt(otherPayment.id, scopedCashier, {
      repository: payments,
      feeOrderRepository: orders,
      receiptTemplateRepository: new InMemoryReceiptTemplateRepository(),
    }),
    /outside the user's assigned campus or academic scope/,
  );
});

test("backend derives receipt identity and payment data from the fee order", async () => {
  const { orders, order, payments } = await repositories();
  const payment = await collectPayment(input(order.id), context(), {
    repository: payments,
  });
  assert.equal(payment.receiptNumber, "RCP-YEAR2026-000001");
  assert.equal(payment.studentName, "Aarav Sharma");
  assert.equal(payment.amountMinor, 250_000);
  assert.equal(payment.allocations[0]?.label, `${order.orderNumber} · Class 10 Annual Fee`);
  const receipt = await getReceipt(payment.id, context(), {
    repository: payments,
    feeOrderRepository: orders,
    receiptBranding,
  });
  assert.equal(receipt.student.name, "Aarav Sharma");
  assert.equal(receipt.amountMinor, 250_000);
  assert.equal(receipt.documentHtml.includes("Aarav Sharma"), true);
  assert.equal(receipt.documentHtml.includes("Class 10 Annual Fee"), true);
  assert.equal(receipt.documentHtml.includes("Amount in words"), true);
  assert.equal(receipt.documentHtml.includes("Mode:"), true);
  assert.equal(receipt.documentHtml.includes("Balance"), true);
  const receiptData = receipt.templateData["receipt"] as { date: string };
  assert.equal(/\b\d{1,2}:\d{2}\b/.test(receiptData.date), false);
  assert.equal(/Date: [^<]*\b\d{1,2}:\d{2}\b/.test(receipt.documentHtml), false);
  assert.equal(receipt.fileName, "RCP-YEAR2026-000001.pdf");
  const document = await getReceiptDocument(payment.id, context(), {
    repository: payments,
    feeOrderRepository: orders,
    receiptBranding,
  });
  const twoCopyDocument = await getReceiptDocument(
    payment.id,
    context(),
    {
      repository: payments,
      feeOrderRepository: orders,
      receiptBranding,
    },
    "BOTH",
  );
  const shareDocument = await getReceiptDocument(
    payment.id,
    context(),
    {
      repository: payments,
      feeOrderRepository: orders,
      receiptBranding,
    },
    "STUDENT",
    "FULL_PAGE",
  );
  assert.equal(document.contentType, "application/pdf");
  assert.equal(new TextDecoder().decode(document.bytes.subarray(0, 4)), "%PDF");
  assert.equal(new TextDecoder().decode(twoCopyDocument.bytes.subarray(0, 4)), "%PDF");
  const singleCopyPdf = await PDFDocument.load(document.bytes);
  const bothCopyPdf = await PDFDocument.load(twoCopyDocument.bytes);
  const sharePdf = await PDFDocument.load(shareDocument.bytes);
  assert.equal(singleCopyPdf.getPageCount(), 1);
  assert.equal(bothCopyPdf.getPageCount(), 1);
  assert.ok(singleCopyPdf.getPage(0).getWidth() > singleCopyPdf.getPage(0).getHeight());
  assert.ok(bothCopyPdf.getPage(0).getWidth() > bothCopyPdf.getPage(0).getHeight());
  assert.ok(sharePdf.getPage(0).getHeight() > sharePdf.getPage(0).getWidth());
  assert.equal(twoCopyDocument.bytes.byteLength > document.bytes.byteLength, true);
  assert.equal((await orders.getById("tenant_one", order.id))?.status, "PAID");
  assert.equal((await orders.getById("tenant_one", order.id))?.balanceMinor, 0);
});

test("reference list filters and searches payment notes and transaction references", async () => {
  const { order, payments } = await repositories();
  await collectPayment(
    { ...input(order.id), note: "Imported receipt note for review" },
    context(),
    { repository: payments },
  );

  const page = await payments.listPage("tenant_one", {
    campusId: "campus_1",
    academicYearId: "year_2026",
    hasReference: true,
    search: "receipt note",
  });

  assert.equal(page.total, 1);
  assert.equal(page.items[0]?.note, "Imported receipt note for review");
});

test("partial collection updates the authoritative order balance", async () => {
  const { orders, order, payments } = await repositories();
  await collectPayment(input(order.id, 100_000), context(), {
    repository: payments,
  });
  const updated = await orders.getById("tenant_one", order.id);
  assert.equal(updated?.status, "PARTIALLY_PAID");
  assert.equal(updated?.paidMinor, 100_000);
  assert.equal(updated?.balanceMinor, 150_000);
});

test("allocates partial payments by fee-head priority and keeps one order open", async () => {
  const orders = new InMemoryFeeOrderRepository();
  const at = new Date("2026-06-01T00:00:00.000Z");
  const order = await orders.create("tenant_one", {
    admissionApplicationId: "application_2",
    studentId: "student_1",
    studentName: "Aarav Sharma",
    registrationNumber: "REG-20262027-00001",
    enrollmentId: "enrollment_2",
    campusId: "campus_1",
    academicYearId: "year_2026",
    programId: "program_1",
    classId: "class_1",
    mappingId: "mapping_2",
    structureId: "structure_2",
    structureCode: "FST-0002",
    structureName: "Class 1 Annual Fee",
    scheduleId: "schedule_2",
    scheduleCode: "FS-0002",
    scheduleName: "Annual collection",
    collectionPolicy: "PARTIAL_ALLOWED",
    currency: "INR",
    charges: [
      {
        id: "admission_charge",
        feeHeadId: "admission_head",
        feeHeadCode: "FH-0001",
        label: "Admission Fee",
        refundable: false,
        sequence: 1,
        amountMinor: 500_000,
        paidMinor: 0,
        balanceMinor: 500_000,
      },
      {
        id: "tuition_charge",
        feeHeadId: "tuition_head",
        feeHeadCode: "FH-0002",
        label: "Tuition Fee",
        refundable: false,
        sequence: 2,
        amountMinor: 2_000_000,
        paidMinor: 0,
        balanceMinor: 2_000_000,
      },
      {
        id: "exam_charge",
        feeHeadId: "exam_head",
        feeHeadCode: "FH-0003",
        label: "Examination Fee",
        refundable: false,
        sequence: 3,
        amountMinor: 200_000,
        paidMinor: 0,
        balanceMinor: 200_000,
      },
    ],
    totalMinor: 2_700_000,
    paidMinor: 0,
    balanceMinor: 2_700_000,
    status: "OPEN",
    createdBy: "admin_1",
    createdAt: at,
    updatedAt: at,
  });
  const payments = new InMemoryPaymentRepository(orders);
  const payment = await collectPayment(
    {
      studentId: "student_1",
      method: "CASH",
      note: "Annual fee part payment received at the accounts office",
      idempotencyKey: "annual-payment-1",
      allocations: [{ feeOrderId: order.id, amountMinor: 1_000_000 }],
    },
    context(),
    { repository: payments },
  );
  assert.equal(
    JSON.stringify(
      payment.allocations[0]?.chargeAllocations.map((item) => [item.label, item.amountMinor]),
    ),
    JSON.stringify([
      ["Admission Fee", 500_000],
      ["Tuition Fee", 500_000],
    ]),
  );
  assert.equal(payment.note, "Annual fee part payment received at the accounts office");
  const updated = await orders.getById("tenant_one", order.id);
  assert.equal(updated?.status, "PARTIALLY_PAID");
  assert.equal(updated?.balanceMinor, 1_700_000);
  assert.equal(updated?.charges[0]?.balanceMinor, 0);
  assert.equal(updated?.charges[1]?.balanceMinor, 1_500_000);
  assert.equal(updated?.charges[2]?.balanceMinor, 200_000);
});

test("supports validated manual fee-head allocation", async () => {
  const { orders, order, payments } = await repositories();
  const payment = await collectPayment(
    {
      ...input(order.id, 100_000),
      allocations: [
        {
          feeOrderId: order.id,
          amountMinor: 100_000,
          chargeAllocations: [{ chargeId: "charge_1", amountMinor: 100_000 }],
        },
      ],
    },
    context(),
    { repository: payments },
  );
  assert.equal(payment.allocations[0]?.chargeAllocations[0]?.amountMinor, 100_000);
  await assert.rejects(
    () =>
      collectPayment(
        {
          ...input(order.id, 50_000),
          idempotencyKey: "invalid-manual-allocation",
          allocations: [
            {
              feeOrderId: order.id,
              amountMinor: 50_000,
              chargeAllocations: [{ chargeId: "charge_1", amountMinor: 50_001 }],
            },
          ],
        },
        context(),
        { repository: payments },
      ),
    /charge allocation total must equal/,
  );
  assert.equal((await orders.getById("tenant_one", order.id))?.paidMinor, 100_000);
});

test("receipt PDF consumes the saved tenant receipt template", async () => {
  const { orders, order, payments } = await repositories();
  const templates = new InMemoryReceiptTemplateRepository();
  const payment = await collectPayment(input(order.id), context(), {
    repository: payments,
  });
  const defaultDocument = await getReceiptDocument(payment.id, context(), {
    repository: payments,
    feeOrderRepository: orders,
    receiptTemplateRepository: templates,
    receiptBranding,
  });
  await templates.save("tenant_one", "finance_admin", {
    title: "Official Collection Receipt",
    headerText: "Payment acknowledged by the institution",
    footerText: "Retain this receipt for institutional records.",
    signatureLabel: "Finance Officer",
    paperSize: "A4",
    accentColor: "#8B1E3F",
    showInstitutionLogo: true,
    showInstitutionAddress: true,
    showPaymentMethod: true,
    showPaymentReference: false,
  });
  const configuredDocument = await getReceiptDocument(payment.id, context(), {
    repository: payments,
    feeOrderRepository: orders,
    receiptTemplateRepository: templates,
    receiptBranding,
  });
  assert.equal(configuredDocument.bytes.byteLength !== defaultDocument.bytes.byteLength, true);
});

test("finance receipt exposes authoritative data for the shared HTML print template", async () => {
  const { orders, order, payments } = await repositories();
  const payment = await collectPayment(input(order.id), context(), { repository: payments });
  const receipt = await getReceipt(payment.id, context(), {
    repository: payments,
    feeOrderRepository: orders,
    receiptTemplateRepository: new InMemoryReceiptTemplateRepository(),
    receiptBranding,
  });
  const data = receipt.templateData as {
    institution: { name: string };
    receipt: { number: string; titleBanner: string; date: string; collectedBy: string };
    student: Record<string, unknown>;
    payment: { receivedBy: string; bankOrUpi: string; referenceLabel: string; reference: string };
    feeItems: Array<{ feeHead: string; paidNow: number }>;
    summary: { paidNow: number };
  };
  assert.equal(data.institution.name, receiptBranding.institutionName);
  assert.equal(data.receipt.number, payment.receiptNumber);
  assert.equal(data.receipt.titleBanner, "Fee payment receipt");
  assert.equal(data.receipt.collectedBy, receiptBranding.collectedByName);
  assert.equal(data.student.admissionNumber, receiptBranding.admissionNumber);
  assert.equal(receipt.student.admissionNumber, receiptBranding.admissionNumber);
  assert.equal(receipt.documentHtml.includes("Admission No."), true);
  assert.equal(receipt.documentHtml.includes(receiptBranding.admissionNumber), true);
  assert.equal(data.payment.receivedBy, receiptBranding.collectedByName);
  assert.equal(data.payment.bankOrUpi, "-");
  assert.equal(data.payment.referenceLabel, "Reference / UTR");
  assert.equal(data.payment.reference, "UPI-2026-001");
  assert.equal(receipt.documentHtml.includes("Academic Year"), false);
  assert.equal(/\b\d{1,2}:\d{2}\b/.test(data.receipt.date), false);
  assert.equal(/Date: [^<]*\b\d{1,2}:\d{2}\b/.test(receipt.documentHtml), false);
  assert.ok(receipt.documentHtml.includes(receiptBranding.collectedByName));
  assert.equal(receipt.documentHtml.includes("cashier_1"), false);
  assert.ok(receipt.documentHtml.includes("Mode: UPI · Bank / UPI: -"));
  assert.ok(data.feeItems.some((item) => item.feeHead.includes("Tuition") && item.paidNow > 0));
  assert.equal(data.summary.paidNow, payment.amountMinor / 100);
});

test("receipt uses the student's academic-unit affiliation and does not repeat the campus", async () => {
  const { orders, order, payments } = await repositories();
  const payment = await collectPayment(input(order.id), context(), { repository: payments });
  const templates = new InMemoryReceiptTemplateRepository();
  await templates.save("tenant_one", "finance_admin", {
    title: "Official Collection Receipt",
    headerText: "Legacy institution-wide board line",
    footerText: "Retain this receipt for institutional records.",
    signatureLabel: "Finance Officer",
    paperSize: "A4",
    accentColor: "#1e293b",
    showInstitutionLogo: true,
    showInstitutionAddress: true,
    showPaymentMethod: true,
    showPaymentReference: true,
  });
  const receipt = await getReceipt(payment.id, context(), {
    repository: payments,
    feeOrderRepository: orders,
    receiptTemplateRepository: templates,
    receiptBranding: {
      ...receiptBranding,
      academicUnitResolved: true,
      affiliationLine: "Affiliated to CBSE, New Delhi | Affiliation No. 830123",
    },
  });
  const institution = (receipt.templateData as { institution: { affiliation: string } })
    .institution;

  assert.equal(institution.affiliation, "Affiliated to CBSE, New Delhi | Affiliation No. 830123");
  assert.ok(
    receipt.documentHtml.includes("Affiliated to CBSE, New Delhi | Affiliation No. 830123"),
  );
  assert.equal(receipt.documentHtml.includes("Legacy institution-wide board line"), false);
  assert.equal(receipt.documentHtml.match(/Central Campus/g)?.length, 1);
});

test("Razorpay receipts separate gateway details from office reference fields", async () => {
  const { orders, order, payments } = await repositories();
  const payment = await payments.collect("tenant_one", "parent_actor_1", {
    studentId: order.studentId,
    method: "ONLINE",
    gatewayTransactionId: "pay_gateway_123456",
    gatewayMethod: "netbanking",
    gatewayBank: "HDFC",
    allocations: [{ feeOrderId: order.id, amountMinor: 100_000 }],
    idempotencyKey: "parent-online-payment-1",
  });
  const { collectedByName: _collectedByName, ...brandingWithoutCollector } = receiptBranding;
  const receipt = await getReceipt(payment.id, context(), {
    repository: payments,
    feeOrderRepository: orders,
    receiptTemplateRepository: new InMemoryReceiptTemplateRepository(),
    receiptBranding: brandingWithoutCollector,
  });
  const templateData = receipt.templateData as {
    payment: {
      receivedBy: string;
      bankOrUpi: string;
      gatewayTransactionId: string;
      reference: string;
      referenceLabel: string;
    };
  };

  assert.equal(templateData.payment.receivedBy, "System – Razorpay");
  assert.equal(templateData.payment.bankOrUpi, "Net Banking · HDFC");
  assert.equal(templateData.payment.referenceLabel, "Payment Gateway Transaction ID");
  assert.equal(templateData.payment.gatewayTransactionId, "pay_gateway_123456");
  assert.equal(templateData.payment.reference, "-");
  assert.equal(receipt.gatewayTransactionId, "pay_gateway_123456");
  assert.equal(receipt.reference, undefined);
  assert.equal(receipt.documentHtml.includes("System – Razorpay"), true);
  assert.equal(receipt.documentHtml.includes("Bank / UPI: Net Banking"), true);
  assert.equal(receipt.documentHtml.includes("Reference / UTR: pay_gateway_123456"), false);
  assert.equal(
    receipt.documentHtml.includes("Payment Gateway Transaction ID: pay_gateway_123456"),
    true,
  );

  const pdf = await getReceiptDocument(payment.id, context(), {
    repository: payments,
    feeOrderRepository: orders,
    receiptTemplateRepository: new InMemoryReceiptTemplateRepository(),
    receiptBranding: brandingWithoutCollector,
  });
  const renderedPdf = await PDFDocument.load(pdf.bytes);
  assert.equal(renderedPdf.getPageCount(), 1);
});

test("legacy Razorpay IDs never appear as Bank / UPI or as an office UTR", async () => {
  const { orders, order, payments } = await repositories();
  const payment = await payments.collect("tenant_one", "parent_actor_1", {
    studentId: order.studentId,
    method: "ONLINE",
    reference: "pay_gateway_legacy_123",
    gatewayMethod: "pay_gateway_legacy_123",
    gatewayBank: "pay_gateway_legacy_123",
    allocations: [{ feeOrderId: order.id, amountMinor: 100_000 }],
    idempotencyKey: "legacy-razorpay-receipt-1",
  });
  const receipt = await getReceipt(payment.id, context(), {
    repository: payments,
    feeOrderRepository: orders,
    receiptTemplateRepository: new InMemoryReceiptTemplateRepository(),
    receiptBranding,
  });
  const paymentDetails = (
    receipt.templateData as {
      payment: {
        bankOrUpi: string;
        receivedBy: string;
        reference: string;
        gatewayTransactionId: string;
      };
    }
  ).payment;

  assert.equal(paymentDetails.bankOrUpi, "Razorpay");
  assert.equal(paymentDetails.receivedBy, "System – Razorpay");
  assert.equal(paymentDetails.reference, "-");
  assert.equal(paymentDetails.gatewayTransactionId, "pay_gateway_legacy_123");
  assert.equal(receipt.documentHtml.includes("Bank / UPI: pay_gateway_legacy_123"), false);
  assert.equal(receipt.documentHtml.includes("Reference / UTR: pay_gateway_legacy_123"), false);
  assert.equal(receipt.documentHtml.match(/pay_gateway_legacy_123/g)?.length, 1);
});

test("full-only collection policy rejects a partial payment", async () => {
  const { order, payments } = await repositories("FULL_ONLY");
  await assert.rejects(
    () =>
      collectPayment(input(order.id, 100_000), context(), {
        repository: payments,
      }),
    /must clear the full balance/,
  );
});

test("idempotent collection does not reduce the balance twice", async () => {
  const { orders, order, payments } = await repositories();
  const first = await collectPayment(input(order.id, 100_000), context(), {
    repository: payments,
  });
  const second = await collectPayment(input(order.id, 100_000), context(), {
    repository: payments,
  });
  assert.equal(second.id, first.id);
  assert.equal((await orders.getById("tenant_one", order.id))?.balanceMinor, 150_000);
});

test("rejects overpayment and unknown fee orders", async () => {
  const { order, payments } = await repositories();
  await assert.rejects(
    () =>
      collectPayment(input(order.id, 250_001), context(), {
        repository: payments,
      }),
    /exceeds the balance/,
  );
  await assert.rejects(
    () =>
      collectPayment(input("fee_order_missing", 1), context(), {
        repository: payments,
      }),
    /not found/,
  );
});

test("receipt lookup is tenant isolated", async () => {
  const { order, payments } = await repositories();
  const payment = await collectPayment(input(order.id), context(), {
    repository: payments,
  });
  await assert.rejects(
    () => getReceipt(payment.id, context("tenant_two"), { repository: payments }),
    /not found/,
  );
});

test("allows non-cash collection without a transaction reference", async () => {
  const { order, payments } = await repositories();
  const payment = input(order.id);
  delete (payment as Partial<typeof payment>).reference;
  const collected = await collectPayment(payment, context(), { repository: payments });
  assert.equal(collected.method, "UPI");
  assert.equal(collected.reference, undefined);
});

test("allows cash collection without a transaction reference", async () => {
  const { order, payments } = await repositories();
  const payment = { ...input(order.id), method: "CASH" as const };
  delete (payment as Partial<typeof payment>).reference;
  const collected = await collectPayment(payment, context(), {
    repository: payments,
  });
  assert.equal(collected.method, "CASH");
  assert.equal(collected.reference, undefined);
});

test("rejects direct online collection outside the verified gateway flow", async () => {
  const { order, payments } = await repositories();
  await assert.rejects(
    () =>
      collectPayment(
        { ...input(order.id), method: "ONLINE", reference: "unverified-payment" },
        context(),
        { repository: payments },
      ),
    /must be completed through Razorpay Checkout/,
  );
  assert.equal((await payments.list("tenant_one")).length, 0);
});
