import { createRequire } from "node:module";
import { argv, cwd, env } from "node:process";

const require = createRequire(`${cwd()}/backend/packages/mongodb/package.json`);
const { MongoClient } = require("mongodb");
const uri = env.NEW_PROD_MONGODB_URI?.trim();
const apply = argv.includes("--apply");
const tenantSlug = env.TARGET_TENANT_SLUG?.trim() || "wisdomapp";
if (!uri) throw new Error("Set NEW_PROD_MONGODB_URI in the process environment.");

const client = new MongoClient(uri, {
  serverSelectionTimeoutMS: 20_000,
  appName: "repair-no-class-admissions",
});
const normalized = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
const archiveStudents = [
  {
    id: "student_legacy_6aa0e245c6cdc5f15166a46c",
    admissionNumber: "ADM/26-27/0639",
    name: "Dhayanad H",
    reason: "Returned to application workflow; duplicate no-class student row.",
  },
  {
    id: "student_legacy_6aa0e2c2c6cdc5f15166a4bb",
    admissionNumber: "ADM/26-27/0640",
    name: "Dhayanad H",
    reason: "Returned to application workflow; duplicate no-class student row.",
  },
  {
    id: "student_legacy_6ab1065e258a357a69c30068",
    admissionNumber: "ADM/26-27/0661",
    name: "T Nuthan kumar",
    reason: "Duplicate of existing admitted student ADM/26-27/0177.",
  },
];
const tNuthanApplicationId = "application_legacy_6ab1063aa953cab1fdcade55";

try {
  await client.connect();
  const platform = client.db("platform-service_prod");
  const tenant = await platform.collection("platform_tenants").findOne({ slug: tenantSlug });
  if (!tenant) throw new Error("Destination tenant was not found.");
  const tenantId = String(tenant._id);
  const actor = await client
    .db("identity-service_prod")
    .collection("identity_users")
    .findOne({ tenantId, email: "dhanush@vebgenix.com", status: "ACTIVE" });
  if (!actor) throw new Error("Destination tenant administrator was not found.");
  const actorId = String(actor.id ?? actor._id);
  const academics = client.db("academics-service_prod");
  const finance = client.db("finance-service_prod");
  const admissions = client.db("admissions-service_prod");
  const students = academics.collection("academics_students");
  const enrollments = academics.collection("academics_enrollments");
  const archive = academics.collection("academics_student_migration_archive");
  const applications = admissions.collection("admissions_applications");

  const duplicateIds = archiveStudents.map((item) => item.id);
  const docs = await students.find({ tenantId, _id: { $in: duplicateIds } }).toArray();
  if (docs.length !== archiveStudents.length)
    throw new Error("One or more expected duplicate student rows are missing.");
  for (const expected of archiveStudents) {
    const student = docs.find((item) => item._id === expected.id);
    if (
      !student ||
      student.admissionNumber !== expected.admissionNumber ||
      normalized(student.name) !== normalized(expected.name) ||
      student.placementStatus !== "NEEDS_PLACEMENT"
    )
      throw new Error(
        `Student identity changed for ${expected.admissionNumber}; refusing cleanup.`,
      );
    if (await enrollments.countDocuments({ tenantId, studentId: expected.id }))
      throw new Error(
        `Student ${expected.admissionNumber} has enrollment history; refusing cleanup.`,
      );
  }

  const financeCollections = [
    "finance_fee_orders",
    "finance_payments",
    "finance_student_transactions",
  ];
  for (const collectionName of financeCollections) {
    const rows = await finance.collection(collectionName).find({ tenantId }).toArray();
    const references = rows.filter((row) => {
      const record = row.record ?? row;
      return duplicateIds.includes(String(record.studentId ?? row.studentId ?? ""));
    });
    if (references.length)
      throw new Error(`${collectionName} references a student selected for archive.`);
  }

  const confirmedWithoutClass = await applications
    .find({
      tenantId,
      status: "CONFIRMED",
      $or: [{ academicTargetId: "" }, { academicTargetId: { $exists: false } }],
    })
    .toArray();
  if (confirmedWithoutClass.length !== 28)
    throw new Error(
      `Expected 28 confirmed applications without a class, found ${confirmedWithoutClass.length}.`,
    );
  const applicationsWithoutClass = await applications
    .find({ tenantId, $or: [{ academicTargetId: "" }, { academicTargetId: { $exists: false } }] })
    .toArray();
  const studentsBySourceId = new Map(
    (await students.find({ tenantId }).toArray()).map((student) => [
      String(student.migration?.sourceId ?? ""),
      student,
    ]),
  );
  const relinkedStudents = [];
  const assignedStudentIds = new Set();
  for (const application of applicationsWithoutClass) {
    const sourceStudentId = String(
      application.customFields?.migration?.matchedStudentSourceId ?? "",
    );
    const student = sourceStudentId ? studentsBySourceId.get(sourceStudentId) : undefined;
    if (!student) continue;
    if (assignedStudentIds.has(student.id))
      throw new Error(`More than one application maps to student ${student.admissionNumber}.`);
    assignedStudentIds.add(student.id);
    if (student.admissionApplicationId !== application.id) {
      if (!String(student.admissionApplicationId ?? "").startsWith("legacy_record_"))
        throw new Error(
          `Student ${student.admissionNumber} is linked to an unexpected application.`,
        );
      relinkedStudents.push({ application, student });
    }
  }
  const duplicateApplication = await applications.findOne({ tenantId, _id: tNuthanApplicationId });
  if (
    !duplicateApplication ||
    duplicateApplication.status !== "CONFIRMED" ||
    normalized(duplicateApplication.studentName) !== normalized("T Nuthan kumar") ||
    duplicateApplication.academicTargetId
  )
    throw new Error("T Nuthan duplicate application no longer matches the reviewed record.");
  const existingTnuthan = await students.findOne({
    tenantId,
    admissionNumber: "ADM/26-27/0177",
    name: "T Nuthan kumar",
  });
  if (!existingTnuthan)
    throw new Error(
      "Existing T Nuthan student record was not found; refusing to cancel the duplicate application.",
    );
  const existingTnuthanOrder = await finance
    .collection("finance_fee_orders")
    .findOne({ tenantId, "record.studentId": existingTnuthan.id });
  if (!existingTnuthanOrder)
    throw new Error(
      "Expected existing T Nuthan fee order was not found; refusing duplicate cleanup.",
    );

  const plan = {
    mode: apply ? "APPLY" : "DRY_RUN",
    tenant: tenant.name,
    returnToApplications: confirmedWithoutClass.length - 1,
    stagedStudentsLinkedToApplications: relinkedStudents.map(({ application, student }) => ({
      applicationNumber: application.applicationNumber,
      admissionNumber: student.admissionNumber,
    })),
    cancelDuplicateTnuthanApplication: duplicateApplication.applicationNumber,
    archiveStudentRows: archiveStudents.map(({ admissionNumber, name, reason }) => ({
      admissionNumber,
      name,
      reason,
    })),
    preserveExistingTnuthan: {
      admissionNumber: existingTnuthan.admissionNumber,
      feeOrder: existingTnuthanOrder.record?.orderNumber,
    },
  };
  console.log(JSON.stringify(plan, null, 2));
  if (!apply) {
    console.log(
      "Dry run only. Use --apply to archive the duplicate student rows and return unplaced applications to the Applications queue.",
    );
    process.exitCode = 0;
  } else {
    const timestamp = new Date();
    const session = client.startSession();
    try {
      await session.withTransaction(
        async () => {
          for (const expected of archiveStudents) {
            const student = docs.find((item) => item._id === expected.id);
            await archive.insertOne(
              {
                _id: `migration_archive_${student.id}`,
                tenantId,
                studentId: student.id,
                admissionNumber: student.admissionNumber,
                reason: expected.reason,
                archivedAt: timestamp,
                archivedBy: actorId,
                source: "legacy_erp_cleanup",
                studentSnapshot: student,
              },
              { session },
            );
            const deleted = await students.deleteOne({ tenantId, _id: student.id }, { session });
            if (deleted.deletedCount !== 1)
              throw new Error(`Failed to archive ${expected.admissionNumber}.`);
          }

          for (const application of confirmedWithoutClass) {
            const isTnuthanDuplicate =
              application.id === tNuthanApplicationId || application._id === tNuthanApplicationId;
            const nextStatus = isTnuthanDuplicate ? "CANCELLED" : "APPROVED";
            const remarks = isTnuthanDuplicate
              ? "Cancelled during migration review: duplicate of existing admitted student ADM/26-27/0177."
              : "Returned to Applications: assign a class before confirming admission.";
            const set = {
              status: nextStatus,
              updatedAt: timestamp,
              stageHistory: [
                ...(application.stageHistory ?? []),
                { status: nextStatus, at: timestamp, actorId, remarks },
              ],
              ...(isTnuthanDuplicate
                ? { cancelledAt: timestamp, cancelledBy: actorId, cancellationReason: remarks }
                : {}),
            };
            const unset = isTnuthanDuplicate ? {} : { confirmedAt: "", confirmedBy: "" };
            const updated = await applications.updateOne(
              { tenantId, _id: application._id, status: "CONFIRMED" },
              { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
              { session },
            );
            if (updated.modifiedCount !== 1)
              throw new Error(`Failed to update ${application.applicationNumber}.`);
          }
          for (const { application, student } of relinkedStudents) {
            const [studentUpdate, applicationUpdate] = await Promise.all([
              students.updateOne(
                {
                  tenantId,
                  _id: student._id,
                  admissionApplicationId: student.admissionApplicationId,
                },
                { $set: { admissionApplicationId: application.id, updatedAt: timestamp } },
                { session },
              ),
              applications.updateOne(
                { tenantId, _id: application._id, admissionNumber: { $exists: false } },
                { $set: { admissionNumber: student.admissionNumber, updatedAt: timestamp } },
                { session },
              ),
            ]);
            if (studentUpdate.modifiedCount !== 1 || applicationUpdate.modifiedCount !== 1)
              throw new Error(
                `Failed to link migrated student ${student.admissionNumber} to its application.`,
              );
          }
          const [remainingDuplicates, pending, cancelled] = await Promise.all([
            students.countDocuments({ tenantId, _id: { $in: duplicateIds } }, { session }),
            applications.countDocuments(
              {
                tenantId,
                status: "APPROVED",
                $or: [{ academicTargetId: "" }, { academicTargetId: { $exists: false } }],
              },
              { session },
            ),
            applications.countDocuments(
              { tenantId, _id: tNuthanApplicationId, status: "CANCELLED" },
              { session },
            ),
          ]);
          if (remainingDuplicates !== 0 || pending !== 32 || cancelled !== 1)
            throw new Error(
              `Verification failed: duplicateRows=${remainingDuplicates}; pending=${pending}; cancelled=${cancelled}`,
            );
        },
        { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
      );
    } finally {
      await session.endSession();
    }
    console.log(
      JSON.stringify(
        {
          committed: true,
          archivedRows: archiveStudents.length,
          applicationsReturnedToQueue: confirmedWithoutClass.length - 1,
          duplicateApplicationCancelled: duplicateApplication.applicationNumber,
        },
        null,
        2,
      ),
    );
  }
} finally {
  await client.close();
}
