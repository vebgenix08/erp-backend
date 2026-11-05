import { createRequire } from "node:module";
import { argv, cwd, env, stdout } from "node:process";
import { URL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const require = createRequire(`${cwd()}/backend/packages/mongodb/package.json`);
const { MongoClient } = require("mongodb");

const sourceUri = env.LEGACY_MONGODB_URI?.trim();
const targetUri = env.NEW_PROD_MONGODB_URI?.trim();
const tenantId = env.TARGET_TENANT_ID?.trim();
const apply = argv.includes("--apply-config");
const applyClassConfig = argv.includes("--apply-class-config");
const sourceDatabase = env.LEGACY_MONGODB_DATABASE?.trim() || "vebgenix_prod";
const actorEmail = "dhanush@vebgenix.com";

if (!sourceUri || !targetUri || !tenantId) {
  throw new Error(
    "Set LEGACY_MONGODB_URI, NEW_PROD_MONGODB_URI, and TARGET_TENANT_ID. No URI values are logged.",
  );
}
if (new URL(sourceUri).hostname === new URL(targetUri).hostname) {
  throw new Error("Source and production target must be different MongoDB clusters.");
}

const sourceClient = new MongoClient(sourceUri, {
  appName: "legacy-erp-configuration-migration-source",
  serverSelectionTimeoutMS: 20_000,
});
const targetClient = new MongoClient(targetUri, {
  appName: "legacy-erp-configuration-migration-target",
  serverSelectionTimeoutMS: 20_000,
});
const targetDb = (name) => targetClient.db(name);
const asId = (value) => String(value);
const cleanCode = (value) => String(value).trim().toUpperCase();
const isoDate = (value) => {
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime()))
    throw new Error(`Invalid date in source configuration: ${value}`);
  return parsed.toISOString().slice(0, 10);
};
const dateOr = (value, fallback) => {
  const parsed = value ? new Date(value) : fallback;
  if (Number.isNaN(parsed.getTime())) throw new Error("Invalid source timestamp in configuration.");
  return parsed;
};
const legacyId = (prefix, sourceId) => `${prefix}_legacy_${asId(sourceId)}`;
const sum = (values) => values.reduce((total, value) => total + value, 0);

async function putOnce(collection, document, session) {
  const existing = await collection.findOne({ _id: document._id, tenantId }, { session });
  if (existing) {
    const comparable = (record) => {
      const value = { ...record };
      for (const field of [
        "_id",
        "normalizedCode",
        "normalizedName",
        "unitKey",
        "createdAt",
        "updatedAt",
        "activatedAt",
      ])
        delete value[field];
      return value;
    };
    if (!isDeepStrictEqual(comparable(existing), comparable(document))) {
      throw new Error(`Refusing to overwrite a conflicting existing record: ${document._id}`);
    }
    return "existing";
  }
  await collection.insertOne(document, { session });
  return "inserted";
}

async function raiseSequence(db, key, value, session) {
  const id = `${tenantId}:${key}`;
  await db
    .collection("finance_sequences")
    .updateOne(
      { _id: id, tenantId },
      { $max: { value }, $setOnInsert: { tenantId } },
      { upsert: true, session },
    );
}

try {
  await Promise.all([sourceClient.connect(), targetClient.connect()]);
  const source = sourceClient.db(sourceDatabase);
  const [
    tenant,
    actor,
    campuses,
    years,
    sourceUnits,
    sourcePrograms,
    heads,
    schedules,
    structures,
    sourceClasses,
    sourceSections,
    sourceMappings,
  ] = await Promise.all([
    targetDb("platform-service_prod").collection("platform_tenants").findOne({ _id: tenantId }),
    targetDb("identity-service_prod")
      .collection("identity_users")
      .findOne(
        { tenantId, email: actorEmail, status: "ACTIVE" },
        { projection: { _id: 1, id: 1 } },
      ),
    source.collection("campus").find({}).toArray(),
    source.collection("academicyears").find({}).toArray(),
    source.collection("campus_academic_units").find({}).toArray(),
    source.collection("programs").find({}).toArray(),
    source.collection("fee_heads").find({}).toArray(),
    source.collection("fee_schedules").find({}).toArray(),
    source.collection("fee_structures").find({}).toArray(),
    source.collection("classes").find({}).toArray(),
    source.collection("sections").find({}).toArray(),
    source.collection("fee_structure_class_mappings").find({}).toArray(),
  ]);
  if (!tenant || tenant.status === "DELETED" || tenant.status === "DEACTIVATED")
    throw new Error("The requested production tenant is missing or inactive.");
  if (!actor)
    throw new Error("The active tenant administrator was not found in production identity data.");
  if (
    campuses.length !== 3 ||
    years.length !== 1 ||
    heads.length !== 10 ||
    schedules.length !== 3 ||
    structures.length !== 10
  )
    throw new Error(
      "Legacy configuration counts changed from the audited migration plan; stop and re-audit.",
    );
  if (sourceUnits.length !== 0)
    throw new Error("Legacy academic units now exist; update the mapping plan before applying.");
  if (sourcePrograms.length !== 1 || sourcePrograms[0].name !== "Pre-Primary")
    throw new Error("Legacy programs changed from the audited migration plan; stop and re-audit.");

  const campusIdMap = new Map(
    campuses.map((item) => [asId(item._id), legacyId("campus", item._id)]),
  );
  const year = years[0];
  const yearId = legacyId("academic_year", year._id);
  const headIdMap = new Map(heads.map((item) => [asId(item._id), legacyId("fee_head", item._id)]));
  const scheduleIdMap = new Map(
    schedules.map((item) => [asId(item._id), legacyId("fee_schedule", item._id)]),
  );
  const structureIdMap = new Map(
    structures.map((item) => [asId(item._id), legacyId("fee_structure", item._id)]),
  );
  const now = new Date();
  const actorId = actor.id ?? actor._id;

  const campusRecords = campuses.map((sourceCampus) => {
    const id = campusIdMap.get(asId(sourceCampus._id));
    return {
      _id: id,
      id,
      tenantId,
      code: cleanCode(sourceCampus.code),
      name: sourceCampus.name.trim(),
      status: sourceCampus.isActive === false ? "INACTIVE" : "ACTIVE",
      createdAt: dateOr(sourceCampus.createdAt, now),
      updatedAt: dateOr(sourceCampus.updatedAt, now),
      normalizedCode: cleanCode(sourceCampus.code).toLowerCase(),
      normalizedName: sourceCampus.name.trim().toLowerCase().replace(/\s+/g, " "),
    };
  });

  const academicYear = {
    _id: yearId,
    id: yearId,
    tenantId,
    code: "2026-2027",
    name: "2026-2027",
    startDate: isoDate(year.startDate),
    endDate: isoDate(year.endDate),
    status: "ACTIVE",
    createdAt: dateOr(year.createdAt, now),
    updatedAt: now,
    activatedAt: now,
    normalizedCode: "2026-2027",
  };

  const academicUnits = campuses.map((sourceCampus) => {
    const id = `unit_legacy_${asId(sourceCampus._id)}`;
    const campusId = campusIdMap.get(asId(sourceCampus._id));
    return {
      _id: id,
      id,
      tenantId,
      campusId,
      code: `UNIT-${asId(sourceCampus._id).slice(-6).toUpperCase()}`,
      name: "School Education",
      type: "SCHOOL",
      curriculumOrAffiliationId: "UNSPECIFIED",
      status: "ACTIVE",
      createdAt: dateOr(sourceCampus.createdAt, now),
      updatedAt: now,
      unitKey: `${campusId}:school:unspecified`,
    };
  });
  const feeHeadRecords = heads.map((head, index) => {
    const sourceCode = cleanCode(head.code || head.prefix || head.name);
    const name = sourceCode === "ADMISSION" ? "Admission Fee" : head.name.trim();
    const category =
      sourceCode === "ADMISSION"
        ? "ADMISSION"
        : sourceCode === "TUITION"
          ? "TUITION"
          : sourceCode === "EXAM"
            ? "EXAM"
            : sourceCode === "LIBRARY"
              ? "LIBRARY"
              : sourceCode === "COMPUTER"
                ? "LAB"
                : sourceCode === "TRANSPORT"
                  ? "TRANSPORT"
                  : "OTHER";
    const id = headIdMap.get(asId(head._id));
    return {
      document: {
        _id: id,
        tenantId,
        kind: "FEE_HEAD",
        record: {
          id,
          tenantId,
          code: `FH-${String(index + 1).padStart(4, "0")}`,
          name,
          category,
          ...(head.description ? { description: head.description.trim() } : {}),
          refundable: head.isRefundable === true,
          status: head.isActive === false ? "INACTIVE" : "ACTIVE",
          createdBy: actorId,
          updatedBy: actorId,
          createdAt: dateOr(head.createdAt, now),
          updatedAt: dateOr(head.updatedAt, now),
        },
      },
    };
  });

  const scheduleRecords = schedules.map((schedule, index) => {
    const id = scheduleIdMap.get(asId(schedule._id));
    const campusId = campusIdMap.get(asId(schedule.campusId));
    if (!campusId) throw new Error(`Schedule references an unknown source campus: ${schedule._id}`);
    return {
      document: {
        _id: id,
        tenantId,
        kind: "SCHEDULE",
        record: {
          id,
          tenantId,
          campusId,
          academicYearId: yearId,
          code: `FS-${String(index + 1).padStart(4, "0")}`,
          name: schedule.name.trim(),
          pattern: "ANNUAL",
          collectionPolicy:
            schedule.allowPartialPayment === false ? "FULL_ONLY" : "PARTIAL_ALLOWED",
          status: schedule.isActive === false ? "INACTIVE" : "ACTIVE",
          createdBy: actorId,
          updatedBy: actorId,
          createdAt: dateOr(schedule.createdAt, now),
          updatedAt: dateOr(schedule.updatedAt, now),
        },
      },
    };
  });

  const structureRecords = structures.map((structure, index) => {
    const id = structureIdMap.get(asId(structure._id));
    const campusId = campusIdMap.get(asId(structure.campusId));
    const components = (structure.components ?? []).map((component) => {
      const feeHeadId = headIdMap.get(asId(component.feeHeadId));
      if (!feeHeadId)
        throw new Error(`Structure references an unknown legacy fee head: ${structure._id}`);
      const amountMinor = Math.round(Number(component.amount) * 100);
      if (!Number.isSafeInteger(amountMinor) || amountMinor < 0)
        throw new Error(`Invalid fee component amount in legacy structure: ${structure._id}`);
      return { feeHeadId, amountMinor, allocationPriority: Number(component.priorityOrder ?? 0) };
    });
    const totalAmountMinor = sum(components.map((component) => component.amountMinor));
    if (totalAmountMinor !== Math.round(Number(structure.totalAmount) * 100))
      throw new Error(`Legacy fee structure total does not equal its components: ${structure._id}`);
    return {
      document: {
        _id: id,
        tenantId,
        kind: "STRUCTURE",
        record: {
          id,
          tenantId,
          campusId,
          academicYearId: yearId,
          code: `FST-${String(index + 1).padStart(4, "0")}`,
          name: structure.name.trim(),
          currency: "INR",
          components,
          totalAmountMinor,
          status: structure.isActive === false ? "INACTIVE" : "ACTIVE",
          createdBy: actorId,
          updatedBy: actorId,
          createdAt: dateOr(structure.createdAt, now),
          updatedAt: dateOr(structure.updatedAt, now),
        },
      },
    };
  });

  const programIdMap = new Map(
    sourcePrograms.map((program) => [asId(program._id), legacyId("program", program._id)]),
  );
  const programRecords = sourcePrograms.map((program) => {
    const campusId = campusIdMap.get(asId(program.campusId));
    const academicUnitId = academicUnits.find((unit) => unit.campusId === campusId)?.id;
    if (!campusId || !academicUnitId)
      throw new Error(`Program references an unknown legacy campus: ${program._id}`);
    const id = programIdMap.get(asId(program._id));
    return {
      _id: id,
      id,
      tenantId,
      campusId,
      academicUnitId,
      code: cleanCode(program.code),
      name: program.name.trim(),
      status: program.isActive === false ? "INACTIVE" : "ACTIVE",
      createdAt: dateOr(program.createdAt, now),
      updatedAt: dateOr(program.updatedAt, now),
    };
  });
  const classIdMap = new Map(
    sourceClasses.map((item) => [asId(item._id), legacyId("class", item._id)]),
  );
  const importableClasses = sourceClasses.filter((item) => programIdMap.has(asId(item.programId)));
  const classRecords = importableClasses.map((item) => {
    const id = classIdMap.get(asId(item._id));
    const campusId = campusIdMap.get(asId(item.campusId));
    const programId = programIdMap.get(asId(item.programId));
    if (!campusId || !programId)
      throw new Error(`Class references an unknown legacy campus/program: ${item._id}`);
    return {
      _id: id,
      id,
      tenantId,
      campusId,
      programId,
      code: cleanCode(item.code),
      name: item.name.trim(),
      status: item.isActive === false ? "INACTIVE" : "ACTIVE",
      createdAt: dateOr(item.createdAt, now),
      updatedAt: dateOr(item.updatedAt, now),
    };
  });
  const importedClassIds = new Set(importableClasses.map((item) => asId(item._id)));
  const sectionRecords = sourceSections
    .filter((item) => importedClassIds.has(asId(item.classId)))
    .map((item) => {
      const id = legacyId("section", item._id);
      const campusId = campusIdMap.get(asId(item.campusId));
      const classId = classIdMap.get(asId(item.classId));
      const programId = programIdMap.get(
        asId(sourceClasses.find((cls) => asId(cls._id) === asId(item.classId))?.programId),
      );
      if (!campusId || !classId || !programId)
        throw new Error(`Section references an unknown legacy class/program: ${item._id}`);
      return {
        _id: id,
        id,
        tenantId,
        campusId,
        programId,
        classId,
        code: cleanCode(item.name),
        name: item.name.trim(),
        status: item.isActive === false ? "INACTIVE" : "ACTIVE",
        createdAt: dateOr(item.createdAt, now),
        updatedAt: dateOr(item.updatedAt, now),
      };
    });
  const mappingRecords = sourceMappings
    .filter((item) => importedClassIds.has(asId(item.classId)))
    .map((item) => {
      const id = legacyId("fee_mapping", item._id);
      const campusId = campusIdMap.get(asId(item.campusId));
      const classId = classIdMap.get(asId(item.classId));
      const cls = sourceClasses.find((entry) => asId(entry._id) === asId(item.classId));
      const programId = programIdMap.get(asId(cls?.programId));
      const structureId = structureIdMap.get(asId(item.feeStructureId));
      const scheduleId = scheduleIdMap.get(asId(item.feeScheduleId));
      if (!campusId || !classId || !programId || !structureId || !scheduleId)
        throw new Error(`Fee mapping has an unresolved class or configuration: ${item._id}`);
      return {
        _id: id,
        tenantId,
        kind: "MAPPING",
        record: {
          id,
          tenantId,
          campusId,
          academicYearId: yearId,
          structureId,
          scheduleId,
          target: { programId, classId },
          status: item.status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
          createdBy: actorId,
          updatedBy: actorId,
          createdAt: dateOr(item.createdAt, now),
          updatedAt: dateOr(item.updatedAt, now),
        },
      };
    });

  const summary = {
    baseConfiguration: apply ? "APPLY" : "DRY_RUN",
    classConfiguration: applyClassConfig ? "APPLY" : "DRY_RUN",
    tenant: { id: tenantId, name: tenant.name },
    actor: actorEmail,
    campuses: campusRecords.map(({ id, code, name }) => ({ id, code, name })),
    academicYear: {
      id: yearId,
      code: academicYear.code,
      startDate: academicYear.startDate,
      endDate: academicYear.endDate,
      status: academicYear.status,
    },
    academicUnits: academicUnits.length,
    feeHeads: feeHeadRecords.length,
    schedules: scheduleRecords.length,
    structures: structureRecords.length,
    programs: programRecords.length,
    classesImportableFromKnownPrograms: classRecords.length,
    classesDeferredUntilTheirProgramExists: sourceClasses.length - classRecords.length,
    sections: sectionRecords.length,
    feeMappings: mappingRecords.length,
    sourceDueDatesAndLateFeeRulesNotRepresentedInNewSchema: true,
  };
  if (!apply) {
    stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    stdout.write(
      "Dry run only. Use --apply-config for base configuration or --apply-class-config for classes, sections, programs, and their fee mappings.\n",
    );
  } else {
    const session = targetClient.startSession();
    const result = { inserted: 0, alreadyPresent: 0 };
    try {
      await session.withTransaction(
        async () => {
          const targetCampuses = targetDb("settings-service_prod").collection("settings_campuses");
          const targetYears =
            targetDb("settings-service_prod").collection("settings_academic_years");
          const targetUnits = targetDb("settings-service_prod").collection(
            "settings_campus_academic_units",
          );
          const targetFinance =
            targetDb("finance-service_prod").collection("finance_configuration");
          const [campusCount, yearCount, unitCount, configCount, paymentCount, orderCount] =
            await Promise.all([
              targetCampuses.countDocuments({ tenantId }, { session }),
              targetYears.countDocuments({ tenantId }, { session }),
              targetUnits.countDocuments({ tenantId }, { session }),
              targetFinance.countDocuments({ tenantId }, { session }),
              targetDb("finance-service_prod")
                .collection("finance_payments")
                .countDocuments({ tenantId }, { session }),
              targetDb("finance-service_prod")
                .collection("finance_fee_orders")
                .countDocuments({ tenantId }, { session }),
            ]);
          if (paymentCount || orderCount)
            throw new Error(
              "Target already has finance history; configuration-only migration will not modify it.",
            );
          if (campusCount && campusCount !== campusRecords.length)
            throw new Error(
              `Target has ${campusCount} campuses; expected either none or all ${campusRecords.length}.`,
            );
          if (yearCount && yearCount !== 1)
            throw new Error(
              `Target has ${yearCount} academic years; expected either none or the one legacy year.`,
            );
          if (unitCount && unitCount !== academicUnits.length)
            throw new Error(
              `Target has ${unitCount} academic units; expected either none or all ${academicUnits.length}.`,
            );
          if (
            configCount &&
            configCount !== feeHeadRecords.length + scheduleRecords.length + structureRecords.length
          )
            throw new Error(
              `Target has ${configCount} fee configuration records; refusing partial/foreign configuration.`,
            );

          for (const document of campusRecords) {
            const state = await putOnce(targetCampuses, document, session);
            result[state === "inserted" ? "inserted" : "alreadyPresent"]++;
          }
          const yearState = await putOnce(targetYears, academicYear, session);
          result[yearState === "inserted" ? "inserted" : "alreadyPresent"]++;
          for (const document of academicUnits) {
            const state = await putOnce(targetUnits, document, session);
            result[state === "inserted" ? "inserted" : "alreadyPresent"]++;
          }
          for (const entry of [...feeHeadRecords, ...scheduleRecords, ...structureRecords]) {
            const state = await putOnce(targetFinance, entry.document, session);
            result[state === "inserted" ? "inserted" : "alreadyPresent"]++;
          }

          const finance = targetDb("finance-service_prod");
          await raiseSequence(finance, "fee-head", feeHeadRecords.length, session);
          await raiseSequence(finance, `schedule:${yearId}`, scheduleRecords.length, session);
          await raiseSequence(finance, `structure:${yearId}`, structureRecords.length, session);
        },
        { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
      );
    } finally {
      await session.endSession();
    }
    stdout.write(
      `${JSON.stringify({ ...summary, ...result, transactionCommitted: true }, null, 2)}\n`,
    );
  }

  if (applyClassConfig) {
    const session = targetClient.startSession();
    const result = { inserted: 0, alreadyPresent: 0 };
    const academics = targetDb("academics-service_prod");
    const programsCollection = academics.collection("academics_programs");
    const classesCollection = academics.collection("academics_classes");
    const sectionsCollection = academics.collection("academics_sections");
    const financeConfiguration =
      targetDb("finance-service_prod").collection("finance_configuration");
    await Promise.all([
      programsCollection.createIndex({ tenantId: 1, campusId: 1, code: 1 }, { unique: true }),
      classesCollection.createIndex({ tenantId: 1, campusId: 1, code: 1 }, { unique: true }),
      sectionsCollection.createIndex({ tenantId: 1, campusId: 1, code: 1 }, { unique: true }),
    ]);
    try {
      await session.withTransaction(
        async () => {
          const [campusCount, yearExists, unitCount, configCount, payments, orders] =
            await Promise.all([
              targetDb("settings-service_prod")
                .collection("settings_campuses")
                .countDocuments({ tenantId }, { session }),
              targetDb("settings-service_prod")
                .collection("settings_academic_years")
                .countDocuments({ tenantId, _id: yearId }, { session }),
              targetDb("settings-service_prod")
                .collection("settings_campus_academic_units")
                .countDocuments({ tenantId }, { session }),
              financeConfiguration.countDocuments({ tenantId }, { session }),
              targetDb("finance-service_prod")
                .collection("finance_payments")
                .countDocuments({ tenantId }, { session }),
              targetDb("finance-service_prod")
                .collection("finance_fee_orders")
                .countDocuments({ tenantId }, { session }),
            ]);
          if (campusCount !== campuses.length || !yearExists || unitCount !== academicUnits.length)
            throw new Error(
              "Base campus/year/academic-unit setup is incomplete; class import stopped.",
            );
          if (
            configCount <
            feeHeadRecords.length + scheduleRecords.length + structureRecords.length
          )
            throw new Error(
              "Fee heads, schedules, and structures must exist before class mappings.",
            );
          if (payments || orders)
            throw new Error(
              "Financial history already exists; class configuration import stopped.",
            );

          const conflicts = [];
          for (const record of programRecords)
            if (
              await programsCollection.findOne(
                {
                  tenantId,
                  campusId: record.campusId,
                  code: record.code,
                  _id: { $ne: record._id },
                },
                { session, projection: { _id: 1 } },
              )
            )
              conflicts.push(`program:${record.code}`);
          for (const record of classRecords)
            if (
              await classesCollection.findOne(
                {
                  tenantId,
                  campusId: record.campusId,
                  code: record.code,
                  _id: { $ne: record._id },
                },
                { session, projection: { _id: 1 } },
              )
            )
              conflicts.push(`class:${record.code}`);
          for (const record of sectionRecords)
            if (
              await sectionsCollection.findOne(
                {
                  tenantId,
                  campusId: record.campusId,
                  code: record.code,
                  _id: { $ne: record._id },
                },
                { session, projection: { _id: 1 } },
              )
            )
              conflicts.push(`section:${record.code}`);
          if (conflicts.length)
            throw new Error(
              `Existing tenant records conflict with legacy codes: ${conflicts.join(", ")}`,
            );

          for (const record of programRecords) {
            const state = await putOnce(programsCollection, record, session);
            result[state === "inserted" ? "inserted" : "alreadyPresent"]++;
          }
          for (const record of classRecords) {
            const state = await putOnce(classesCollection, record, session);
            result[state === "inserted" ? "inserted" : "alreadyPresent"]++;
          }
          for (const record of sectionRecords) {
            const state = await putOnce(sectionsCollection, record, session);
            result[state === "inserted" ? "inserted" : "alreadyPresent"]++;
          }
          for (const record of mappingRecords) {
            const state = await putOnce(financeConfiguration, record, session);
            result[state === "inserted" ? "inserted" : "alreadyPresent"]++;
          }
        },
        { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
      );
    } finally {
      await session.endSession();
    }
    stdout.write(
      `${JSON.stringify({ classConfiguration: true, ...result, transactionCommitted: true }, null, 2)}\n`,
    );
  }
} finally {
  await Promise.allSettled([sourceClient.close(), targetClient.close()]);
}
