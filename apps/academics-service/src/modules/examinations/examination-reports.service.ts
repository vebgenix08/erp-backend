import type { RequestContext } from "@school-erp/api";
import { requirePermission } from "@school-erp/auth";
import { BadRequestError, NotFoundError } from "@school-erp/errors";
import {
  planningStore,
  type PlanningDocument,
  type PlanningStore,
} from "../planning-store/planning-store.repository";
import { paperCandidateIds } from "./examination-candidate-scope";
import { PlanningExaminationRepository } from "./examinations.repository";

export interface ExaminationOperationsReportDependencies {
  store?: PlanningStore;
  now?: () => Date;
}

const fromDocument = <T>(document: PlanningDocument): T => {
  const { _id: _ignored, ...record } = document;
  return structuredClone(record) as T;
};

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

async function subjectNamesByOffering(
  store: PlanningStore,
  tenantId: string,
  offeringIds: string[],
) {
  const ids = [...new Set(offeringIds.filter(Boolean))];
  if (ids.length === 0) return new Map<string, string>();
  const offerings = (
    await store.listPage(
      "subject_offerings",
      tenantId,
      { id: { $in: ids } },
      { skip: 0, limit: ids.length },
    )
  ).items;
  const curriculumSubjectIds = [
    ...new Set(offerings.map((offering) => text(offering.curriculumSubjectId)).filter(Boolean)),
  ];
  if (curriculumSubjectIds.length === 0) return new Map<string, string>();
  const curriculumSubjects = (
    await store.listPage(
      "curriculum_subjects",
      tenantId,
      { id: { $in: curriculumSubjectIds } },
      { skip: 0, limit: curriculumSubjectIds.length },
    )
  ).items;
  const catalogueIds = [
    ...new Set(
      curriculumSubjects.map((subject) => text(subject.subjectCatalogueId)).filter(Boolean),
    ),
  ];
  if (catalogueIds.length === 0) return new Map<string, string>();
  const catalogue = (
    await store.listPage(
      "subject_catalogue",
      tenantId,
      { id: { $in: catalogueIds } },
      { skip: 0, limit: catalogueIds.length },
    )
  ).items;
  const namesByCatalogueId = new Map(
    catalogue.map((subject) => [text(subject.id), text(subject.name) || "Subject"]),
  );
  const catalogueIdByCurriculumSubjectId = new Map(
    curriculumSubjects.map((subject) => [text(subject.id), text(subject.subjectCatalogueId)]),
  );
  return new Map(
    offerings.map((offering) => {
      const catalogueId = catalogueIdByCurriculumSubjectId.get(text(offering.curriculumSubjectId));
      return [text(offering.id), namesByCatalogueId.get(catalogueId ?? "") ?? "Subject"];
    }),
  );
}

export async function generateExaminationOperationsReport(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationOperationsReportDependencies = {},
) {
  requirePermission(context.authContext, "academics.examination.read");
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new BadRequestError("input must be an object");
  const eventId = text((value as Record<string, unknown>).eventId).trim();
  const tenantId = context.tenantContext?.tenantId?.trim();
  if (!eventId || !tenantId) throw new BadRequestError("eventId and tenantId are required");
  const store = dependencies.store ?? planningStore();
  const event = await new PlanningExaminationRepository(store).get(tenantId, eventId);
  if (!event) throw new NotFoundError("examination event was not found");
  const subjectNames = await subjectNamesByOffering(
    store,
    tenantId,
    event.papers.map((paper) => paper.subjectOfferingId),
  );
  const user = context.authContext?.user;
  const tenantAdmin = [user?.role, ...(user?.scopes ?? []).map((scope) => scope.roleCode)].some(
    (role) => ["ADMIN", "TENANT_ADMIN"].includes(String(role).toUpperCase()),
  );
  const campusAllowed =
    tenantAdmin ||
    (user?.scopes ?? []).some(
      ({ scope }) => scope.scopeType === "TENANT" || scope.campusIds?.includes(event.campusId),
    );
  if (!campusAllowed) throw new NotFoundError("examination event was not found");

  const [rosterDocument, runPage] = await Promise.all([
    store.get("examination_rosters", tenantId, `exam_roster_${event.id}`),
    store.listPage(
      "examination_result_runs",
      tenantId,
      { eventId },
      { skip: 0, limit: 1, sort: { resultVersion: -1 } },
    ),
  ]);
  const roster = rosterDocument ? fromDocument<Record<string, unknown>>(rosterDocument) : null;
  const run = runPage.items[0] ? fromDocument<Record<string, unknown>>(runPage.items[0]) : null;
  const approvals = run
    ? await store.listPage(
        "examination_approvals",
        tenantId,
        { eventId, resultVersion: run.resultVersion },
        { skip: 0, limit: 100, sort: { sequence: 1 } },
      )
    : { items: [], total: 0 };
  const papers = await Promise.all(
    event.papers.map(async (paper) => {
      const eligible = await paperCandidateIds(store, tenantId, event.id, paper, {
        campusId: event.campusId,
        academicYearId: event.academicYearId,
      });
      const [attendancePage, marksPage, sheetDocument, logisticsDocument] = await Promise.all([
        store.listPage(
          "examination_attendance",
          tenantId,
          { eventId, paperId: paper.id, candidateId: { $in: eligible.candidateIds } },
          { skip: 0, limit: 1 },
        ),
        store.listPage(
          "examination_marks",
          tenantId,
          { eventId, paperId: paper.id, candidateId: { $in: eligible.candidateIds } },
          { skip: 0, limit: 1 },
        ),
        store.get("examination_mark_sheets", tenantId, `exam_mark_sheet_${event.id}_${paper.id}`),
        store.get("examination_logistics", tenantId, `exam_logistics_${event.id}_${paper.id}`),
      ]);
      const attendanceStatuses = [
        "PRESENT",
        "ABSENT",
        "LATE",
        "EXEMPT",
        "MALPRACTICE",
        "INTERRUPTED",
      ];
      const markStatuses = ["RECORDED", "ABSENT", "EXEMPT", "WITHHELD"];
      const [attendanceCounts, markCounts] = await Promise.all([
        Promise.all(
          attendanceStatuses.map(async (status) => {
            const page = await store.listPage(
              "examination_attendance",
              tenantId,
              { eventId, paperId: paper.id, candidateId: { $in: eligible.candidateIds }, status },
              { skip: 0, limit: 1 },
            );
            return { status, count: page.total };
          }),
        ),
        Promise.all(
          markStatuses.map(async (status) => {
            const page = await store.listPage(
              "examination_marks",
              tenantId,
              { eventId, paperId: paper.id, candidateId: { $in: eligible.candidateIds }, status },
              { skip: 0, limit: 1 },
            );
            return { status, count: page.total };
          }),
        ),
      ]);
      const logistics = logisticsDocument
        ? fromDocument<Record<string, unknown>>(logisticsDocument)
        : null;
      const roomIds = Array.isArray(logistics?.roomIds) ? logistics.roomIds.map(String) : [];
      const roomRows = roomIds.length
        ? await store.listPage(
            "rooms",
            tenantId,
            { id: { $in: roomIds }, status: "ACTIVE" },
            { skip: 0, limit: roomIds.length },
          )
        : { items: [], total: 0 };
      const selectedCapacity = roomRows.items.reduce(
        (sum, row) => sum + Number(row.capacity ?? 0),
        0,
      );
      const seatGeneration = text(logistics?.seatingGeneration);
      const seatingPage = seatGeneration
        ? await store.listPage(
            "examination_seats",
            tenantId,
            { eventId, paperId: paper.id, generation: seatGeneration },
            { skip: 0, limit: 1 },
          )
        : { items: [], total: 0 };
      const markSheet = sheetDocument ? fromDocument<Record<string, unknown>>(sheetDocument) : null;
      const seatingCurrent = Boolean(
        logistics &&
          seatGeneration &&
          Number(logistics.rosterVersion) === Number(roster?.version) &&
          seatingPage.total === eligible.candidateCount,
      );
      const attendanceRecorded = Math.min(eligible.candidateCount, attendancePage.total);
      const marksRecorded = Math.min(eligible.candidateCount, marksPage.total);
      return {
        paperId: paper.id,
        subjectName:
          paper.subjectName?.trim() || subjectNames.get(paper.subjectOfferingId) || "Subject",
        examDate: paper.examDate,
        startTime: paper.startTime,
        candidateCount: eligible.candidateCount,
        attendanceRecorded,
        attendanceMissing: Math.max(0, eligible.candidateCount - attendanceRecorded),
        attendanceCounts: attendanceCounts.filter((item) => item.count > 0),
        marksRecorded,
        marksMissing: Math.max(0, eligible.candidateCount - marksRecorded),
        markCounts: markCounts.filter((item) => item.count > 0),
        markSheetStatus: text(markSheet?.status) || "NOT_STARTED",
        assignedRooms: roomRows.total,
        roomCapacity: selectedCapacity,
        seatingAssigned: seatingPage.total,
        seatingCurrent,
        invigilators: Array.isArray(logistics?.invigilatorEmployeeIds)
          ? logistics.invigilatorEmployeeIds.length
          : 0,
        evaluators: Array.isArray(logistics?.evaluatorEmployeeIds)
          ? logistics.evaluatorEmployeeIds.length
          : 0,
      };
    }),
  );
  const correctionCounts = await Promise.all(
    ["REQUESTED", "APPROVED", "APPLYING", "APPLIED", "REJECTED"].map(async (status) => {
      const page = await store.listPage(
        "examination_correction_cases",
        tenantId,
        { eventId, status },
        { skip: 0, limit: 1 },
      );
      return { status, count: page.total };
    }),
  );
  const attendanceExpected = papers.reduce((sum, paper) => sum + paper.candidateCount, 0);
  const attendanceRecorded = papers.reduce((sum, paper) => sum + paper.attendanceRecorded, 0);
  const marksExpected = papers.reduce((sum, paper) => sum + paper.candidateCount, 0);
  const marksRecorded = papers.reduce((sum, paper) => sum + paper.marksRecorded, 0);
  const pendingApprovals = approvals.items.filter((row) => row.status === "PENDING").length;
  return {
    generatedAt: (dependencies.now ?? (() => new Date()))().toISOString(),
    event: {
      id: event.id,
      campusId: event.campusId,
      academicYearId: event.academicYearId,
      name: event.name,
      eventType: event.eventType,
      mode: event.mode,
      status: event.status,
      startDate: event.startDate,
      endDate: event.endDate,
    },
    roster: {
      status: text(roster?.status) || "NOT_FROZEN",
      version: Number(roster?.version ?? 0),
      candidateCount: Number(roster?.candidateCount ?? 0),
    },
    summary: {
      paperCount: event.papers.length,
      attendanceExpected,
      attendanceRecorded,
      attendanceMissing: Math.max(0, attendanceExpected - attendanceRecorded),
      marksExpected,
      marksRecorded,
      marksMissing: Math.max(0, marksExpected - marksRecorded),
      currentSeatingPlans: papers.filter((paper) => paper.seatingCurrent).length,
      seatingPlansRequired: event.mode === "ON_CAMPUS" ? event.papers.length : 0,
      pendingApprovals,
      resultVersion: Number(run?.resultVersion ?? 0),
      resultStatus: text(run?.status) || "NOT_CALCULATED",
      corrections: correctionCounts.filter((item) => item.count > 0),
    },
    papers,
  };
}
