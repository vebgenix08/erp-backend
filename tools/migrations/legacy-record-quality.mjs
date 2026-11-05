import { createRequire } from "node:module";
import { cwd, env } from "node:process";

const require = createRequire(`${cwd()}/backend/packages/mongodb/package.json`);
const { MongoClient } = require("mongodb");
const uri = env.LEGACY_MONGODB_URI?.trim();
const database = env.LEGACY_MONGODB_DATABASE?.trim();
if (!uri || !database) throw new Error("Set LEGACY_MONGODB_URI and LEGACY_MONGODB_DATABASE.");

const client = new MongoClient(uri, {
  serverSelectionTimeoutMS: 20_000,
  appName: "legacy-erp-record-quality-audit",
});
const sum = (values) => values.reduce((total, value) => total + (Number(value) || 0), 0);

try {
  await client.connect();
  const db = client.db(database);
  const students = db.collection("students");
  const orders = db.collection("student_fee_orders");
  const payments = db.collection("payments");
  const applications = db.collection("applications");
  const studentCount = await students.countDocuments();
  const completeness = {};
  for (const [field, filter] of Object.entries({
    phone: { phone: { $type: "string", $ne: "" } },
    email: { email: { $type: "string", $ne: "" } },
    dateOfBirth: { dateOfBirth: { $type: "date" } },
    gender: { gender: { $type: "string", $ne: "" } },
    address: { address: { $type: "string", $ne: "" } },
    guardian: { guardians: { $type: "array", $ne: [] } },
    classId: { classId: { $exists: true, $ne: null } },
  })) {
    completeness[field] = await students.countDocuments(filter);
  }
  const studentRows = await students
    .find(
      {},
      {
        projection: {
          _id: 1,
          classId: 1,
          campusId: 1,
          academicYearId: 1,
          fullName: 1,
          firstName: 1,
          dateOfBirth: 1,
        },
      },
    )
    .toArray();
  const enrollmentRows = await db
    .collection("studentacademicenrollments")
    .find(
      {},
      { projection: { studentId: 1, gradeId: 1, campusId: 1, academicYearId: 1, status: 1 } },
    )
    .toArray();
  const enrollmentByStudent = new Map();
  for (const enrollment of enrollmentRows) {
    const key = String(enrollment.studentId);
    const list = enrollmentByStudent.get(key) ?? [];
    list.push(enrollment);
    enrollmentByStudent.set(key, list);
  }
  const orderStudentIds = new Set(
    (await orders.find({}, { projection: { student_id: 1 } }).toArray()).map((item) =>
      String(item.student_id),
    ),
  );
  let noEnrollment = 0;
  let classWithoutEnrollment = 0;
  let enrollmentWithoutClass = 0;
  let classEnrollmentMismatch = 0;
  let multipleActiveEnrollments = 0;
  let noEnrollmentWithFeeOrderAndClass = 0;
  let noEnrollmentWithFeeOrderButNoClass = 0;
  for (const student of studentRows) {
    const records = enrollmentByStudent.get(String(student._id)) ?? [];
    if (records.length === 0) {
      noEnrollment += 1;
      if (student.classId) classWithoutEnrollment += 1;
      if (orderStudentIds.has(String(student._id))) {
        if (student.classId) noEnrollmentWithFeeOrderAndClass += 1;
        else noEnrollmentWithFeeOrderButNoClass += 1;
      }
    }
    if (!student.classId && records.length > 0) enrollmentWithoutClass += 1;
    if (records.filter((item) => item.status === "ACTIVE").length > 1)
      multipleActiveEnrollments += 1;
    if (student.classId && records.some((item) => String(item.gradeId) !== String(student.classId)))
      classEnrollmentMismatch += 1;
  }

  const classRows = await db
    .collection("classes")
    .find({}, { projection: { _id: 1, campusId: 1, programId: 1, name: 1, code: 1 } })
    .toArray();
  const programRows = await db
    .collection("programs")
    .find({}, { projection: { _id: 1, campusId: 1, name: 1, code: 1 } })
    .toArray();
  const campusNames = new Map(
    (
      await db
        .collection("campus")
        .find({}, { projection: { name: 1 } })
        .toArray()
    ).map((item) => [String(item._id), item.name]),
  );
  const programNames = new Map(programRows.map((item) => [String(item._id), item.name]));
  const classByCampus = {};
  for (const item of classRows) {
    const campus = campusNames.get(String(item.campusId)) ?? "Unknown campus";
    const program = programNames.get(String(item.programId)) ?? "No linked program";
    classByCampus[campus] ??= {};
    classByCampus[campus][program] ??= { total: 0, classNames: [] };
    classByCampus[campus][program].total += 1;
    classByCampus[campus][program].classNames.push(item.name);
  }

  const orderRows = await orders
    .find(
      {},
      {
        projection: {
          _id: 1,
          student_id: 1,
          class_id: 1,
          order_no: 1,
          installment_no: 1,
          gross_amount: 1,
          payable_amount: 1,
          paid_amount: 1,
          balance_amount: 1,
          fee_heads: 1,
          status: 1,
          payment_status: 1,
        },
      },
    )
    .toArray();
  const activeOrderRows = orderRows.filter((item) => item.status !== "CANCELLED");
  const activeOrderCountsByStudent = new Map();
  for (const order of activeOrderRows) {
    const key = String(order.student_id);
    activeOrderCountsByStudent.set(key, (activeOrderCountsByStudent.get(key) ?? 0) + 1);
  }
  const activeOrderMultiplicity = {
    students: activeOrderCountsByStudent.size,
    multipleOrders: [...activeOrderCountsByStudent.values()].filter((value) => value > 1).length,
  };
  const activeOrderTotals = {
    count: activeOrderRows.length,
    payable: sum(activeOrderRows.map((item) => item.payable_amount)),
    paid: sum(activeOrderRows.map((item) => item.paid_amount)),
    balance: sum(activeOrderRows.map((item) => item.balance_amount)),
  };
  let orderComponentTotalMismatch = 0;
  let orderBalanceMismatch = 0;
  let headPaidTotalMismatch = 0;
  for (const order of orderRows) {
    const heads = Array.isArray(order.fee_heads) ? order.fee_heads : [];
    const amountKeys = heads.length ? Object.keys(heads[0]).sort() : [];
    const componentAmount = sum(heads.map((item) => item.amount ?? item.gross_amount));
    if (heads.length && componentAmount && componentAmount !== Number(order.gross_amount))
      orderComponentTotalMismatch += 1;
    const componentPaid = sum(heads.map((item) => item.paid_amount));
    if (componentPaid !== Number(order.paid_amount ?? 0)) headPaidTotalMismatch += 1;
    if (
      Number(order.payable_amount) !==
      Number(order.paid_amount ?? 0) + Number(order.balance_amount ?? 0)
    )
      orderBalanceMismatch += 1;
    order._feeHeadKeys = amountKeys;
  }
  const paymentSample = await payments.findOne({}, { projection: { orders: 1 } });
  const paymentOrderKeys =
    paymentSample?.orders?.[0] && typeof paymentSample.orders[0] === "object"
      ? Object.keys(paymentSample.orders[0]).sort()
      : [];
  const paymentRows = await payments
    .find({}, { projection: { receiptNumber: 1, totalPaidAmount: 1, amount: 1, orders: 1 } })
    .toArray();
  let paymentAmountTotal = 0;
  let paymentOrderAllocationTotal = 0;
  let paymentsWhereOrderAllocationDoesNotMatchPayment = 0;
  for (const payment of paymentRows) {
    const amount = Number(payment.totalPaidAmount ?? payment.amount ?? 0);
    const allocated = sum((payment.orders ?? []).map((item) => item.paidAmount));
    paymentAmountTotal += amount;
    paymentOrderAllocationTotal += allocated;
    if (amount !== allocated) paymentsWhereOrderAllocationDoesNotMatchPayment += 1;
  }
  const orderMultiplicity = await orders
    .aggregate([
      { $group: { _id: "$student_id", orderCount: { $sum: 1 } } },
      {
        $group: {
          _id: null,
          studentsWithOrders: { $sum: 1 },
          studentsWithMultipleOrders: {
            $sum: { $cond: [{ $gt: ["$orderCount", 1] }, 1, 0] },
          },
          largestOrdersForOneStudent: { $max: "$orderCount" },
        },
      },
    ])
    .toArray();
  const duplicateOrderNumbers = await orders
    .aggregate([
      { $group: { _id: "$order_no", count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $count: "groups" },
    ])
    .toArray();
  const duplicateStudentInstallments = await orders
    .aggregate([
      {
        $group: {
          _id: {
            studentId: "$student_id",
            scheduleId: "$fee_schedule_id",
            installmentNo: "$installment_no",
          },
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $count: "groups" },
    ])
    .toArray();
  const duplicateStudentInstallmentDetails = await orders
    .aggregate([
      {
        $group: {
          _id: {
            studentId: "$student_id",
            scheduleId: "$fee_schedule_id",
            installmentNo: "$installment_no",
          },
          records: {
            $push: {
              orderNo: "$order_no",
              installmentTitle: "$installment_title",
              payableAmount: "$payable_amount",
              paidAmount: "$paid_amount",
              balanceAmount: "$balance_amount",
              status: "$status",
              createdAt: "$createdAt",
            },
          },
        },
      },
      { $match: { $expr: { $gt: [{ $size: "$records" }, 1] } } },
      {
        $project: {
          _id: 0,
          installmentNo: "$_id.installmentNo",
          records: 1,
        },
      },
    ])
    .toArray();
  const paymentTotals = await payments
    .aggregate([
      {
        $group: {
          _id: "$status",
          records: { $sum: 1 },
          totalPaid: { $sum: { $ifNull: ["$totalPaidAmount", "$amount"] } },
          allocatedToOrders: { $sum: { $sum: { $ifNull: ["$orders.amount", []] } } },
        },
      },
      { $sort: { _id: 1 } },
    ])
    .toArray();
  const orderById = new Map(orderRows.map((item) => [String(item._id), item]));
  const paymentAllocationsByOrder = new Map();
  let paymentOrderReferencesMissing = 0;
  let paymentsAllocatedToCancelledOrders = 0;
  const anomalousPaymentAllocations = [];
  for (const payment of paymentRows) {
    const paymentOrderTotal = sum((payment.orders ?? []).map((item) => item.paidAmount));
    const paymentAmount = Number(payment.totalPaidAmount ?? payment.amount ?? 0);
    if (paymentAmount !== paymentOrderTotal) {
      anomalousPaymentAllocations.push({
        receiptNumber: payment.receiptNumber,
        paymentAmount,
        orderAllocationTotal: paymentOrderTotal,
        difference: paymentAmount - paymentOrderTotal,
      });
    }
    for (const allocation of payment.orders ?? []) {
      const order = orderById.get(String(allocation.orderId));
      if (!order) {
        paymentOrderReferencesMissing += 1;
        continue;
      }
      if (order.status === "CANCELLED") paymentsAllocatedToCancelledOrders += 1;
      const key = String(allocation.orderId);
      paymentAllocationsByOrder.set(
        key,
        (paymentAllocationsByOrder.get(key) ?? 0) + Number(allocation.paidAmount ?? 0),
      );
    }
  }
  let orderPaymentAllocationMismatchCount = 0;
  let orderPaymentAllocationNetDifference = 0;
  for (const order of orderRows) {
    if (order.status === "CANCELLED") continue;
    const allocated = paymentAllocationsByOrder.get(String(order._id)) ?? 0;
    const difference = allocated - Number(order.paid_amount ?? 0);
    if (difference !== 0) orderPaymentAllocationMismatchCount += 1;
    orderPaymentAllocationNetDifference += difference;
  }
  const transactionTotals = await db
    .collection("student_transactions")
    .aggregate([
      { $group: { _id: "$status", count: { $sum: 1 }, totalAmount: { $sum: "$amount" } } },
      { $sort: { _id: 1 } },
    ])
    .toArray();
  const appStatuses = await applications
    .aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { _id: 1 } }])
    .toArray();
  const applicationRows = await applications
    .find({}, { projection: { studentName: 1, dateOfBirth: 1, status: 1, campusId: 1 } })
    .toArray();
  const normalizedName = (value) =>
    String(value ?? "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
  let applicationsWithOneNameMatch = 0;
  let applicationsWithOneNameAndDobMatch = 0;
  let applicationsWithAmbiguousNameMatch = 0;
  for (const application of applicationRows) {
    const matches = studentRows.filter(
      (student) =>
        String(student.campusId) === String(application.campusId) &&
        normalizedName(student.fullName ?? student.firstName) ===
          normalizedName(application.studentName),
    );
    if (matches.length === 1) applicationsWithOneNameMatch += 1;
    if (matches.length > 1) applicationsWithAmbiguousNameMatch += 1;
    if (
      application.dateOfBirth &&
      matches.filter(
        (student) =>
          student.dateOfBirth &&
          new Date(student.dateOfBirth).toISOString().slice(0, 10) ===
            new Date(application.dateOfBirth).toISOString().slice(0, 10),
      ).length === 1
    )
      applicationsWithOneNameAndDobMatch += 1;
  }
  const orderFinancialTotals = await orders
    .aggregate([
      {
        $group: {
          _id: null,
          gross: { $sum: "$gross_amount" },
          payable: { $sum: "$payable_amount" },
          paid: { $sum: "$paid_amount" },
          balance: { $sum: "$balance_amount" },
        },
      },
    ])
    .toArray();
  const applicationFieldCoverage = {};
  for (const field of ["studentName", "phone", "guardianName", "guardianPhone", "dateOfBirth"]) {
    applicationFieldCoverage[field] = await applications.countDocuments({
      [field]: { $exists: true, $nin: [null, ""] },
    });
  }

  console.log(
    JSON.stringify(
      {
        sourceCounts: {
          students: studentCount,
          feeOrders: orderRows.length,
          payments: await payments.countDocuments(),
          applications: await applications.countDocuments(),
        },
        studentFieldCoverage: completeness,
        studentEnrollmentQuality: {
          studentsWithoutAnEnrollment: noEnrollment,
          studentsWithAClassButNoEnrollment: classWithoutEnrollment,
          studentsWithoutAClassButWithEnrollment: enrollmentWithoutClass,
          studentsWhoseTopLevelClassDiffersFromAnEnrollment: classEnrollmentMismatch,
          studentsWithMultipleActiveEnrollments: multipleActiveEnrollments,
          studentsWithoutEnrollmentButWithFeeOrderAndClass: noEnrollmentWithFeeOrderAndClass,
          studentsWithoutEnrollmentAndClassButWithFeeOrder: noEnrollmentWithFeeOrderButNoClass,
        },
        classProgramMapping: classByCampus,
        feeOrderQuality: {
          feeHeadEntryKeys: orderRows.find((item) => item._feeHeadKeys.length)?._feeHeadKeys ?? [],
          ordersWithComponentVsGrossMismatch: orderComponentTotalMismatch,
          ordersWithPaidBalanceMismatch: orderBalanceMismatch,
          ordersWhereComponentPaidDoesNotEqualOrderPaid: headPaidTotalMismatch,
          orderMultiplicity: orderMultiplicity[0] ?? null,
          duplicateOrderNumberGroups: duplicateOrderNumbers[0]?.groups ?? 0,
          duplicateStudentScheduleInstallmentGroups: duplicateStudentInstallments[0]?.groups ?? 0,
          duplicateStudentScheduleInstallmentDetails: duplicateStudentInstallmentDetails,
          activeOrderMultiplicity,
          activeOrderTotals,
        },
        paymentOrderEntryKeys: paymentOrderKeys,
        paymentAllocationQuality: {
          paymentsWhereOrderAllocationDoesNotMatchPayment,
          paymentAmountTotal,
          paymentOrderAllocationTotal,
          anomalousPayments: anomalousPaymentAllocations,
          paymentOrderReferencesMissing,
          paymentsAllocatedToCancelledOrders,
          activeOrdersWhereReceiptAllocationsDifferFromRecordedPaid:
            orderPaymentAllocationMismatchCount,
          receiptAllocationMinusOrderPaidTotal: orderPaymentAllocationNetDifference,
        },
        orderFinancialTotals: orderFinancialTotals[0] ?? null,
        applicationFieldCoverage,
        applicationToStudentMatch: {
          uniqueNameAndCampusMatches: applicationsWithOneNameMatch,
          uniqueNameCampusAndDateOfBirthMatches: applicationsWithOneNameAndDobMatch,
          ambiguousNameAndCampusMatches: applicationsWithAmbiguousNameMatch,
        },
        paymentTotals,
        transactionTotals,
        applicationStatuses: appStatuses,
      },
      null,
      2,
    ),
  );
} finally {
  await client.close();
}
