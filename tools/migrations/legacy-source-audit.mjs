import { createRequire } from "node:module";

const require = createRequire(`${process.cwd()}/backend/packages/mongodb/package.json`);
const { MongoClient } = require("mongodb");

const sourceUri = process.env.LEGACY_MONGODB_URI;
const sourceDatabase = process.env.LEGACY_MONGODB_DATABASE;
const requestedTenantAdmin = "dhanushags08@gmail.com";

if (!sourceUri || !sourceDatabase) {
  throw new Error("LEGACY_MONGODB_URI and LEGACY_MONGODB_DATABASE are required.");
}

const distributions = [
  ["campus", "type"],
  ["programs", "type"],
  ["students", "status"],
  ["students", "admissionStatus"],
  ["students", "gender"],
  ["studentacademicenrollments", "status"],
  ["applications", "status"],
  ["fee_heads", "category"],
  ["fee_heads", "type"],
  ["fee_schedules", "collectionType"],
  ["fee_structures", "allocationMethod"],
  ["student_fee_orders", "payment_status"],
  ["student_fee_orders", "status"],
  ["payments", "method"],
  ["payments", "status"],
  ["student_transactions", "transactionType"],
  ["student_transactions", "status"],
  ["profiles", "personaRole"],
];

async function distribution(db, collection, field) {
  return db
    .collection(collection)
    .aggregate([{ $group: { _id: `$${field}`, count: { $sum: 1 } } }, { $sort: { count: -1 } }])
    .toArray();
}

const client = new MongoClient(sourceUri, { serverSelectionTimeoutMS: 15_000 });
try {
  await client.connect();
  const db = client.db(sourceDatabase);
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map(
    (item) => item.name,
  );
  const collections = [];
  for (const name of names) {
    const collection = db.collection(name);
    collections.push({ name, count: await collection.estimatedDocumentCount() });
  }

  const report = { database: sourceDatabase, collections };
  report.documentFieldShapes = {};
  for (const name of names) {
    const sample = await db.collection(name).findOne({});
    if (sample) {
      report.documentFieldShapes[name] = Object.fromEntries(
        Object.entries(sample).map(([key, value]) => [
          key,
          value === null
            ? "null"
            : Array.isArray(value)
              ? "array"
              : value instanceof Date
                ? "date"
                : typeof value,
        ]),
      );
    }
  }
  for (const [collection, field] of distributions) {
    if (names.includes(collection)) {
      report[`${collection}.${field}`] = await distribution(db, collection, field);
    }
  }

  const tenant = await db
    .collection("tenants")
    .findOne(
      {},
      { projection: { _id: 0, tenantId: 1, slug: 1, name: 1, isActive: 1, onboardingComplete: 1 } },
    );
  report.tenant = tenant;
  const profiles = await db
    .collection("profiles")
    .find({}, { projection: { _id: 0, personaRole: 1, isPrimaryOwner: 1, isActive: 1, email: 1 } })
    .toArray();
  report.profiles = profiles.map(({ email, ...profile }) => ({
    ...profile,
    requestedAdminEmailMatch: email?.toLowerCase() === requestedTenantAdmin,
  }));

  const students = await db
    .collection("students")
    .find({}, { projection: { _id: 1 } })
    .toArray();
  const studentIds = new Set(students.map((student) => String(student._id)));
  const enrollments = await db
    .collection("studentacademicenrollments")
    .find({}, { projection: { studentId: 1 } })
    .toArray();
  report.studentDataShape = {
    studentCount: students.length,
    enrollmentCount: enrollments.length,
    orphanEnrollmentCount: enrollments.filter((item) => !studentIds.has(String(item.studentId)))
      .length,
    studentsWithGuardianData: await db.collection("students").countDocuments({
      guardians: { $exists: true, $ne: [] },
    }),
    studentsWithMultipleGuardians: await db.collection("students").countDocuments({
      $expr: { $gt: [{ $size: { $ifNull: ["$guardians", []] } }, 1] },
    }),
    missingRegistrationNumber: await db.collection("students").countDocuments({
      $or: [{ registrationNumber: { $exists: false } }, { registrationNumber: "" }],
    }),
    missingAdmissionNumber: await db.collection("students").countDocuments({
      $or: [{ admissionNo: { $exists: false } }, { admissionNo: "" }],
    }),
    missingName: await db.collection("students").countDocuments({
      $and: [{ fullName: { $exists: false } }, { firstName: { $exists: false } }],
    }),
    missingPhone: await db.collection("students").countDocuments({
      $or: [{ phone: { $exists: false } }, { phone: "" }],
    }),
  };

  const sourceApplicationKeys = new Set();
  for await (const application of db
    .collection("applications")
    .find({}, { projection: { _id: 0 } })) {
    Object.keys(application).forEach((key) => sourceApplicationKeys.add(key));
  }
  report.applicationFieldNames = [...sourceApplicationKeys].sort();

  const relationChecks = [
    ["classes", "campusId", "campus"],
    ["classes", "programId", "programs"],
    ["classes", "academicYearId", "academicyears"],
    ["sections", "campusId", "campus"],
    ["sections", "classId", "classes"],
    ["sections", "academicYearId", "academicyears"],
    ["studentacademicenrollments", "campusId", "campus"],
    ["studentacademicenrollments", "academicYearId", "academicyears"],
    ["studentacademicenrollments", "gradeId", "classes"],
    ["fee_structure_class_mappings", "classId", "classes"],
    ["fee_structure_class_mappings", "feeStructureId", "fee_structures"],
    ["fee_structure_class_mappings", "feeScheduleId", "fee_schedules"],
    ["student_fee_orders", "student_id", "students"],
    ["student_fee_orders", "class_id", "classes"],
    ["student_fee_orders", "fee_structure_id", "fee_structures"],
    ["student_fee_orders", "fee_schedule_id", "fee_schedules"],
    ["payments", "studentId", "students"],
  ];
  report.relations = [];
  for (const [fromCollection, field, toCollection] of relationChecks) {
    const targetIds = new Set(
      (
        await db
          .collection(toCollection)
          .find({}, { projection: { _id: 1 } })
          .toArray()
      ).map((item) => String(item._id)),
    );
    let total = 0;
    let missing = 0;
    for await (const item of db
      .collection(fromCollection)
      .find({}, { projection: { [field]: 1 } })) {
      if (item[field] === undefined || item[field] === null || item[field] === "") continue;
      total += 1;
      if (!targetIds.has(String(item[field]))) missing += 1;
    }
    report.relations.push({ fromCollection, field, toCollection, total, missing });
  }
  console.log(JSON.stringify(report, null, 2));
} finally {
  await client.close();
}
