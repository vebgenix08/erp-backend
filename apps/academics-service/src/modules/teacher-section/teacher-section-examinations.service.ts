import type { RequestContext } from "@school-erp/api";
import { loadExaminationPaperScopeLabels } from "../examinations/examination-paper-scope";
import { requirePermission } from "@school-erp/auth";
import { BadRequestError, NotFoundError } from "@school-erp/errors";
import {
  planningStore,
  type PlanningDocument,
  type PlanningStore,
} from "../planning-store/planning-store.repository";
import {
  getTeacherWorkloadWorkspace,
  type TeacherWorkloadDependencies,
} from "../teacher-workload/teacher-workload.service";

export interface TeacherSectionExaminationDependencies extends TeacherWorkloadDependencies {
  planning?: PlanningStore;
  workspaceReader?: typeof getTeacherWorkloadWorkspace;
}

export interface TeacherSectionExaminationWorkspace {
  section: { id: string; name: string; classId: string; className: string; campusId: string };
  events: Array<{
    id: string;
    name: string;
    status: string;
    startDate: string;
    endDate: string;
    paperCount: number;
  }>;
  eventId?: string;
  papers: Array<{
    id: string;
    subjectName: string;
    examDate: string;
    maximumMarks: number;
    sheetStatus: string;
  }>;
  candidates: {
    items: Array<{
      candidateId: string;
      studentId: string;
      studentName: string;
      admissionNumber: string;
      registrationNumber: string;
      rollNumber?: string;
      papers: Array<{
        paperId: string;
        attendanceStatus?: string;
        evaluationStatus: string;
        score?: number;
        maximumMarks: number;
      }>;
      publishedResult?: {
        percentage?: number;
        grade?: string;
        gradePointAverage?: number;
        status: string;
      };
    }>;
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

const fromDocument = <T>(document: PlanningDocument): T => {
  const { _id: _ignored, ...record } = document;
  return structuredClone(record) as T;
};

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

function positiveInt(value: unknown, fallback: number, maximum: number) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(number) || number < 1 || number > maximum)
    throw new BadRequestError("page and page size must be within the allowed range");
  return number;
}

export async function getTeacherSectionExaminationWorkspace(
  value: unknown,
  context: RequestContext,
  dependencies: TeacherSectionExaminationDependencies = {},
): Promise<TeacherSectionExaminationWorkspace> {
  requirePermission(context.authContext, "academics.sections.read");
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new BadRequestError("input must be an object");
  const input = value as Record<string, unknown>;
  const academicYearId = text(input.academicYearId).trim();
  const sectionId = text(input.sectionId).trim();
  if (!academicYearId || !sectionId)
    throw new BadRequestError("academicYearId and sectionId are required");
  const tenantId = context.tenantContext?.tenantId?.trim();
  if (!tenantId) throw new BadRequestError("tenantId is required");
  const page = positiveInt(input.page, 1, 1_000_000);
  const pageSize = positiveInt(input.pageSize, 25, 100);
  const search = text(input.search).trim();
  const workspace = await (dependencies.workspaceReader ?? getTeacherWorkloadWorkspace)(
    { academicYearId, viewMode: "PUBLISHED" },
    context,
    dependencies,
  );
  const assigned = workspace.responsibilities.find(
    (item) =>
      item.responsibilityType === "CLASS_TEACHER" &&
      item.sectionId === sectionId &&
      item.classId &&
      item.campusId,
  );
  if (!assigned?.sectionId || !assigned.classId || !assigned.campusId)
    throw new NotFoundError("assigned class-teacher section was not found");

  const store = dependencies.planning ?? dependencies.store ?? planningStore();
  const eventPage = await store.listPage(
    "examination_events",
    tenantId,
    { campusId: assigned.campusId, academicYearId, classIds: assigned.classId },
    { skip: 0, limit: 1000, sort: { startDate: -1, updatedAt: -1 } },
  );
  const visibleEvents = eventPage.items
    .map((row) => fromDocument<Record<string, unknown>>(row))
    .filter(
      (event) =>
        Array.isArray(event.classIds) &&
        event.classIds.includes(assigned.classId) &&
        !["CANCELLED", "ARCHIVED"].includes(text(event.status)),
    )
    .sort((left, right) => text(right.startDate).localeCompare(text(left.startDate)));
  const requestedEventId = text(input.eventId).trim();
  const selectedEvent = requestedEventId
    ? visibleEvents.find((event) => event.id === requestedEventId)
    : visibleEvents[0];
  if (requestedEventId && !selectedEvent)
    throw new NotFoundError("examination was not found for the assigned section");
  const events = visibleEvents.map((event) => ({
    id: text(event.id),
    name: text(event.name) || "Examination",
    status: text(event.status),
    startDate: text(event.startDate),
    endDate: text(event.endDate),
    paperCount: Array.isArray(event.papers) ? event.papers.length : 0,
  }));
  if (!selectedEvent)
    return {
      section: {
        id: sectionId,
        name: assigned.sectionName ?? "Section",
        classId: assigned.classId,
        className: assigned.className ?? "Class",
        campusId: assigned.campusId,
      },
      events,
      papers: [],
      candidates: { items: [], page, pageSize, total: 0, totalPages: 0 },
    };

  const eventId = text(selectedEvent.id);
  const candidatesQuery = {
    eventId,
    sectionId,
    status: "ACTIVE",
    ...(search
      ? {
          $or: ["studentName", "admissionNumber", "registrationNumber", "rollNumber"].map(
            (field) => ({
              [field]: {
                $regex: search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
                $options: "i",
              },
            }),
          ),
        }
      : {}),
  };
  const candidatePage = await store.listPage("examination_candidates", tenantId, candidatesQuery, {
    skip: (page - 1) * pageSize,
    limit: pageSize,
    sort: { rollNumber: 1, studentName: 1 },
  });
  const candidateRows = candidatePage.items.map((row) =>
    fromDocument<Record<string, unknown>>(row),
  );
  const candidateIds = candidateRows.map((row) => text(row.id)).filter(Boolean);
  const paperRecords = Array.isArray(selectedEvent.papers)
    ? (selectedEvent.papers as Array<Record<string, unknown>>)
    : [];
  const [sheetRows, latestRunRows, scopeLabels] = await Promise.all([
    store.listPage("examination_mark_sheets", tenantId, { eventId }, { skip: 0, limit: 500 }),
    store.listPage(
      "examination_result_runs",
      tenantId,
      { eventId, status: "PUBLISHED" },
      { skip: 0, limit: 1, sort: { resultVersion: -1 } },
    ),
    loadExaminationPaperScopeLabels(
      store,
      tenantId,
      paperRecords.map((p) => text(p.subjectOfferingId)),
    ),
  ]);
  const sheetsByPaper = new Map(
    sheetRows.items.map((row) => {
      const sheet = fromDocument<Record<string, unknown>>(row);
      return [text(sheet.paperId), sheet] as const;
    }),
  );
  const run = latestRunRows.items[0]
    ? fromDocument<Record<string, unknown>>(latestRunRows.items[0])
    : null;
  const publishedSheetVersions = new Map(
    (Array.isArray(run?.sourceMarkVersions)
      ? (run.sourceMarkVersions as Array<Record<string, unknown>>)
      : []
    ).map((source) => [text(source.paperId), Number(source.sheetVersion)]),
  );
  const [marksByPaper, attendanceByPaper, publishedResults] = await Promise.all([
    Promise.all(
      paperRecords.map(async (paper) => {
        if (!candidateIds.length) return [text(paper.id), new Map()] as const;
        const result = await store.listPage(
          "examination_marks",
          tenantId,
          { eventId, paperId: paper.id, candidateId: { $in: candidateIds } },
          { skip: 0, limit: candidateIds.length },
        );
        return [
          text(paper.id),
          new Map(
            result.items.map((row) => {
              const mark = fromDocument<Record<string, unknown>>(row);
              return [text(mark.candidateId), mark] as const;
            }),
          ),
        ] as const;
      }),
    ),
    Promise.all(
      paperRecords.map(async (paper) => {
        if (!candidateIds.length) return [text(paper.id), new Map()] as const;
        const result = await store.listPage(
          "examination_attendance",
          tenantId,
          { eventId, paperId: paper.id, candidateId: { $in: candidateIds } },
          { skip: 0, limit: candidateIds.length },
        );
        return [
          text(paper.id),
          new Map(
            result.items.map((row) => {
              const attendance = fromDocument<Record<string, unknown>>(row);
              return [text(attendance.candidateId), attendance] as const;
            }),
          ),
        ] as const;
      }),
    ),
    run && candidateIds.length
      ? store.listPage(
          "examination_results",
          tenantId,
          { eventId, runId: run.id, candidateId: { $in: candidateIds } },
          { skip: 0, limit: candidateIds.length },
        )
      : Promise.resolve({ items: [], total: 0 }),
  ]);
  const markMaps = new Map(marksByPaper);
  const attendanceMaps = new Map(attendanceByPaper);
  const resultsByCandidate = new Map(
    publishedResults.items.map((row) => {
      const result = fromDocument<Record<string, unknown>>(row);
      return [text(result.candidateId), result] as const;
    }),
  );
  const papers = paperRecords.map((paper) => {
    const id = text(paper.id);
    return {
      id,
      subjectName:
        scopeLabels.get(text(paper.subjectOfferingId))?.subjectName ||
        text(paper.subjectName) ||
        "Subject",
      examDate: text(paper.examDate),
      maximumMarks: Number(paper.maximumMarks ?? 0),
      sheetStatus: text(sheetsByPaper.get(id)?.status) || "NOT_STARTED",
    };
  });
  const candidates = candidateRows.map((candidate) => {
    const candidateId = text(candidate.id);
    const studentResult = resultsByCandidate.get(candidateId);
    return {
      candidateId,
      studentId: text(candidate.studentId),
      studentName: text(candidate.studentName) || "Student",
      admissionNumber: text(candidate.admissionNumber),
      registrationNumber: text(candidate.registrationNumber),
      ...(text(candidate.rollNumber) ? { rollNumber: text(candidate.rollNumber) } : {}),
      papers: paperRecords.map((paper) => {
        const paperId = text(paper.id);
        const sheetStatus = text(sheetsByPaper.get(paperId)?.status) || "NOT_STARTED";
        const mark = markMaps.get(paperId)?.get(candidateId);
        const attendance = attendanceMaps.get(paperId)?.get(candidateId);
        const sheetVersion = Number(sheetsByPaper.get(paperId)?.version ?? 0);
        const publishedSheetVersion = publishedSheetVersions.get(paperId);
        const scoreVisible =
          sheetStatus === "APPROVED" &&
          (run?.status !== "PUBLISHED" ||
            publishedSheetVersion === undefined ||
            sheetVersion <= publishedSheetVersion);
        return {
          paperId,
          ...(text(attendance?.status) ? { attendanceStatus: text(attendance?.status) } : {}),
          evaluationStatus: text(mark?.status) || sheetStatus,
          ...(scoreVisible && mark?.status === "RECORDED" && Number.isFinite(Number(mark.score))
            ? { score: Number(mark.score) }
            : {}),
          maximumMarks: Number(paper.maximumMarks ?? 0),
        };
      }),
      ...(run?.status === "PUBLISHED" && studentResult
        ? {
            publishedResult: {
              ...(typeof studentResult.percentage === "number"
                ? { percentage: studentResult.percentage }
                : {}),
              ...(text(studentResult.grade) ? { grade: text(studentResult.grade) } : {}),
              ...(typeof studentResult.gradePointAverage === "number"
                ? { gradePointAverage: studentResult.gradePointAverage }
                : {}),
              status: text(studentResult.status),
            },
          }
        : {}),
    };
  });
  return {
    section: {
      id: sectionId,
      name: assigned.sectionName ?? "Section",
      classId: assigned.classId,
      className: assigned.className ?? "Class",
      campusId: assigned.campusId,
    },
    events,
    eventId,
    papers,
    candidates: {
      items: candidates,
      page,
      pageSize,
      total: candidatePage.total,
      totalPages: Math.max(1, Math.ceil(candidatePage.total / pageSize)),
    },
  };
}
