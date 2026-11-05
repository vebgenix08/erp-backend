import { createRequire } from "node:module";
import { cwd, env } from "node:process";

const require = createRequire(`${cwd()}/backend/packages/mongodb/package.json`);
const { MongoClient } = require("mongodb");
const sourceUri = env.LEGACY_MONGODB_URI?.trim();
const targetUri = env.NEW_PROD_MONGODB_URI?.trim();
const sourceDatabase = env.LEGACY_MONGODB_DATABASE?.trim();
const targetTenantSlug = env.TARGET_TENANT_SLUG?.trim();

if (!sourceUri || !targetUri || !sourceDatabase || !targetTenantSlug) {
  throw new Error(
    "Set LEGACY_MONGODB_URI, LEGACY_MONGODB_DATABASE, NEW_PROD_MONGODB_URI, and TARGET_TENANT_SLUG.",
  );
}
if (new URL(sourceUri).hostname === new URL(targetUri).hostname) {
  throw new Error("Source and production target must be different MongoDB clusters.");
}

const sourceClient = new MongoClient(sourceUri, {
  serverSelectionTimeoutMS: 20_000,
  appName: "legacy-erp-migration-preflight-source",
});
const targetClient = new MongoClient(targetUri, {
  serverSelectionTimeoutMS: 20_000,
  appName: "legacy-erp-migration-preflight-target",
});
const count = (db, collection, filter = {}) => db.collection(collection).countDocuments(filter);

try {
  await Promise.all([sourceClient.connect(), targetClient.connect()]);
  const source = sourceClient.db(sourceDatabase);
  const targetPlatform = targetClient.db("platform-service_prod");
  const sourceTenant = await source
    .collection("tenants")
    .findOne({}, { projection: { tenantId: 1, slug: 1, name: 1 } });
  const targetTenant = await targetPlatform
    .collection("platform_tenants")
    .findOne({ slug: targetTenantSlug }, { projection: { _id: 1, slug: 1, name: 1, status: 1 } });
  if (!sourceTenant || !targetTenant) throw new Error("Source or target tenant was not found.");

  const campusRows = await source.collection("campus").find({}).toArray();
  const campuses = [];
  for (const campus of campusRows) {
    const campusId = campus._id;
    const [programs, classes, sections, students, enrollments, applications, feeOrders, payments] =
      await Promise.all([
        source
          .collection("programs")
          .find({ campusId }, { projection: { name: 1, code: 1 } })
          .toArray(),
        source
          .collection("classes")
          .find({ campusId }, { projection: { name: 1 } })
          .toArray(),
        count(source, "sections", { campusId }),
        count(source, "students", { campusId }),
        count(source, "studentacademicenrollments", { campusId }),
        count(source, "applications", { campusId }),
        count(source, "student_fee_orders", { campus_id: campusId }),
        count(source, "payments", { campusId }),
      ]);
    const classNames = {};
    for (const item of classes) classNames[item.name] = (classNames[item.name] ?? 0) + 1;
    campuses.push({
      name: campus.name,
      code: campus.code,
      programs,
      classCount: classes.length,
      classes: classNames,
      sections,
      students,
      enrollments,
      applications,
      feeOrders,
      payments,
    });
  }

  const sourceCounts = Object.fromEntries(
    await Promise.all(
      [
        "students",
        "studentacademicenrollments",
        "applications",
        "student_fee_orders",
        "payments",
        "student_transactions",
        "fee_heads",
        "fee_schedules",
        "fee_structures",
        "fee_structure_class_mappings",
      ].map(async (name) => [name, await count(source, name)]),
    ),
  );
  const targetTenantId = String(targetTenant._id);
  const targetSettings = targetClient.db("settings-service_prod");
  const targetAcademics = targetClient.db("academics-service_prod");
  const targetAdmissions = targetClient.db("admissions-service_prod");
  const targetFinance = targetClient.db("finance-service_prod");
  const [targetCampusRows, targetProgramRows, targetClassRows, targetSectionRows, targetFeeRows] =
    await Promise.all([
      targetSettings
        .collection("settings_campuses")
        .find({ tenantId: targetTenantId }, { projection: { _id: 1, name: 1 } })
        .toArray(),
      targetAcademics
        .collection("academics_programs")
        .find({ tenantId: targetTenantId }, { projection: { _id: 1, name: 1, campusId: 1 } })
        .toArray(),
      targetAcademics
        .collection("academics_classes")
        .find(
          { tenantId: targetTenantId },
          { projection: { _id: 1, name: 1, campusId: 1, programId: 1 } },
        )
        .toArray(),
      targetAcademics
        .collection("academics_sections")
        .find({ tenantId: targetTenantId }, { projection: { name: 1, campusId: 1, classId: 1 } })
        .toArray(),
      targetFinance
        .collection("finance_configuration")
        .find({ tenantId: targetTenantId }, { projection: { kind: 1 } })
        .toArray(),
    ]);
  const campusNamesById = new Map(targetCampusRows.map((item) => [String(item._id), item.name]));
  const programNamesById = new Map(targetProgramRows.map((item) => [String(item._id), item.name]));
  const targetClassProgramMapping = {};
  for (const item of targetClassRows) {
    const campus = campusNamesById.get(String(item.campusId)) ?? "Unknown campus";
    const program = programNamesById.get(String(item.programId)) ?? "Missing program";
    targetClassProgramMapping[campus] ??= {};
    targetClassProgramMapping[campus][program] ??= { total: 0, classNames: [] };
    targetClassProgramMapping[campus][program].total += 1;
    targetClassProgramMapping[campus][program].classNames.push(item.name);
  }
  const targetFeeConfigurationKinds = {};
  for (const item of targetFeeRows)
    targetFeeConfigurationKinds[item.kind] = (targetFeeConfigurationKinds[item.kind] ?? 0) + 1;
  const targetCounts = {
    campuses: await count(targetSettings, "settings_campuses", { tenantId: targetTenantId }),
    academicYears: await count(targetSettings, "settings_academic_years", {
      tenantId: targetTenantId,
    }),
    academicUnits: await count(targetSettings, "settings_campus_academic_units", {
      tenantId: targetTenantId,
    }),
    programs: await count(targetAcademics, "academics_programs", { tenantId: targetTenantId }),
    classes: await count(targetAcademics, "academics_classes", { tenantId: targetTenantId }),
    sections: await count(targetAcademics, "academics_sections", { tenantId: targetTenantId }),
    feeConfiguration: await count(targetFinance, "finance_configuration", {
      tenantId: targetTenantId,
    }),
    students: await count(targetAcademics, "academics_students", { tenantId: targetTenantId }),
    enrollments: await count(targetAcademics, "academics_student_enrollments", {
      tenantId: targetTenantId,
    }),
    applications: await count(targetAdmissions, "admissions_applications", {
      tenantId: targetTenantId,
    }),
    feeOrders: await count(targetFinance, "finance_fee_orders", { tenantId: targetTenantId }),
    payments: await count(targetFinance, "finance_payments", { tenantId: targetTenantId }),
    transactions: await count(targetFinance, "finance_student_transactions", {
      tenantId: targetTenantId,
    }),
  };

  const duplicateAdmissions = await source
    .collection("students")
    .aggregate([
      { $match: { admissionNo: { $type: "string", $ne: "" } } },
      { $group: { _id: { $toLower: { $trim: { input: "$admissionNo" } } }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $count: "groups" },
    ])
    .toArray();
  const duplicateRegistrations = await source
    .collection("students")
    .aggregate([
      { $match: { registrationNumber: { $type: "string", $ne: "" } } },
      {
        $group: {
          _id: { $toLower: { $trim: { input: "$registrationNumber" } } },
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $count: "groups" },
    ])
    .toArray();

  console.log(
    JSON.stringify(
      {
        sourceTenant: { name: sourceTenant.name, slug: sourceTenant.slug },
        targetTenant: {
          id: targetTenantId,
          name: targetTenant.name,
          slug: targetTenant.slug,
          status: targetTenant.status,
        },
        sourceCounts,
        targetCounts,
        targetClassProgramMapping,
        targetSectionNames: targetSectionRows.map((item) => ({
          campus: campusNamesById.get(String(item.campusId)),
          class: targetClassRows.find((cls) => String(cls._id) === String(item.classId))?.name,
          section: item.name,
        })),
        targetFeeConfigurationKinds,
        campuses,
        duplicateAdmissionGroups: duplicateAdmissions[0]?.groups ?? 0,
        duplicateRegistrationGroups: duplicateRegistrations[0]?.groups ?? 0,
      },
      null,
      2,
    ),
  );
} finally {
  await Promise.allSettled([sourceClient.close(), targetClient.close()]);
}
