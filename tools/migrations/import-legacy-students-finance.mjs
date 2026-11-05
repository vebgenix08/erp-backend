import { createRequire } from "node:module";
import { argv, cwd, env } from "node:process";

const require = createRequire(`${cwd()}/backend/packages/mongodb/package.json`);
const { MongoClient } = require("mongodb");
const sourceUri = env.LEGACY_MONGODB_URI?.trim();
const targetUri = env.NEW_PROD_MONGODB_URI?.trim();
const sourceDatabase = env.LEGACY_MONGODB_DATABASE?.trim() || "vebgenix_prod";
const tenantSlug = env.TARGET_TENANT_SLUG?.trim() || "wisdomapp";
const apply = argv.includes("--apply");
if (!sourceUri || !targetUri)
  throw new Error("Set source and target MongoDB URIs in process environment.");
if (new URL(sourceUri).hostname === new URL(targetUri).hostname)
  throw new Error("Source and target clusters must differ.");
const sourceClient = new MongoClient(sourceUri, {
  serverSelectionTimeoutMS: 20_000,
  appName: "legacy-student-finance-migration-source",
});
const targetClient = new MongoClient(targetUri, {
  serverSelectionTimeoutMS: 20_000,
  appName: "legacy-student-finance-migration-target",
});
const sid = (prefix, value) => `${prefix}_legacy_${String(value)}`;
const key = (...values) =>
  values
    .map((value) =>
      String(value ?? "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " "),
    )
    .join("|");
const money = (value) => Math.round(Number(value ?? 0) * 100);
const when = (value, fallback = new Date()) => {
  const date = value ? new Date(value) : fallback;
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid source date: ${value}`);
  return date;
};
const statusForOrder = (paid, total) =>
  paid <= 0 ? "OPEN" : paid >= total ? "PAID" : "PARTIALLY_PAID";

try {
  await Promise.all([sourceClient.connect(), targetClient.connect()]);
  const source = sourceClient.db(sourceDatabase);
  const platform = targetClient.db("platform-service_prod");
  const tenant = await platform.collection("platform_tenants").findOne({ slug: tenantSlug });
  if (!tenant) throw new Error("Destination tenant was not found.");
  const tenantId = String(tenant._id);
  const actor = await targetClient
    .db("identity-service_prod")
    .collection("identity_users")
    .findOne({ tenantId, email: "dhanush@vebgenix.com", status: "ACTIVE" });
  if (!actor) throw new Error("Destination tenant admin actor was not found.");
  const actorId = actor.id ?? actor._id;
  const settings = targetClient.db("settings-service_prod");
  const academics = targetClient.db("academics-service_prod");
  const finance = targetClient.db("finance-service_prod");
  const [
    srcCampuses,
    srcClasses,
    srcEnrollments,
    srcStudents,
    srcOrders,
    srcPayments,
    srcTransactions,
    dstCampuses,
    dstClasses,
    dstYears,
    dstConfig,
  ] = await Promise.all([
    source.collection("campus").find({}).toArray(),
    source.collection("classes").find({}).toArray(),
    source.collection("studentacademicenrollments").find({ status: "ACTIVE" }).toArray(),
    source.collection("students").find({}).toArray(),
    source.collection("student_fee_orders").find({}).toArray(),
    source.collection("payments").find({ status: "SUCCESS" }).toArray(),
    source.collection("student_transactions").find({ status: "SUCCESS" }).toArray(),
    settings.collection("settings_campuses").find({ tenantId }).toArray(),
    academics.collection("academics_classes").find({ tenantId }).toArray(),
    settings.collection("settings_academic_years").find({ tenantId }).toArray(),
    finance.collection("finance_configuration").find({ tenantId }).toArray(),
  ]);
  if (srcStudents.length !== 655 || srcCampuses.length !== 3)
    throw new Error("Source counts changed; rerun audit before importing.");
  if (dstYears.length !== 1 || dstCampuses.length !== 3 || dstClasses.length !== 18)
    throw new Error("Destination academic structure is incomplete or changed.");
  const campusMap = new Map();
  for (const src of srcCampuses) {
    const dst = dstCampuses.find((item) => key(item.name) === key(src.name));
    if (!dst) throw new Error(`Unmapped source campus: ${src.name}`);
    campusMap.set(String(src._id), String(dst._id));
  }
  const targetClassMap = new Map();
  for (const src of srcClasses) {
    const campusId = campusMap.get(String(src.campusId));
    const dst = dstClasses.find(
      (item) => String(item.campusId) === campusId && key(item.name) === key(src.name),
    );
    if (dst) targetClassMap.set(String(src._id), dst);
  }
  const configMap = new Map(dstConfig.map((entry) => [String(entry._id), entry.record]));
  const feeHeads = new Map(
    dstConfig.filter((x) => x.kind === "FEE_HEAD").map((x) => [String(x._id), x.record]),
  );
  const sourceStudentById = new Map(srcStudents.map((x) => [String(x._id), x]));
  const enrollmentByStudent = new Map();
  for (const enrollment of srcEnrollments) {
    const id = String(enrollment.studentId);
    if (enrollmentByStudent.has(id))
      throw new Error(`Multiple active source enrollments for student ${id}`);
    enrollmentByStudent.set(id, enrollment);
  }
  const activeOrders = srcOrders.filter((order) => order.status !== "CANCELLED");
  const ordersByStudent = new Map();
  for (const order of activeOrders) {
    const id = String(order.student_id);
    const list = ordersByStudent.get(id) ?? [];
    list.push(order);
    ordersByStudent.set(id, list);
  }
  const enrollmentPlans = new Map();
  const unplaced = [];
  for (const student of srcStudents) {
    const studentId = String(student._id);
    const oldEnrollment = enrollmentByStudent.get(studentId);
    const relatedOrder = ordersByStudent.get(studentId)?.[0];
    const sourceClassId = relatedOrder?.class_id ?? oldEnrollment?.gradeId ?? student.classId;
    const targetClass = sourceClassId ? targetClassMap.get(String(sourceClassId)) : undefined;
    if (!targetClass) {
      if (relatedOrder)
        throw new Error(`Student ${studentId} has a fee order but no mappable class.`);
      unplaced.push(student);
      continue;
    }
    if (oldEnrollment && String(oldEnrollment.gradeId) !== String(sourceClassId)) {
      const topLevelAgrees = String(student.classId) === String(sourceClassId);
      const orderCampusAgrees =
        relatedOrder && String(relatedOrder.campus_id) === String(student.campusId);
      if (!topLevelAgrees || !orderCampusAgrees)
        throw new Error(
          `Conflicting class evidence for student ${studentId}; refusing to guess placement.`,
        );
    }
    const campusId = campusMap.get(
      String(relatedOrder?.campus_id ?? student.campusId ?? oldEnrollment?.campusId),
    );
    if (!campusId || campusId !== String(targetClass.campusId))
      throw new Error(`Campus/class mismatch for student ${studentId}.`);
    enrollmentPlans.set(studentId, { oldEnrollment, targetClass, campusId, relatedOrder });
  }
  const orderCountByStudent = new Map();
  for (const order of activeOrders)
    orderCountByStudent.set(
      String(order.student_id),
      (orderCountByStudent.get(String(order.student_id)) ?? 0) + 1,
    );
  if ([...orderCountByStudent.values()].some((count) => count > 1))
    throw new Error("Multiple active fee orders per student detected; stop and reconcile first.");
  if (enrollmentPlans.size !== 627 || unplaced.length !== 28 || activeOrders.length !== 627)
    throw new Error(
      `Unexpected mapped totals: enrollments=${enrollmentPlans.size}, noClass=${unplaced.length}, activeOrders=${activeOrders.length}.`,
    );

  const paymentsByOrder = new Map();
  for (const payment of srcPayments)
    for (const allocation of payment.orders ?? []) {
      const id = String(allocation.orderId);
      const list = paymentsByOrder.get(id) ?? [];
      list.push({ payment, allocation });
      paymentsByOrder.set(id, list);
    }
  const txByOrder = new Map();
  for (const tx of srcTransactions) {
    const id = String(tx.feeOrderId);
    const list = txByOrder.get(id) ?? [];
    list.push(tx);
    txByOrder.set(id, list);
  }
  const sourceOrderById = new Map(srcOrders.map((order) => [String(order._id), order]));
  const orderPlans = new Map();
  for (const order of activeOrders) {
    const orderId = String(order._id);
    const studentId = String(order.student_id);
    const plan = enrollmentPlans.get(studentId);
    if (!plan) throw new Error(`Fee order ${order.order_no} has no student placement.`);
    const schedule = configMap.get(sid("fee_schedule", order.fee_schedule_id));
    const structure = configMap.get(sid("fee_structure", order.fee_structure_id));
    const mapping = configMap.get(sid("fee_mapping", order.fee_structure_class_mapping_id));
    if (!schedule || !structure || !mapping)
      throw new Error(
        `Fee order ${order.order_no} has an unmapped schedule, structure, or class mapping.`,
      );
    const charges = (order.fee_heads ?? []).map((head, index) => {
      const feeHeadId = sid("fee_head", head.fee_head_id);
      const feeHead = feeHeads.get(feeHeadId);
      if (!feeHead) throw new Error(`Unknown fee head on ${order.order_no}.`);
      const amountMinor = money(head.final_amount ?? head.original_amount);
      return {
        id: `${sid("fee_order", order._id)}:charge:${index + 1}`,
        feeHeadId,
        feeHeadCode: feeHead.code,
        label: head.fee_head_name || feeHead.name,
        refundable: feeHead.refundable === true,
        sequence: index + 1,
        amountMinor,
        paidMinor: 0,
        balanceMinor: amountMinor,
      };
    });
    const totalMinor = money(order.payable_amount);
    if (charges.reduce((n, x) => n + x.amountMinor, 0) !== totalMinor)
      throw new Error(`Charge total mismatch for ${order.order_no}.`);
    const txs = txByOrder.get(orderId) ?? [];
    const transactionPaid = txs.reduce((n, tx) => n + money(tx.amount), 0);
    const recordedPaid = money(order.paid_amount);
    if (
      transactionPaid !== recordedPaid &&
      !["FEE_26-27_ORD_000550", "FEE_26-27_ORD_000200"].includes(order.order_no)
    )
      throw new Error(`Unexpected order/transaction paid variance for ${order.order_no}.`);
    const paidMinor = transactionPaid;
    if (paidMinor > totalMinor)
      throw new Error(`Payments exceed payable total for ${order.order_no}.`);
    orderPlans.set(orderId, {
      source: order,
      studentId,
      plan,
      charges,
      totalMinor,
      paidMinor,
      transactionPaid,
      recordedPaid,
    });
  }

  const paymentPlans = [];
  const usedTransactions = new Set();
  for (const payment of srcPayments) {
    const sourceAllocations = payment.orders ?? [];
    const mappedAllocations = [];
    for (const allocation of sourceAllocations) {
      const orderId = String(allocation.orderId);
      const orderPlan = orderPlans.get(orderId);
      if (!orderPlan)
        throw new Error(`Receipt ${payment.receiptNumber} points to a canceled or unmapped order.`);
      const txs = (txByOrder.get(orderId) ?? []).filter(
        (tx) => !usedTransactions.has(String(tx._id)),
      );
      const matching = txs.sort(
        (a, b) =>
          Math.abs(when(a.createdAt).getTime() - when(payment.paidAt).getTime()) -
          Math.abs(when(b.createdAt).getTime() - when(payment.paidAt).getTime()),
      )[0];
      if (!matching)
        throw new Error(`Receipt ${payment.receiptNumber} has no matching ledger transaction.`);
      usedTransactions.add(String(matching._id));
      mappedAllocations.push({ orderId, amountMinor: money(matching.amount) });
    }
    const amountMinor = money(payment.totalPaidAmount ?? payment.amount);
    if (mappedAllocations.reduce((n, x) => n + x.amountMinor, 0) !== amountMinor)
      throw new Error(`Receipt/transaction mismatch for ${payment.receiptNumber}.`);
    paymentPlans.push({ source: payment, amountMinor, allocations: mappedAllocations });
  }
  if (usedTransactions.size !== srcTransactions.length)
    throw new Error("Some ledger transactions did not map to receipts.");
  const varianceRows = [...orderPlans.values()]
    .filter((plan) => plan.transactionPaid !== plan.recordedPaid)
    .map((plan) => ({
      orderNumber: plan.source.order_no,
      sourceRecordedPaidMinor: plan.recordedPaid,
      receiptAndTransactionPaidMinor: plan.transactionPaid,
      differenceMinor: plan.transactionPaid - plan.recordedPaid,
    }));
  const noClassOutput = unplaced.map((student) => ({
    name: student.fullName || student.firstName || "(name missing)",
    admissionNumber: student.admissionNo || "",
    registrationNumber: student.registrationNumber || "",
    campusId: campusMap.get(String(student.campusId)) || "",
  }));
  const summary = {
    mode: apply ? "APPLY" : "DRY_RUN",
    tenant: { id: tenantId, name: tenant.name },
    students: srcStudents.length,
    placedStudents: enrollmentPlans.size,
    needsPlacement: unplaced.length,
    activeFeeOrders: activeOrders.length,
    cancelledFeeOrdersArchived: srcOrders.length - activeOrders.length,
    payments: paymentPlans.length,
    transactions: srcTransactions.length,
    sourceRecordedPaidMinor: activeOrders.reduce((n, order) => n + money(order.paid_amount), 0),
    receiptPaidMinor: paymentPlans.reduce((n, payment) => n + payment.amountMinor, 0),
    reconciliations: varianceRows,
    studentsWithoutClass: noClassOutput,
  };

  const targetCollections = {
    students: academics.collection("academics_students"),
    enrollments: academics.collection("academics_enrollments"),
    orders: finance.collection("finance_fee_orders"),
    payments: finance.collection("finance_payments"),
    transactions: finance.collection("finance_student_transactions"),
    archive: finance.collection("finance_legacy_migration_archive"),
  };
  const existing = await Promise.all(
    Object.entries(targetCollections).map(async ([name, collection]) => [
      name,
      await collection.countDocuments({ tenantId }),
    ]),
  );
  if (existing.some(([, count]) => count > 0))
    throw new Error(
      `Target migration collections are not empty: ${JSON.stringify(existing)}. No writes performed.`,
    );
  await Promise.all([
    targetCollections.students.createIndex(
      { tenantId: 1, admissionApplicationId: 1 },
      { unique: true },
    ),
    targetCollections.students.createIndex(
      { tenantId: 1, registrationNumber: 1 },
      { unique: true },
    ),
    targetCollections.students.createIndex({ tenantId: 1, admissionNumber: 1 }, { unique: true }),
    targetCollections.enrollments.createIndex(
      { tenantId: 1, studentId: 1 },
      {
        unique: true,
        partialFilterExpression: { status: "ACTIVE" },
        name: "uq_active_student_enrollment",
      },
    ),
    targetCollections.enrollments.createIndex({
      tenantId: 1,
      campusId: 1,
      academicYearId: 1,
      classId: 1,
      sectionId: 1,
    }),
    targetCollections.orders.createIndex(
      { tenantId: 1, "record.enrollmentId": 1 },
      { unique: true },
    ),
    targetCollections.orders.createIndex(
      { tenantId: 1, "record.orderNumber": 1 },
      { unique: true },
    ),
    targetCollections.payments.createIndex({ tenantId: 1, receiptNumber: 1 }, { unique: true }),
    targetCollections.transactions.createIndex({ tenantId: 1, feeOrderId: 1, createdAt: 1 }),
  ]);
  console.log(JSON.stringify(summary, null, 2));
  if (!apply) {
    console.log("Dry run only. Use --apply after reviewing the mapping report.");
    process.exitCode = 0;
  } else {
    const now = new Date();
    const studentDocs = srcStudents.map((student) => {
      const id = sid("student", student._id);
      const guardians = Array.isArray(student.guardians) ? student.guardians : [];
      const guardian = guardians.find((x) => x?.name || x?.fullName || x?.phone) ?? {};
      return {
        _id: id,
        id,
        tenantId,
        admissionApplicationId: `legacy_record_${String(student._id)}`,
        admissionNumber: String(
          student.admissionNo || student.registrationNumber || `LEGACY-${String(student._id)}`,
        ),
        registrationNumber: String(
          student.registrationNumber || student.admissionNo || `LEGACY-${String(student._id)}`,
        ),
        name: String(student.fullName || student.firstName || "Unnamed student").trim(),
        ...(student.dateOfBirth ? { dateOfBirth: when(student.dateOfBirth) } : {}),
        ...(student.gender ? { gender: String(student.gender).toUpperCase() } : {}),
        phone: typeof student.phone === "string" ? student.phone : "",
        ...(student.email ? { email: student.email } : {}),
        ...(student.address ? { address: student.address } : {}),
        guardian: {
          name: String(guardian.name || guardian.fullName || ""),
          ...(guardian.phone ? { phone: String(guardian.phone) } : {}),
          ...(guardian.relation ? { relation: String(guardian.relation) } : {}),
        },
        status: student.status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
        placementStatus: enrollmentPlans.has(String(student._id)) ? "PLACED" : "NEEDS_PLACEMENT",
        createdBy: actorId,
        createdAt: when(student.createdAt, now),
        updatedAt: when(student.updatedAt, now),
        migration: { source: "legacy_erp", sourceId: String(student._id) },
      };
    });
    const enrollmentDocs = [...enrollmentPlans.entries()].map(([sourceStudentId, plan]) => {
      const student = sourceStudentById.get(sourceStudentId);
      const old = plan.oldEnrollment;
      const id = sid("enrollment", old?._id ?? `reconstructed_${sourceStudentId}`);
      return {
        _id: id,
        id,
        tenantId,
        studentId: sid("student", sourceStudentId),
        campusId: plan.campusId,
        academicYearId: String(dstYears[0]._id),
        programId: String(plan.targetClass.programId),
        classId: String(plan.targetClass._id),
        status: "ACTIVE",
        enrolledAt: when(
          old?.joiningDate ?? student.admissionConfirmedAt ?? student.createdAt,
          now,
        ),
        createdBy: actorId,
        createdAt: when(old?.createdAt ?? student.createdAt, now),
        updatedAt: when(old?.updatedAt ?? student.updatedAt, now),
        ...(old
          ? { migration: { source: "legacy_erp", sourceId: String(old._id) } }
          : {
              migration: {
                source: "legacy_erp",
                sourceId: sourceStudentId,
                reconstructedFromClassAndFeeOrder: true,
              },
            }),
      };
    });
    const orderDocs = [...orderPlans.values()].map(
      ({ source: order, studentId, plan, charges, totalMinor, paidMinor }) => {
        const sourceStudent = sourceStudentById.get(studentId);
        const enrollmentId = sid(
          "enrollment",
          plan.oldEnrollment?._id ?? `reconstructed_${studentId}`,
        );
        const status = statusForOrder(paidMinor, totalMinor);
        const id = sid("fee_order", order._id);
        return {
          _id: id,
          tenantId,
          record: {
            id,
            tenantId,
            orderNumber: String(order.order_no),
            sourceType: "ANNUAL",
            sourceId: String(order._id),
            studentId: sid("student", studentId),
            studentName: String(
              sourceStudent.fullName || sourceStudent.firstName || "Unnamed student",
            ),
            registrationNumber: String(
              sourceStudent.registrationNumber ||
                sourceStudent.admissionNo ||
                `LEGACY-${studentId}`,
            ),
            enrollmentId,
            admissionApplicationId: `legacy_record_${studentId}`,
            campusId: plan.campusId,
            academicYearId: String(dstYears[0]._id),
            programId: String(plan.targetClass.programId),
            classId: String(plan.targetClass._id),
            ...(order.section_id ? {} : {}),
            mappingId: sid("fee_mapping", order.fee_structure_class_mapping_id),
            structureId: sid("fee_structure", order.fee_structure_id),
            structureCode: configMap.get(sid("fee_structure", order.fee_structure_id)).code,
            structureName: configMap.get(sid("fee_structure", order.fee_structure_id)).name,
            scheduleId: sid("fee_schedule", order.fee_schedule_id),
            scheduleCode: configMap.get(sid("fee_schedule", order.fee_schedule_id)).code,
            scheduleName: configMap.get(sid("fee_schedule", order.fee_schedule_id)).name,
            collectionPolicy: configMap.get(sid("fee_schedule", order.fee_schedule_id))
              .collectionPolicy,
            currency: "INR",
            charges,
            totalMinor,
            paidMinor,
            balanceMinor: totalMinor - paidMinor,
            status,
            createdBy: actorId,
            createdAt: when(order.createdAt),
            updatedAt: when(order.updatedAt),
            migration: {
              source: "legacy_erp",
              sourceId: String(order._id),
              sourceRecordedPaidMinor: money(order.paid_amount),
              reconciledFromSuccessfulReceiptsAndTransactions:
                paidMinor !== money(order.paid_amount),
            },
          },
        };
      },
    );
    const paymentDocs = paymentPlans.map(({ source: payment, amountMinor, allocations }) => {
      const student = sourceStudentById.get(String(payment.studentId));
      const studentPlan = enrollmentPlans.get(String(payment.studentId));
      const id = sid("payment", payment._id);
      const method = {
        CASH: "CASH",
        UPI: "UPI",
        CARD: "CARD",
        BANK_TRANSFER: "BANK_TRANSFER",
        CHEQUE: "CHEQUE",
        ONLINE: "ONLINE",
      }[String(payment.method).toUpperCase()];
      if (!method) throw new Error(`Unsupported payment method ${payment.method}`);
      const mapped = allocations.map((allocation) => {
        const plan = orderPlans.get(allocation.orderId);
        let remaining = allocation.amountMinor;
        const chargeAllocations = plan.charges
          .map((charge) => {
            const amount = Math.min(charge.balanceMinor, remaining);
            remaining -= amount;
            return {
              chargeId: charge.id,
              feeHeadId: charge.feeHeadId,
              label: charge.label,
              amountMinor: amount,
            };
          })
          .filter((x) => x.amountMinor > 0);
        if (remaining)
          throw new Error(`Receipt allocation exceeds fee balance for ${payment.receiptNumber}.`);
        for (const charge of plan.charges) {
          const applied = chargeAllocations.find((x) => x.chargeId === charge.id)?.amountMinor ?? 0;
          charge.paidMinor += applied;
          charge.balanceMinor -= applied;
        }
        return {
          feeOrderId: sid("fee_order", allocation.orderId),
          label: plan.source.order_no,
          amountMinor: allocation.amountMinor,
          chargeAllocations,
        };
      });
      const result = {
        _id: id,
        id,
        tenantId,
        campusId: studentPlan.campusId,
        academicYearId: String(dstYears[0]._id),
        studentId: sid("student", payment.studentId),
        studentName: String(student.fullName || student.firstName || "Unnamed student"),
        receiptNumber: String(payment.receiptNumber),
        amountMinor,
        reversedMinor: 0,
        currency: "INR",
        method,
        ...(payment.reference ? { reference: String(payment.reference) } : {}),
        allocations: mapped,
        status: "SUCCESS",
        idempotencyKey: `legacy:${String(payment._id)}`,
        collectedBy: actorId,
        paidAt: when(payment.paidAt),
        createdAt: when(payment.createdAt),
        updatedAt: when(payment.updatedAt),
        migration: { source: "legacy_erp", sourceId: String(payment._id) },
      };
      return result;
    });
    // Payments above allocate by transaction evidence; recompute charge paid values from the complete payment stream.
    for (const [orderId, plan] of orderPlans) {
      const applied = paymentDocs
        .flatMap((payment) => payment.allocations)
        .filter((allocation) => allocation.feeOrderId === sid("fee_order", orderId))
        .reduce((n, allocation) => n + allocation.amountMinor, 0);
      if (applied !== plan.paidMinor)
        throw new Error(`Receipt allocations do not reconcile for ${plan.source.order_no}.`);
      if (plan.charges.reduce((n, charge) => n + charge.paidMinor, 0) !== plan.paidMinor)
        throw new Error(`Fee-head allocations do not reconcile for ${plan.source.order_no}.`);
    }
    const transactionDocs = srcTransactions.map((tx) => ({
      _id: sid("transaction", tx._id),
      id: sid("transaction", tx._id),
      tenantId,
      campusId: campusMap.get(String(tx.campusId)),
      academicYearId: String(dstYears[0]._id),
      studentId: sid("student", tx.studentId),
      feeOrderId: sid("fee_order", tx.feeOrderId),
      transactionType: String(tx.transactionType),
      status: String(tx.status),
      amountMinor: money(tx.amount),
      balanceBeforeMinor: money(tx.balanceBefore),
      balanceAfterMinor: money(tx.balanceAfter),
      metadata: tx.metadata ?? {},
      createdBy: actorId,
      createdAt: when(tx.createdAt),
      updatedAt: when(tx.updatedAt),
      migration: { source: "legacy_erp", sourceId: String(tx._id) },
    }));
    const canceled = srcOrders
      .filter((order) => order.status === "CANCELLED")
      .map((order) => ({
        _id: sid("cancelled_order_archive", order._id),
        tenantId,
        type: "CANCELLED_FEE_ORDER",
        sourceId: String(order._id),
        record: order,
        archivedAt: now,
      }));
    const recon = varianceRows.map((row) => ({
      _id: `reconciliation:${row.orderNumber}`,
      tenantId,
      type: "PAID_AMOUNT_RECONCILIATION",
      ...row,
      evidence: "Successful source payment receipt and student transaction",
      createdAt: now,
    }));
    const documents = {
      students: studentDocs,
      enrollments: enrollmentDocs,
      orders: orderDocs,
      payments: paymentDocs,
      transactions: transactionDocs,
      archive: [...canceled, ...recon],
    };
    const session = targetClient.startSession();
    let verify;
    try {
      await session.withTransaction(
        async () => {
          for (const [name, collection] of Object.entries(targetCollections)) {
            const docs = documents[name];
            if (docs.length) await collection.insertMany(docs, { ordered: true, session });
          }
          verify = {
            students: await targetCollections.students.countDocuments({ tenantId }, { session }),
            enrollments: await targetCollections.enrollments.countDocuments(
              { tenantId, status: "ACTIVE" },
              { session },
            ),
            feeOrders: await targetCollections.orders.countDocuments({ tenantId }, { session }),
            payments: await targetCollections.payments.countDocuments({ tenantId }, { session }),
            transactions: await targetCollections.transactions.countDocuments(
              { tenantId },
              { session },
            ),
            archive: await targetCollections.archive.countDocuments({ tenantId }, { session }),
          };
          if (
            verify.students !== 655 ||
            verify.enrollments !== 627 ||
            verify.feeOrders !== 627 ||
            verify.payments !== 290 ||
            verify.transactions !== 290
          )
            throw new Error(`Post-import count validation failed: ${JSON.stringify(verify)}`);
        },
        { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
      );
    } finally {
      await session.endSession();
    }
    if (
      verify.students !== 655 ||
      verify.enrollments !== 627 ||
      verify.feeOrders !== 627 ||
      verify.payments !== 290 ||
      verify.transactions !== 290
    )
      throw new Error(`Post-import count validation failed: ${JSON.stringify(verify)}`);
    console.log(JSON.stringify({ ...summary, committed: true, verified: verify }, null, 2));
  }
} finally {
  await Promise.allSettled([sourceClient.close(), targetClient.close()]);
}
