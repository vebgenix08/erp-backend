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
  appName: "legacy-admissions-import-source",
});
const targetClient = new MongoClient(targetUri, {
  serverSelectionTimeoutMS: 20_000,
  appName: "legacy-admissions-import-target",
});
const id = (sourceId) => `application_legacy_${String(sourceId)}`;
const norm = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
const date = (value, fallback) => {
  const result = value ? new Date(value) : new Date(fallback);
  if (Number.isNaN(result.getTime())) throw new Error(`Invalid source date ${value}`);
  return result;
};
const statusMap = {
  DRAFT: "DRAFT",
  SUBMITTED: "SUBMITTED",
  APPROVED: "APPROVED",
  REJECTED: "REJECTED",
  CONFIRMED: "CONFIRMED",
  CANCELLED: "CANCELLED",
  ENROLLED: "CONFIRMED",
};

try {
  await Promise.all([sourceClient.connect(), targetClient.connect()]);
  const source = sourceClient.db(sourceDatabase);
  const tenant = await targetClient
    .db("platform-service_prod")
    .collection("platform_tenants")
    .findOne({ slug: tenantSlug });
  if (!tenant) throw new Error("Destination tenant was not found.");
  const tenantId = String(tenant._id);
  const actor = await targetClient
    .db("identity-service_prod")
    .collection("identity_users")
    .findOne({ tenantId, email: "dhanush@vebgenix.com", status: "ACTIVE" });
  if (!actor) throw new Error("Destination tenant admin actor was not found.");
  const actorId = actor.id ?? actor._id;
  const admissions = targetClient
    .db("admissions-service_prod")
    .collection("admissions_applications");
  const academics = targetClient.db("academics-service_prod");
  const settings = targetClient.db("settings-service_prod");
  const [
    sourceApps,
    sourceStudents,
    sourceCampuses,
    targetCampuses,
    targetYear,
    targetStudents,
    targetEnrollments,
  ] = await Promise.all([
    source.collection("applications").find({}).toArray(),
    source.collection("students").find({}).toArray(),
    source.collection("campus").find({}).toArray(),
    settings.collection("settings_campuses").find({ tenantId }).toArray(),
    settings.collection("settings_academic_years").findOne({ tenantId }),
    academics.collection("academics_students").find({ tenantId }).toArray(),
    academics.collection("academics_enrollments").find({ tenantId, status: "ACTIVE" }).toArray(),
  ]);
  if (sourceApps.length !== 73)
    throw new Error(`Expected 73 source applications, found ${sourceApps.length}.`);
  if (!targetYear || targetStudents.length !== 655 || targetEnrollments.length !== 627)
    throw new Error("Student migration preconditions are not met.");
  const existingApps = await admissions.countDocuments({ tenantId });
  if (existingApps)
    throw new Error(
      `Destination already has ${existingApps} applications; refusing duplicate import.`,
    );
  const campusMap = new Map();
  for (const sourceCampus of sourceCampuses) {
    const targetCampus = targetCampuses.find((item) => norm(item.name) === norm(sourceCampus.name));
    if (!targetCampus) throw new Error(`Unmapped source campus ${sourceCampus.name}`);
    campusMap.set(String(sourceCampus._id), String(targetCampus._id));
  }
  const sourceStudentsByCampusName = new Map();
  for (const student of sourceStudents) {
    const k = `${String(student.campusId)}|${norm(student.fullName || student.firstName)}`;
    const list = sourceStudentsByCampusName.get(k) ?? [];
    list.push(student);
    sourceStudentsByCampusName.set(k, list);
  }
  const targetStudentBySourceId = new Map(
    targetStudents.map((student) => [String(student.migration?.sourceId ?? ""), student]),
  );
  const enrollmentByStudent = new Map(
    targetEnrollments.map((enrollment) => [enrollment.studentId, enrollment]),
  );
  const statusCounts = {};
  const applicationDocs = [];
  const studentLinkUpdates = [];
  const reviewNeeded = [];
  const unmatched = [];
  for (const sourceApp of sourceApps) {
    const mappedStatus = statusMap[String(sourceApp.status).toUpperCase()];
    if (!mappedStatus)
      throw new Error(
        `Unsupported legacy status ${sourceApp.status} for ${sourceApp.applicationNumber}`,
      );
    statusCounts[mappedStatus] = (statusCounts[mappedStatus] ?? 0) + 1;
    const campusId = campusMap.get(String(sourceApp.campusId));
    if (!campusId)
      throw new Error(`Application ${sourceApp.applicationNumber} has an unmapped campus.`);
    const nameKey = `${String(sourceApp.campusId)}|${norm(sourceApp.studentName)}`;
    const matches = sourceStudentsByCampusName.get(nameKey) ?? [];
    let match = matches.length === 1 ? matches[0] : undefined;
    let matchMethod = match ? "UNIQUE_NAME_AND_CAMPUS" : undefined;
    if (sourceApp.dateOfBirth && matches.length > 1) {
      const sameDob = matches.filter(
        (student) =>
          student.dateOfBirth &&
          new Date(student.dateOfBirth).toISOString().slice(0, 10) ===
            new Date(sourceApp.dateOfBirth).toISOString().slice(0, 10),
      );
      if (sameDob.length === 1) {
        match = sameDob[0];
        matchMethod = "NAME_CAMPUS_AND_DATE_OF_BIRTH";
      }
    }
    if (
      match &&
      sourceApp.dateOfBirth &&
      match.dateOfBirth &&
      new Date(sourceApp.dateOfBirth).toISOString().slice(0, 10) !==
        new Date(match.dateOfBirth).toISOString().slice(0, 10)
    ) {
      match = undefined;
      matchMethod = undefined;
    }
    const targetStudent = match ? targetStudentBySourceId.get(String(match._id)) : undefined;
    const enrollment = targetStudent ? enrollmentByStudent.get(targetStudent.id) : undefined;
    const applicationId = id(sourceApp._id);
    const academicTargetId = enrollment?.classId ?? "";
    const entry = {
      id: applicationId,
      tenantId,
      applicationNumber: String(sourceApp.applicationNumber),
      ...(mappedStatus === "CONFIRMED" && targetStudent
        ? { admissionNumber: targetStudent.admissionNumber }
        : {}),
      campusId,
      academicYearId: String(targetYear._id),
      academicYearCode: String(targetYear.code ?? targetYear.name ?? "2026-2027"),
      academicTargetId,
      ...(enrollment?.sectionId ? { sectionId: enrollment.sectionId } : {}),
      status: mappedStatus,
      studentName: String(sourceApp.studentName || "").trim(),
      ...(sourceApp.dateOfBirth ? { dateOfBirth: date(sourceApp.dateOfBirth) } : {}),
      ...(sourceApp.gender ? { gender: String(sourceApp.gender).toUpperCase() } : {}),
      phone: String(sourceApp.phone ?? "").trim(),
      ...(sourceApp.email ? { email: String(sourceApp.email).trim() } : {}),
      ...(sourceApp.address ? { address: String(sourceApp.address).trim() } : {}),
      parentName: String(sourceApp.guardianName ?? "").trim(),
      ...(sourceApp.guardianPhone ? { parentPhone: String(sourceApp.guardianPhone).trim() } : {}),
      ...(sourceApp.guardianRelation
        ? { parentRelation: String(sourceApp.guardianRelation).trim() }
        : {}),
      templateId: "legacy_migration_no_template",
      templateVersion: 1,
      customFields: {
        legacyProgramId: sourceApp.programId ? String(sourceApp.programId) : null,
        legacyCreatedBy: sourceApp.createdBy ? String(sourceApp.createdBy) : null,
        legacyApprovedBy: sourceApp.approvedBy ? String(sourceApp.approvedBy) : null,
        migration: {
          source: "legacy_erp",
          sourceId: String(sourceApp._id),
          placementStatus: academicTargetId ? "PLACED" : "NEEDS_PLACEMENT",
          matchedStudentSourceId: match ? String(match._id) : null,
          matchMethod: matchMethod ?? null,
          originalStatus: String(sourceApp.status),
        },
      },
      documents: [],
      reviews: (Array.isArray(sourceApp.reviews) ? sourceApp.reviews : []).map((review) => {
        const decision = String(review.decision ?? review.status ?? "").toUpperCase();
        if (decision !== "APPROVED" && decision !== "REJECTED")
          throw new Error(
            `Unsupported review decision on ${sourceApp.applicationNumber}: ${decision}`,
          );
        return {
          decision,
          reviewedBy: actorId,
          reviewedAt: date(review.reviewedAt ?? review.at, sourceApp.updatedAt),
          ...(review.remarks ? { remarks: String(review.remarks) } : {}),
        };
      }),
      stageHistory: [],
      pendingEvents: [],
      createdBy: actorId,
      createdAt: date(sourceApp.createdAt, new Date()),
      updatedAt: date(sourceApp.updatedAt, sourceApp.createdAt),
      ...(sourceApp.approvedAt
        ? { approvedAt: date(sourceApp.approvedAt, sourceApp.updatedAt) }
        : {}),
      ...(sourceApp.approvedAt ? { approvedBy: actorId } : {}),
    };
    for (const history of Array.isArray(sourceApp.stageHistory) ? sourceApp.stageHistory : []) {
      const mapped = statusMap[String(history.stage ?? history.status ?? "").toUpperCase()];
      if (mapped)
        entry.stageHistory.push({
          status: mapped,
          at: date(history.at, sourceApp.createdAt),
          actorId,
          ...(history.remarks ? { remarks: String(history.remarks) } : {}),
        });
    }
    if (!entry.stageHistory.some((item) => item.status === mappedStatus))
      entry.stageHistory.push({
        status: mappedStatus,
        at: date(sourceApp.approvedAt ?? sourceApp.updatedAt, sourceApp.createdAt),
        actorId,
      });
    applicationDocs.push({
      ...entry,
      _id: applicationId,
      ...(sourceApp.approvedAt && mappedStatus === "CONFIRMED" ? { confirmedBy: actorId } : {}),
    });
    if (!academicTargetId)
      unmatched.push({
        applicationNumber: sourceApp.applicationNumber,
        name: sourceApp.studentName,
        status: mappedStatus,
        campusId,
        matchCount: matches.length,
      });
    if (
      mappedStatus === "CONFIRMED" &&
      targetStudent &&
      targetStudent.admissionApplicationId !== applicationId
    ) {
      studentLinkUpdates.push({
        studentId: targetStudent.id,
        applicationId,
        currentApplicationId: targetStudent.admissionApplicationId,
        admissionNumber: targetStudent.admissionNumber,
      });
    }
    if (!match && matches.length !== 1)
      reviewNeeded.push({
        applicationNumber: sourceApp.applicationNumber,
        name: sourceApp.studentName,
        status: mappedStatus,
        candidates: matches.length,
      });
  }
  const linksByStudent = new Map();
  for (const link of studentLinkUpdates) {
    const list = linksByStudent.get(link.studentId) ?? [];
    list.push(link);
    linksByStudent.set(link.studentId, list);
  }
  for (const [studentId, links] of linksByStudent) {
    if (links.length > 1) {
      for (const link of links)
        reviewNeeded.push({
          applicationNumber: link.applicationId,
          name: link.admissionNumber,
          status: "CONFIRMED",
          candidates: links.length,
          reason: "MULTIPLE_CONFIRMED_APPLICATIONS_FOR_STUDENT",
        });
      linksByStudent.delete(studentId);
    }
  }
  const safeStudentLinkUpdates = [...linksByStudent.values()].flat();
  const duplicateAppNumbers = new Set();
  for (const app of applicationDocs) {
    if (duplicateAppNumbers.has(app.applicationNumber))
      throw new Error(`Duplicate legacy application number ${app.applicationNumber}`);
    duplicateAppNumbers.add(app.applicationNumber);
  }
  const summary = {
    mode: apply ? "APPLY" : "DRY_RUN",
    tenant: tenant.name,
    sourceApplications: sourceApps.length,
    statusCounts,
    applicationsWithClass: applicationDocs.filter((app) => app.academicTargetId).length,
    applicationsNeedingPlacement: unmatched.length,
    studentApplicationLinksUpdated: safeStudentLinkUpdates.length,
    unmatched,
    ambiguousOrMissingIdentity: reviewNeeded,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (!apply) {
    console.log("Dry run only. Use --apply after reviewing unresolved applications.");
    process.exitCode = 0;
  } else {
    await admissions.createIndex(
      { tenantId: 1, applicationNumber: 1 },
      {
        name: "uq_tenant_application_number",
        unique: true,
        partialFilterExpression: { applicationNumber: { $type: "string" } },
      },
    );
    await admissions.createIndex({ tenantId: 1, campusId: 1, academicYearId: 1, createdAt: -1 });
    const session = targetClient.startSession();
    try {
      await session.withTransaction(
        async () => {
          if (await admissions.countDocuments({ tenantId }, { session }))
            throw new Error("Application records appeared in destination during import.");
          await admissions.insertMany(applicationDocs, { ordered: true, session });
          for (const link of safeStudentLinkUpdates) {
            const result = await academics.collection("academics_students").updateOne(
              {
                tenantId,
                _id: link.studentId,
                admissionApplicationId: link.currentApplicationId,
              },
              { $set: { admissionApplicationId: link.applicationId, updatedAt: new Date() } },
              { session },
            );
            if (result.matchedCount !== 1)
              throw new Error(`Student/application link conflict for ${link.admissionNumber}`);
          }
          const [apps, links] = await Promise.all([
            admissions.countDocuments({ tenantId }, { session }),
            academics.collection("academics_students").countDocuments(
              {
                tenantId,
                admissionApplicationId: {
                  $in: safeStudentLinkUpdates.map((x) => x.applicationId),
                },
              },
              { session },
            ),
          ]);
          if (apps !== 73 || links !== safeStudentLinkUpdates.length)
            throw new Error(
              `Post-migration verification failed: applications=${apps}; linkedStudents=${links}`,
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
          applications: await admissions.countDocuments({ tenantId }),
          linkedStudents: safeStudentLinkUpdates.length,
        },
        null,
        2,
      ),
    );
  }
} finally {
  await Promise.allSettled([sourceClient.close(), targetClient.close()]);
}
