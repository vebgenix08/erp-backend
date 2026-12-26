import { round, enrichAcademicResults, catalogueCourseCode } from "./academic-record";
import { institutionDate } from "./examinations-date";
import type { RequestContext } from "@school-erp/api";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@school-erp/errors";
import {
  planningStore,
  type PlanningDocument,
  type PlanningStore,
} from "../planning-store/planning-store.repository";
import { PlanningExaminationRepository } from "./examinations.repository";
import type { ExaminationEventRecord, ExaminationEventStatus } from "./examinations.model";
import type { ExaminationPaperRecord } from "./examinations.model";
import type { ExaminationSchemeRecord } from "./examination-schemes.model";
import type {
  ExaminationApprovalRecord,
  ExaminationCorrectionCaseRecord,
  ExaminationResultComponent,
  ExaminationResultRecord,
  ExaminationResultRunRecord,
  ExaminationResultStatus,
  ExaminationResultsWorkspace,
  ExaminationSubjectResult,
} from "./examination-results.model";
import type { ExaminationMarkRecord } from "./examination-marks.model";
import { loadExaminationPaperScopeLabels } from "./examination-paper-scope";
import { paperCandidateIds } from "./examination-candidate-scope";
import {
  planningReferenceReader,
  type PlanningReferenceReader,
} from "../planning-store/planning-reference.repository";

export interface ExaminationResultsDependencies {
  store?: PlanningStore;
  references?: PlanningReferenceReader;
  now?: () => Date;
}

const fromDocument = <T>(document: PlanningDocument): T => {
  const { _id: _ignored, ...record } = document;
  return structuredClone(record) as T;
};

function object(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ValidationError([{ field: "input", message: "input must be an object" }]);
  return value as Record<string, unknown>;
}

function requiredText(value: unknown, field: string) {
  if (typeof value !== "string" || !value.trim())
    throw new ValidationError([{ field, message: `${field} is required` }]);
  return value.trim();
}

function pageValue(value: unknown, field: string, fallback: number, maximum: number) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(number) || number < 1 || number > maximum)
    throw new ValidationError([{ field, message: `${field} is outside the allowed range` }]);
  return number;
}

function actor(context: RequestContext) {
  const id = context.authContext?.user?.id?.trim();
  if (!id) throw new ForbiddenError("authenticated user is required");
  return id;
}

function tenant(context: RequestContext) {
  const id = context.tenantContext?.tenantId?.trim();
  if (!id) throw new ValidationError([{ field: "tenantId", message: "tenant is required" }]);
  return id;
}

function roles(context: RequestContext) {
  const user = context.authContext?.user;
  return new Set<string>(
    [user?.role, ...(user?.scopes ?? []).map((scope) => scope.roleCode)]
      .filter((item): item is string => Boolean(item))
      .map((item) => item.toUpperCase()),
  );
}

function manager(context: RequestContext) {
  return [...roles(context)].some((role) => ["TENANT_ADMIN", "ADMIN"].includes(role));
}

function hasPermission(context: RequestContext, permission: string) {
  return (
    manager(context) ||
    Boolean(context.authContext?.user?.permissions.some((item) => item === permission))
  );
}

function campusAllowed(context: RequestContext, campusId: string) {
  return (
    manager(context) ||
    (context.authContext?.user?.scopes ?? []).some(
      ({ scope }) => scope.scopeType === "TENANT" || scope.campusIds?.includes(campusId),
    )
  );
}

function requireResultsRead(context: RequestContext) {
  if (
    !hasPermission(context, "academics.examination.read") &&
    !hasPermission(context, "academics.examination.manage") &&
    !hasPermission(context, "academics.marks.approve") &&
    !hasPermission(context, "academics.examination.evaluate")
  )
    throw new ForbiddenError("permission to read examination results is required");
}

function canReadUnpublishedResults(context: RequestContext) {
  return (
    hasPermission(context, "academics.examination.manage") ||
    hasPermission(context, "academics.marks.approve")
  );
}

function requireCalculate(context: RequestContext) {
  if (!hasPermission(context, "academics.examination.manage"))
    throw new ForbiddenError("permission academics.examination.manage is required");
}

function requireApproval(context: RequestContext) {
  if (!hasPermission(context, "academics.marks.approve"))
    throw new ForbiddenError("permission academics.marks.approve is required");
}

function roleAllowed(context: RequestContext, role: string) {
  const userRoles = roles(context);
  if (userRoles.has(role)) return true;
  return role === "TENANT_ADMIN" && userRoles.has("ADMIN");
}

async function listAll(
  store: PlanningStore,
  collection: Parameters<PlanningStore["listPage"]>[0],
  tenantId: string,
  filter: Record<string, unknown>,
) {
  const items: PlanningDocument[] = [];
  let skip = 0;
  let total = 0;
  do {
    const page = await store.listPage(collection, tenantId, filter, {
      skip,
      limit: 500,
      sort: { id: 1 },
    });
    total = page.total;
    items.push(...page.items);
    skip += page.items.length;
    if (!page.items.length) break;
  } while (skip < total);
  if (items.length !== total)
    throw new ConflictError("records changed while the result snapshot loaded");
  return items;
}

async function loadEvent(eventId: string, context: RequestContext, store: PlanningStore) {
  const event = await new PlanningExaminationRepository(store).get(tenant(context), eventId);
  if (!event) throw new NotFoundError("examination event was not found");
  if (!campusAllowed(context, event.campusId))
    throw new ForbiddenError("examination event is outside the user's campus scope");
  return event;
}

function gradeFor(percentage: number, scheme: ExaminationSchemeRecord) {
  return scheme.gradeBands.find(
    (band) =>
      percentage >= band.minimumPercentage &&
      (percentage < band.maximumPercentage || band.maximumPercentage === 100),
  );
}

async function sourceHash(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function statusFromComponents(
  components: ExaminationResultComponent[],
  percentage: number | undefined,
  scheme: ExaminationSchemeRecord,
): ExaminationResultStatus {
  if (components.some((component) => component.status === "WITHHELD")) return "WITHHELD";
  const applicable = components.filter((component) => component.status === "SCORED");
  if (!applicable.length || percentage === undefined) return "WITHHELD";
  const componentFailure =
    scheme.passRule === "EACH_COMPONENT" &&
    applicable.some((component) => component.passed === false);
  return componentFailure || percentage < scheme.overallPassPercentage ? "FAIL" : "PASS";
}

async function latestRun(store: PlanningStore, tenantId: string, eventId: string) {
  const page = await store.listPage(
    "examination_result_runs",
    tenantId,
    { eventId },
    { skip: 0, limit: 1, sort: { resultVersion: -1 } },
  );
  return page.items[0] ? fromDocument<ExaminationResultRunRecord>(page.items[0]) : null;
}

function runId(eventId: string, resultVersion: number) {
  return `exam_result_run_${eventId}_${resultVersion}`;
}

function subjectResult(
  offeringId: string,
  subjectName: string,
  credits: number | undefined,
  paperRows: Array<{ paper: ExaminationPaperRecord; mark: ExaminationMarkRecord }>,
  scheme: ExaminationSchemeRecord,
) {
  const resultComponents: ExaminationResultComponent[] = [];
  for (const configured of scheme.components) {
    const rows = paperRows.filter((row) => row.paper.schemeComponentId === configured.id);
    if (!rows.length) {
      if (configured.mandatory)
        resultComponents.push({
          componentId: configured.id,
          componentCode: configured.code,
          componentName: configured.name,
          maximumMarks: configured.maximumMarks,
          status: "WITHHELD",
        });
      continue;
    }
    if (rows.some(({ mark }) => mark.status === "WITHHELD")) {
      resultComponents.push({
        componentId: configured.id,
        componentCode: configured.code,
        componentName: configured.name,
        maximumMarks: configured.maximumMarks,
        status: "WITHHELD",
      });
      continue;
    }
    const applicable = rows.filter(({ mark }) => {
      if (mark.status === "EXEMPT" && scheme.exemptTreatment === "EXCLUDE") return false;
      return true;
    });
    if (!applicable.length) {
      resultComponents.push({
        componentId: configured.id,
        componentCode: configured.code,
        componentName: configured.name,
        maximumMarks: configured.maximumMarks,
        status: "EXEMPT",
      });
      continue;
    }
    if (
      applicable.some(
        ({ mark }) =>
          (mark.status === "ABSENT" && scheme.absentTreatment === "WITHHOLD") ||
          (mark.status === "EXEMPT" && scheme.exemptTreatment === "WITHHOLD"),
      )
    ) {
      resultComponents.push({
        componentId: configured.id,
        componentCode: configured.code,
        componentName: configured.name,
        maximumMarks: configured.maximumMarks,
        status: "WITHHELD",
      });
      continue;
    }
    const attemptedMaximum = applicable.reduce((sum, { paper }) => sum + paper.maximumMarks, 0);
    const obtained = applicable.reduce((sum, { mark }) => {
      if (mark.status === "RECORDED") return sum + Number(mark.score ?? 0);
      if (mark.status === "ABSENT" && scheme.absentTreatment === "ZERO") return sum;
      if (mark.status === "EXEMPT" && scheme.exemptTreatment === "ZERO") return sum;
      return sum;
    }, 0);
    const percentage = attemptedMaximum > 0 ? (obtained / attemptedMaximum) * 100 : 0;
    const score = round(
      (configured.maximumMarks * percentage) / 100,
      scheme.decimalPlaces,
      scheme.roundingMode,
    );
    resultComponents.push({
      componentId: configured.id,
      componentCode: configured.code,
      componentName: configured.name,
      status: "SCORED",
      score,
      maximumMarks: configured.maximumMarks,
      percentage: round(percentage, scheme.decimalPlaces, scheme.roundingMode),
      passed: percentage >= (configured.passingMarks / configured.maximumMarks) * 100,
    });
  }
  const applicableComponents = resultComponents.filter(
    (component) => component.status === "SCORED",
  );
  const weightTotal = applicableComponents.reduce(
    (sum, component) =>
      sum +
      (scheme.components.find((configured) => configured.id === component.componentId)
        ?.weightagePercentage ?? 0),
    0,
  );
  // A partial score is not a final course grade when another component is withheld.
  const percentage =
    weightTotal && !resultComponents.some((item) => item.status === "WITHHELD")
      ? round(
          applicableComponents.reduce((sum, component) => {
            const weight =
              scheme.components.find((configured) => configured.id === component.componentId)
                ?.weightagePercentage ?? 0;
            return sum + Number(component.percentage ?? 0) * weight;
          }, 0) / weightTotal,
          scheme.decimalPlaces,
          scheme.roundingMode,
        )
      : undefined;
  const status = statusFromComponents(resultComponents, percentage, scheme);
  const grade = percentage === undefined ? undefined : gradeFor(percentage, scheme);
  return {
    subject: {
      subjectOfferingId: offeringId,
      subjectName,
      ...(credits === undefined ? {} : { credits }),
      components: resultComponents,
      ...(percentage === undefined ? {} : { percentage }),
      ...(grade ? { grade: grade.code } : {}),
      ...(grade?.gradePoint === undefined ? {} : { gradePoint: grade.gradePoint }),
      status,
    } satisfies ExaminationSubjectResult,
    gradePointMissing:
      scheme.scoringModel === "CREDITS" &&
      status !== "WITHHELD" &&
      percentage !== undefined &&
      grade?.gradePoint === undefined,
  };
}

// Teaching sessions are distinct from examination attendance. Missing records stay unknown.
export function teachingCounts(sessions: PlanningDocument[], from: string, to: string) {
  const byOffering = new Map<
    string,
    Map<string, { classesHeld: number; classesAttended: number }>
  >();
  const seen = new Set<string>();
  for (const session of sessions) {
    if (
      session.status !== "SUBMITTED" ||
      !Array.isArray(session.students) ||
      typeof session.date !== "string" ||
      session.date < from ||
      session.date > to ||
      seen.has(session.id) ||
      typeof session.subjectOfferingId !== "string"
    )
      continue;
    seen.add(session.id);
    const counts =
      byOffering.get(session.subjectOfferingId) ??
      new Map<string, { classesHeld: number; classesAttended: number }>();
    byOffering.set(session.subjectOfferingId, counts);
    const recorded = new Set<string>();
    for (const entry of session.students) {
      if (
        !entry ||
        typeof entry.enrollmentId !== "string" ||
        typeof entry.studentId !== "string" ||
        !["PRESENT", "ABSENT"].includes(entry.status)
      )
        continue;
      const key = JSON.stringify([entry.enrollmentId, entry.studentId]);
      if (recorded.has(key)) continue;
      recorded.add(key);
      const totals = counts.get(key) ?? { classesHeld: 0, classesAttended: 0 };
      totals.classesHeld++;
      if (entry.status === "PRESENT") totals.classesAttended++;
      counts.set(key, totals);
    }
  }
  return byOffering;
}

async function calculateCandidateResults(
  event: ExaminationEventRecord,
  scheme: ExaminationSchemeRecord,
  store: PlanningStore,
  markByKey: Map<string, ExaminationMarkRecord>,
  paperCandidates: Map<string, Set<string>>,
  teaching: ReturnType<typeof teachingCounts>,
  now: string,
) {
  const tenantId = event.tenantId;
  const [candidates, offerings, curriculumSubjects, catalogue] = await Promise.all([
    listAll(store, "examination_candidates", tenantId, { eventId: event.id, status: "ACTIVE" }),
    listAll(store, "subject_offerings", tenantId, { status: "ACTIVE" }),
    listAll(store, "curriculum_subjects", tenantId, { status: "ACTIVE" }),
    listAll(store, "subject_catalogue", tenantId, {}),
  ]);
  const offeringById = new Map(offerings.map((row) => [row.id, row]));
  const curriculumById = new Map(curriculumSubjects.map((row) => [row.id, row]));
  const codes = new Map(catalogue.map((row) => [row.id, catalogueCourseCode(row)]));
  const subjectNameById = new Map(catalogue.map((row) => [row.id, String(row.name ?? "Subject")]));
  const resultRows: ExaminationResultRecord[] = [];
  for (const candidateRow of candidates) {
    const candidate = fromDocument<Record<string, unknown>>(candidateRow);
    const subjectPapers = new Map<
      string,
      Array<{ paper: ExaminationPaperRecord; mark: ExaminationMarkRecord }>
    >();
    let rawMarksEarned = 0;
    let rawMarksMaximum = 0;
    for (const paper of event.papers) {
      if (!paperCandidates.get(paper.id)?.has(candidateRow.id)) continue;
      const mark = markByKey.get(`${paper.id}:${candidateRow.id}`);
      if (!mark)
        throw new ConflictError("a paper mark is missing; the result snapshot is incomplete");
      if (mark.status === "RECORDED") {
        rawMarksEarned += Number(mark.score ?? 0);
        rawMarksMaximum += paper.maximumMarks;
      } else if (mark.status === "ABSENT" && scheme.absentTreatment === "ZERO") {
        rawMarksMaximum += paper.maximumMarks;
      } else if (mark.status === "EXEMPT" && scheme.exemptTreatment === "ZERO") {
        rawMarksMaximum += paper.maximumMarks;
      }
      const rows = subjectPapers.get(paper.subjectOfferingId) ?? [];
      rows.push({ paper, mark });
      subjectPapers.set(paper.subjectOfferingId, rows);
    }
    const subjects = [...subjectPapers.entries()].map(([offeringId, papers]) => {
      const offering = offeringById.get(offeringId);
      const curriculum = offering
        ? curriculumById.get(String(offering.curriculumSubjectId ?? ""))
        : null;
      const subjectCatalogueId = String(curriculum?.subjectCatalogueId ?? "");
      const subjectName =
        subjectNameById.get(subjectCatalogueId) ?? String(offering?.subjectName ?? "Subject");
      const courseCode =
        String(curriculum?.localSubjectCode ?? "").trim() || codes.get(subjectCatalogueId);
      const credits =
        curriculum?.credits != null && Number.isFinite(Number(curriculum.credits))
          ? Number(curriculum?.credits)
          : undefined;
      const calculated = subjectResult(offeringId, subjectName, credits, papers, scheme);
      const counts = teaching
        .get(offeringId)
        ?.get(JSON.stringify([candidate.enrollmentId, candidate.studentId]));
      return {
        ...calculated,
        subject: {
          ...calculated.subject,
          ...counts,
          ...(courseCode ? { courseCode } : {}),
          ...(curriculum?.id ? { curriculumSubjectId: curriculum.id } : {}),
        },
      };
    });
    if (!subjects.length) continue;
    if (
      (scheme.scoringModel === "CREDITS" || scheme.resultAggregation === "CREDIT_WEIGHTED") &&
      subjects.some((item) => !(Number(item.subject.credits) > 0))
    )
      throw new ConflictError(
        "configure positive curriculum credits for every candidate subject before calculating results",
      );
    if (subjects.some((item) => item.gradePointMissing))
      throw new ConflictError("every grade band needs a grade point for credit-based results");
    const subjectRows = subjects.map((item) => item.subject);
    const withheld = subjectRows.some((subject) => subject.status === "WITHHELD");
    const subjectFailures =
      scheme.passRule === "EACH_COMPONENT" &&
      subjectRows.some((subject) => subject.status === "FAIL");
    const scoredSubjects = subjectRows.filter((subject) => subject.status !== "WITHHELD");
    const creditWeight = scoredSubjects.reduce(
      (sum, subject) => sum + Number(subject.credits ?? 0),
      0,
    );
    const overallPercentage = withheld
      ? undefined
      : scheme.resultAggregation === "TOTAL_MARKS"
        ? rawMarksMaximum > 0
          ? round(
              (rawMarksEarned / rawMarksMaximum) * 100,
              scheme.decimalPlaces,
              scheme.roundingMode,
            )
          : undefined
        : scheme.resultAggregation === "CREDIT_WEIGHTED"
          ? creditWeight > 0
            ? round(
                scoredSubjects.reduce(
                  (sum, subject) =>
                    sum + Number(subject.percentage ?? 0) * Number(subject.credits ?? 0),
                  0,
                ) / creditWeight,
                scheme.decimalPlaces,
                scheme.roundingMode,
              )
            : undefined
          : scoredSubjects.length > 0
            ? round(
                scoredSubjects.reduce((sum, subject) => sum + Number(subject.percentage ?? 0), 0) /
                  scoredSubjects.length,
                scheme.decimalPlaces,
                scheme.roundingMode,
              )
            : undefined;
    const gpa =
      scheme.scoringModel === "CREDITS" && !withheld && creditWeight > 0
        ? round(
            scoredSubjects.reduce(
              (sum, subject) =>
                sum + Number(subject.gradePoint ?? 0) * Number(subject.credits ?? 0),
              0,
            ) / creditWeight,
            scheme.decimalPlaces,
            scheme.roundingMode,
          )
        : undefined;
    const overallGrade =
      overallPercentage === undefined ? undefined : gradeFor(overallPercentage, scheme);
    const status: ExaminationResultStatus = withheld
      ? "WITHHELD"
      : subjectFailures ||
          overallPercentage === undefined ||
          overallPercentage < scheme.overallPassPercentage
        ? "FAIL"
        : "PASS";
    resultRows.push({
      id: `exam_result_${event.id}_${candidateRow.id}`,
      tenantId,
      eventId: event.id,
      runId: "",
      resultVersion: 0,
      candidateId: candidateRow.id,
      studentId: String(candidate.studentId),
      ...(typeof candidate.programId === "string" ? { programId: candidate.programId } : {}),
      studentName: String(candidate.studentName),
      admissionNumber: String(candidate.admissionNumber),
      registrationNumber: String(candidate.registrationNumber),
      ...(typeof candidate.rollNumber === "string" ? { rollNumber: candidate.rollNumber } : {}),
      ...(event.attendanceFrom && event.attendanceTo
        ? { attendanceFrom: event.attendanceFrom, attendanceTo: event.attendanceTo }
        : {}),
      subjects: subjectRows,
      ...(overallPercentage === undefined ? {} : { percentage: overallPercentage }),
      ...(overallGrade ? { grade: overallGrade.code } : {}),
      ...(gpa === undefined ? {} : { gradePointAverage: gpa }),
      status,
      calculatedAt: now,
    });
  }
  return resultRows;
}

function pageResult(
  items: ExaminationResultRecord[],
  page: number,
  pageSize: number,
  total: number,
) {
  return { items, page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function getExaminationResultsWorkspace(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationResultsDependencies = {},
): Promise<ExaminationResultsWorkspace> {
  requireResultsRead(context);
  const input = object(value);
  const eventId = requiredText(input.eventId, "eventId");
  const page = pageValue(input.page, "page", 1, 1_000_000);
  const pageSize = pageValue(input.pageSize, "pageSize", 50, 100);
  const search = typeof input.search === "string" ? input.search.trim() : "";
  const status = typeof input.status === "string" ? input.status : "";
  if (status && !["PASS", "FAIL", "WITHHELD"].some((item) => item === status))
    throw new ValidationError([{ field: "status", message: "select a valid result status" }]);
  const store = dependencies.store ?? planningStore();
  const event = await loadEvent(eventId, context, store);
  const run = await latestRun(store, tenant(context), eventId);
  const canReadWorkflow = canReadUnpublishedResults(context);
  const canReadResults = Boolean(run && (canReadWorkflow || run.status === "PUBLISHED"));
  const emptyPage = { items: [] as PlanningDocument[], total: 0 };
  const [approvals, rows, corrections] = await Promise.all([
    run && canReadWorkflow
      ? store.listPage(
          "examination_approvals",
          tenant(context),
          { eventId, resultVersion: run.resultVersion },
          {
            skip: 0,
            limit: 100,
            sort: { sequence: 1 },
          },
        )
      : Promise.resolve(emptyPage),
    run && canReadResults
      ? store.listPage(
          "examination_results",
          tenant(context),
          {
            eventId,
            resultVersion: run.resultVersion,
            ...(status ? { status } : {}),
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
          },
          {
            skip: (page - 1) * pageSize,
            limit: pageSize,
            sort: { studentName: 1, admissionNumber: 1 },
          },
        )
      : Promise.resolve(emptyPage),
    canReadWorkflow
      ? store.listPage(
          "examination_correction_cases",
          tenant(context),
          { eventId },
          {
            skip: 0,
            limit: 100,
            sort: { requestedAt: -1 },
          },
        )
      : Promise.resolve(emptyPage),
  ]);
  const approvalRows = canReadWorkflow
    ? approvals.items.map((row) => fromDocument<ExaminationApprovalRecord>(row))
    : [];
  const pendingApproval = approvalRows.find((row) => row.status === "PENDING");
  const runActors = new Set([
    run?.calculatedBy,
    ...approvalRows.filter((item) => item.status === "APPROVED").map((item) => item.actorId),
  ]);
  const canApprove = Boolean(
    run &&
      run.status === "APPROVAL_PENDING" &&
      pendingApproval &&
      roleAllowed(context, pendingApproval.role) &&
      hasPermission(context, "academics.marks.approve") &&
      !runActors.has(actor(context)),
  );
  const lastRole = run?.approvalRoles.at(-1);
  const canPublish = Boolean(
    run &&
      run.status === "APPROVED" &&
      lastRole &&
      roleAllowed(context, lastRole) &&
      hasPermission(context, "academics.marks.approve") &&
      !runActors.has(actor(context)),
  );
  const activeCorrection = corrections.items.some((row) =>
    ["REQUESTED", "APPROVED", "APPLYING"].includes(String(row.status)),
  );
  const appliedCorrections =
    run?.publishedAt && canReadWorkflow
      ? await store.listPage(
          "examination_correction_cases",
          tenant(context),
          { eventId, status: "APPLIED" },
          { skip: 0, limit: 100, sort: { appliedAt: -1 } },
        )
      : emptyPage;
  const correctionReady = Boolean(
    run?.publishedAt &&
      appliedCorrections.items.some((row) => String(row.appliedAt ?? "") > run.publishedAt!),
  );
  const canCalculate = Boolean(
    hasPermission(context, "academics.examination.manage") &&
      (event.status === "EVALUATION_PENDING" ||
        (event.status === "RESULTS_PUBLISHED" && correctionReady)) &&
      !activeCorrection &&
      (!run || ["FAILED", "RETURNED", "PUBLISHED"].includes(run.status)),
  );
  return {
    eventId,
    eventStatus: event.status,
    run: canReadResults ? run : null,
    approvals: approvalRows,
    results: pageResult(
      !canReadResults || (run && ["FAILED", "CALCULATING"].includes(run.status))
        ? []
        : await enrichAcademicResults(
            store,
            tenant(context),
            event.campusId,
            rows.items.map((row) => fromDocument<ExaminationResultRecord>(row)),
            run ? [run] : [],
          ),
      page,
      pageSize,
      !canReadResults || (run && ["FAILED", "CALCULATING"].includes(run.status)) ? 0 : rows.total,
    ),
    corrections: canReadWorkflow
      ? corrections.items.map((row) => fromDocument<ExaminationCorrectionCaseRecord>(row))
      : [],
    canCalculate,
    canApprove,
    canPublish,
    canRequestCorrection: Boolean(
      event.status === "RESULTS_PUBLISHED" &&
        (hasPermission(context, "academics.marks.approve") ||
          hasPermission(context, "academics.examination.manage")),
    ),
  };
}

export async function getExaminationResultRunHistory(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationResultsDependencies = {},
) {
  requireResultsRead(context);
  if (!canReadUnpublishedResults(context))
    throw new ForbiddenError("permission to review examination result history is required");
  const input = object(value);
  const eventId = requiredText(input.eventId, "eventId");
  const page = pageValue(input.page, "page", 1, 1_000_000);
  const pageSize = pageValue(input.pageSize, "pageSize", 50, 100);
  const store = dependencies.store ?? planningStore();
  await loadEvent(eventId, context, store);
  const resultPage = await store.listPage(
    "examination_result_runs",
    tenant(context),
    { eventId },
    {
      skip: (page - 1) * pageSize,
      limit: pageSize,
      sort: { resultVersion: -1 },
    },
  );
  return {
    items: resultPage.items.map((row) => fromDocument<ExaminationResultRunRecord>(row)),
    page,
    pageSize,
    total: resultPage.total,
    totalPages: Math.max(1, Math.ceil(resultPage.total / pageSize)),
  };
}

export async function calculateExaminationResults(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationResultsDependencies = {},
) {
  requireCalculate(context);
  const input = object(value);
  const eventId = requiredText(input.eventId, "eventId");
  const store = dependencies.store ?? planningStore();
  const event = await loadEvent(eventId, context, store);
  if (!["EVALUATION_PENDING", "RESULTS_PUBLISHED"].includes(event.status))
    throw new ConflictError("results can be calculated only after examination conduct is complete");
  if (!event.examinationSchemeId)
    throw new ConflictError("assign an examination result scheme first");
  const schemeDocument = await store.get(
    "examination_schemes",
    tenant(context),
    event.examinationSchemeId,
  );
  if (!schemeDocument) throw new ConflictError("the examination scheme was not found");
  const scheme = fromDocument<ExaminationSchemeRecord>(schemeDocument);
  scheme.absentTreatment ??= "WITHHOLD";
  scheme.exemptTreatment ??= "WITHHOLD";
  scheme.resultAggregation ??=
    scheme.scoringModel === "CREDITS" ? "CREDIT_WEIGHTED" : "EQUAL_SUBJECT";
  if (scheme.status === "DRAFT")
    throw new ConflictError("activate the examination scheme before calculating results");
  if (scheme.campusId !== event.campusId || scheme.academicYearId !== event.academicYearId)
    throw new ConflictError(
      "the examination scheme does not match the event campus and academic year",
    );
  const tenantId = tenant(context);
  const latest = await latestRun(store, tenantId, eventId);
  if (latest && !["FAILED", "RETURNED", "PUBLISHED"].includes(latest.status))
    throw new ConflictError(
      "finish or return the current result approval run before recalculating",
    );
  if (event.status === "RESULTS_PUBLISHED") {
    const correctionCaseId = requiredText(input.correctionCaseId, "correctionCaseId");
    const appliedCases = await store.listPage(
      "examination_correction_cases",
      tenantId,
      { eventId, status: "APPLIED" },
      { skip: 0, limit: 1000, sort: { appliedAt: -1 } },
    );
    const correction = appliedCases.items.find((item) => item.id === correctionCaseId);
    if (
      !latest?.publishedAt ||
      !correction ||
      String(correction.appliedAt ?? "") <= latest.publishedAt ||
      correction.status !== "APPLIED"
    )
      throw new ConflictError(
        "published results can be recalculated only after an approved mark correction",
      );
  }
  if (event.papers.length === 0) throw new ConflictError("the event has no papers to calculate");
  const missingRequiredComponents = scheme.components.filter(
    (component) =>
      component.mandatory !== false &&
      !event.papers.some(
        (paper) => paper.schemeComponentId === component.id && paper.maximumMarks > 0,
      ),
  );
  if (missingRequiredComponents.length) {
    const names = missingRequiredComponents.map((component) => component.name || component.code);
    throw new ConflictError(
      `Schedule at least one paper for each missing required result component: ${names.join(", ")}.`,
    );
  }
  for (const id of new Set(event.papers.map((paper) => paper.subjectOfferingId))) {
    const missing = scheme.components.find(
      (component) =>
        component.mandatory !== false &&
        !event.papers.some(
          (paper) => paper.subjectOfferingId === id && paper.schemeComponentId === component.id,
        ),
    );
    if (missing)
      throw new ConflictError(
        "Every subject needs a paper for " + missing.name + " before results can be calculated.",
      );
  }
  const paperCandidates = new Map<string, Set<string>>();
  const sourceVersions: ExaminationResultRunRecord["sourceMarkVersions"] = [];
  const markByKey = new Map<string, ExaminationMarkRecord>();
  const canonicalSources: string[] = [
    `scheme:${scheme.id}:${scheme.version}:${scheme.resultAggregation}:${scheme.absentTreatment}:${scheme.exemptTreatment}:${scheme.passRule}:${scheme.overallPassPercentage}:${scheme.decimalPlaces}:${scheme.roundingMode}`,
  ];
  // Resolve descriptive labels only for a failed check. Successful calculations
  // do not need a second lookup of the curriculum or the class directory.
  const paperError = async (paper: ExaminationPaperRecord, message: string) => {
    const scopes = await loadExaminationPaperScopeLabels(store, tenantId, [
      paper.subjectOfferingId,
    ]);
    const scope = scopes.get(paper.subjectOfferingId);
    const component = scheme.components.find((item) => item.id === paper.schemeComponentId);
    const subject =
      scope?.subjectName || paper.subjectName || "Paper " + (event.papers.indexOf(paper) + 1);
    const label = [subject, scope?.className, scope?.sectionName, component?.name]
      .filter(Boolean)
      .join(" · ");
    return new ConflictError(label + " — " + message);
  };
  for (const paper of event.papers) {
    const eligible = await paperCandidateIds(store, tenantId, eventId, paper, {
      campusId: event.campusId,
      academicYearId: event.academicYearId,
    });
    paperCandidates.set(paper.id, new Set(eligible.candidateIds));
    if (eligible.candidateCount === 0)
      throw await paperError(
        paper,
        "No eligible candidates. Check the frozen roster and class assignment.",
      );
    const attendance = await listAll(store, "examination_attendance", tenantId, {
      eventId,
      paperId: paper.id,
    });
    const attendanceByCandidate = new Map(
      attendance.map((row) => [String(row.candidateId), String(row.status)]),
    );
    const attendanceIds = new Set(attendanceByCandidate.keys());
    const missingAttendance = eligible.candidateIds.filter((id) => !attendanceIds.has(id));
    if (missingAttendance.length)
      throw await paperError(
        paper,
        "Record attendance for " +
          missingAttendance.length +
          (missingAttendance.length === 1 ? " remaining candidate." : " remaining candidates."),
      );
    const markRows = await listAll(store, "examination_marks", tenantId, {
      eventId,
      paperId: paper.id,
    });
    const markByCandidate = new Map(
      markRows.map((row) => [String(row.candidateId), fromDocument<ExaminationMarkRecord>(row)]),
    );
    const missingMarks = eligible.candidateIds.filter((id) => !markByCandidate.has(id)).length;
    if (missingMarks)
      throw await paperError(
        paper,
        "Complete the marks register for " +
          missingMarks +
          (missingMarks === 1 ? " remaining candidate." : " remaining candidates.") +
          " Blank marks are never treated as zero.",
      );
    for (const candidateId of eligible.candidateIds) {
      const mark = markByCandidate.get(candidateId)!;
      if (!["RECORDED", "ABSENT", "EXEMPT", "WITHHELD"].includes(mark.status))
        throw await paperError(
          paper,
          "Resolve the pending mark status before calculating results.",
        );
      const attendanceStatus = attendanceByCandidate.get(candidateId);
      const compatible =
        (attendanceStatus === "ABSENT" && mark.status === "ABSENT") ||
        (attendanceStatus === "EXEMPT" && mark.status === "EXEMPT") ||
        ((attendanceStatus === "MALPRACTICE" || attendanceStatus === "INTERRUPTED") &&
          mark.status === "WITHHELD") ||
        ((attendanceStatus === "PRESENT" || attendanceStatus === "LATE") &&
          mark.status !== "ABSENT");
      if (!compatible)
        throw await paperError(
          paper,
          "Attendance and marks disagree. Review the attendance and marks registers.",
        );
      markByKey.set(`${paper.id}:${candidateId}`, mark);
      canonicalSources.push(
        `${paper.id}:${candidateId}:${mark.version}:${mark.status}:${mark.score ?? ""}`,
      );
    }
    const sheetDocument = await store.get(
      "examination_mark_sheets",
      tenantId,
      `exam_mark_sheet_${event.id}_${paper.id}`,
    );
    if (!sheetDocument)
      throw await paperError(paper, "Create the marks register before calculating results.");
    const sheetStatus = String(sheetDocument.status);
    if (scheme.moderationRequired && sheetStatus !== "APPROVED")
      throw await paperError(paper, "Moderate the marks before calculating results.");
    if (!scheme.moderationRequired && !["APPROVED", "SUBMITTED"].includes(sheetStatus))
      throw await paperError(paper, "Submit the marks before calculating results.");
    canonicalSources.push(
      `paper:${paper.id}:${paper.schemeComponentId}:${paper.maximumMarks}:${paper.passingMarks}:sheet:${sheetDocument.version}:${sheetStatus}:eligible:${[...eligible.candidateIds].sort().join(",")}`,
    );
    sourceVersions.push({
      paperId: paper.id,
      sheetVersion: Number(sheetDocument.version),
      markCount: eligible.candidateCount,
    });
  }
  const now = (dependencies.now ?? (() => new Date()))().toISOString();
  let teaching: ReturnType<typeof teachingCounts> = new Map();
  if (event.attendanceFrom && event.attendanceTo) {
    if (event.attendanceTo > institutionDate(new Date(now)))
      throw new ConflictError("The teaching attendance period has not ended yet.");
    const sessions = await listAll(store, "attendance_sessions", tenantId, {
      campusId: event.campusId,
      academicYearId: event.academicYearId,
      status: "SUBMITTED",
      subjectOfferingId: { $in: [...new Set(event.papers.map((p) => p.subjectOfferingId))] },
      date: { $gte: event.attendanceFrom, $lte: event.attendanceTo },
    });
    teaching = teachingCounts(sessions, event.attendanceFrom, event.attendanceTo);
    canonicalSources.push(
      JSON.stringify([
        event.attendanceFrom,
        event.attendanceTo,
        sessions.map((s) => [s.id, s.version]),
      ]),
    );
  }
  const hash = await sourceHash(canonicalSources.sort().join("|"));
  if (latest?.resultHash === hash && latest?.status === "PUBLISHED")
    throw new ConflictError("these marks are already published as the latest result version");
  const nextVersion = (latest?.resultVersion ?? 0) + 1;
  const id = runId(eventId, nextVersion);
  const run: ExaminationResultRunRecord = {
    id,
    tenantId,
    eventId,
    campusId: event.campusId,
    academicYearId: event.academicYearId,
    resultVersion: nextVersion,
    schemeId: scheme.id,
    schemeVersion: scheme.version,
    status: "CALCULATING",
    candidateCount: 0,
    passedCount: 0,
    failedCount: 0,
    withheldCount: 0,
    decimalPlaces: scheme.decimalPlaces,
    roundingMode: scheme.roundingMode,
    resultHash: hash,
    sourceMarkVersions: sourceVersions,
    approvalRoles: scheme.approvalRoles,
    calculatedBy: actor(context),
    calculatedAt: now,
    ...(latest?.status === "PUBLISHED" &&
    typeof input.correctionCaseId === "string" &&
    input.correctionCaseId.trim()
      ? { correctionCaseId: input.correctionCaseId.trim() }
      : {}),
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  const rows = await calculateCandidateResults(
    event,
    scheme,
    store,
    markByKey,
    paperCandidates,
    teaching,
    now,
  );
  const finalRows = rows.map((row) => ({
    ...row,
    id: `exam_result_${id}_${row.candidateId}`,
    runId: id,
    resultVersion: nextVersion,
  }));
  const counts = {
    PASS: finalRows.filter((row) => row.status === "PASS").length,
    FAIL: finalRows.filter((row) => row.status === "FAIL").length,
    WITHHELD: finalRows.filter((row) => row.status === "WITHHELD").length,
  };
  const finalRun = {
    ...run,
    candidateCount: finalRows.length,
    passedCount: counts.PASS,
    failedCount: counts.FAIL,
    withheldCount: counts.WITHHELD,
  };
  await store.insert("examination_result_runs", tenantId, { ...finalRun, _id: id });
  try {
    for (let offset = 0; offset < finalRows.length; offset += 500)
      await store.insertMany(
        "examination_results",
        tenantId,
        finalRows
          .slice(offset, offset + 500)
          .map((row) => ({ ...row, _id: `${id}_${row.candidateId}` })),
      );
    const approvals: ExaminationApprovalRecord[] = scheme.approvalRoles.map((role, index) => ({
      id: `exam_approval_${eventId}_${nextVersion}_${index + 1}`,
      tenantId,
      eventId,
      runId: id,
      resultVersion: nextVersion,
      sequence: index + 1,
      role,
      status: "PENDING",
      version: 1,
      createdAt: now,
      updatedAt: now,
    }));
    await store.insertMany(
      "examination_approvals",
      tenantId,
      approvals.map((row) => ({ ...row, _id: row.id })),
    );
    const readyRun = {
      ...finalRun,
      status: "APPROVAL_PENDING" as const,
      version: 2,
      updatedAt: (dependencies.now ?? (() => new Date()))().toISOString(),
    };
    const savedRun = await store.replace("examination_result_runs", tenantId, id, 1, {
      ...readyRun,
      _id: id,
    });
    if (!savedRun)
      throw new ConflictError("result run changed while it was being prepared for approval");
    return fromDocument<ExaminationResultRunRecord>(savedRun);
  } catch (error) {
    const currentRun = await store.get("examination_result_runs", tenantId, id);
    if (currentRun)
      await store.replace("examination_result_runs", tenantId, id, Number(currentRun.version), {
        ...finalRun,
        _id: id,
        status: "FAILED",
        version: Number(currentRun.version) + 1,
        reason: error instanceof Error ? error.message.slice(0, 500) : "result persistence failed",
        updatedAt: (dependencies.now ?? (() => new Date()))().toISOString(),
      });
    throw error;
  }
}

async function updateEventStatus(
  event: ExaminationEventRecord,
  status: ExaminationEventStatus,
  action: string,
  context: RequestContext,
  store: PlanningStore,
  now: string,
) {
  const repository = new PlanningExaminationRepository(store);
  const updated = {
    ...event,
    status,
    version: event.version + 1,
    updatedBy: actor(context),
    updatedAt: now,
    history: [
      ...event.history,
      {
        version: event.version + 1,
        action,
        fromStatus: event.status,
        toStatus: status,
        reason: "Examination result workflow",
        actorId: actor(context),
        occurredAt: now,
      },
    ],
  };
  await repository.save(updated, event.version);
}

export async function approveExaminationResults(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationResultsDependencies = {},
) {
  requireApproval(context);
  const input = object(value);
  const eventId = requiredText(input.eventId, "eventId");
  const resultVersion = Number(input.resultVersion);
  const expectedVersion = Number(input.expectedVersion);
  const decision = input.decision;
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (
    !Number.isInteger(resultVersion) ||
    resultVersion < 1 ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  )
    throw new ValidationError([
      { field: "expectedVersion", message: "result version and expected version are required" },
    ]);
  if (decision !== "APPROVE" && decision !== "RETURN")
    throw new ValidationError([
      { field: "decision", message: "decision must be APPROVE or RETURN" },
    ]);
  if (decision === "RETURN" && !reason)
    throw new ValidationError([{ field: "reason", message: "a return reason is required" }]);
  const store = dependencies.store ?? planningStore();
  const tenantId = tenant(context);
  const event = await loadEvent(eventId, context, store);
  const runDocument = await store.get(
    "examination_result_runs",
    tenantId,
    runId(eventId, resultVersion),
  );
  if (!runDocument) throw new NotFoundError("result calculation was not found");
  const run = fromDocument<ExaminationResultRunRecord>(runDocument);
  if (run.version !== expectedVersion || run.status !== "APPROVAL_PENDING")
    throw new ConflictError("result version changed or is no longer awaiting approval");
  const approvals = (
    await store.listPage(
      "examination_approvals",
      tenantId,
      { eventId, resultVersion },
      {
        skip: 0,
        limit: 100,
        sort: { sequence: 1 },
      },
    )
  ).items.map((row) => fromDocument<ExaminationApprovalRecord>(row));
  const next = approvals.find((row) => row.status === "PENDING");
  if (!next || !roleAllowed(context, next.role))
    throw new ForbiddenError("this account is not the next configured result approver");
  const approverIds = approvals
    .filter((row) => row.status === "APPROVED")
    .map((row) => row.actorId);
  if (run.calculatedBy === actor(context) || approverIds.includes(actor(context)))
    throw new ForbiddenError(
      "the result calculator and prior approvers must not approve this step",
    );
  const now = (dependencies.now ?? (() => new Date()))().toISOString();
  const status = decision === "APPROVE" ? "APPROVED" : "RETURNED";
  const updatedApproval: ExaminationApprovalRecord = {
    ...next,
    status,
    actorId: actor(context),
    actedAt: now,
    ...(reason ? { reason } : {}),
    version: next.version + 1,
    updatedAt: now,
  };
  const savedApproval = await store.replace(
    "examination_approvals",
    tenantId,
    next.id,
    next.version,
    {
      ...updatedApproval,
      _id: next.id,
    },
  );
  if (!savedApproval) throw new ConflictError("approval step changed; reload and retry");
  const finalApproval =
    decision === "APPROVE" && approvals.filter((row) => row.status === "PENDING").length === 1;
  const nextStatus =
    decision === "RETURN" ? "RETURNED" : finalApproval ? "APPROVED" : "APPROVAL_PENDING";
  const updatedRun = {
    ...run,
    status: nextStatus,
    ...(finalApproval ? { approvedAt: now } : {}),
    ...(reason ? { reason } : {}),
    version: run.version + 1,
    updatedAt: now,
  };
  const savedRun = await store.replace("examination_result_runs", tenantId, run.id, run.version, {
    ...updatedRun,
    _id: run.id,
  });
  if (!savedRun) throw new ConflictError("result run changed while the approval was saved");
  if (decision === "RETURN") {
    const sheets = await listAll(store, "examination_mark_sheets", tenantId, { eventId });
    for (const row of sheets) {
      if (row.status !== "APPROVED") continue;
      const version = Number(row.version);
      const history = Array.isArray(row.history) ? row.history : [];
      await store.replace("examination_mark_sheets", tenantId, row.id, version, {
        ...row,
        _id: row.id,
        status: "RETURNED",
        version: version + 1,
        reviewedBy: actor(context),
        reviewedAt: now,
        reviewReason: reason,
        updatedBy: actor(context),
        updatedAt: now,
        history: [
          ...history,
          {
            version: version + 1,
            action: "RETURNED",
            actorId: actor(context),
            occurredAt: now,
            reason,
          },
        ],
      });
    }
    if (event.status !== "EVALUATION_PENDING")
      await updateEventStatus(
        event,
        "EVALUATION_PENDING",
        "RESULTS_RETURNED_FOR_CORRECTION",
        context,
        store,
        now,
      );
  }
  if (finalApproval)
    await updateEventStatus(event, "RESULTS_APPROVED", "RESULTS_APPROVED", context, store, now);
  return fromDocument<ExaminationResultRunRecord>(savedRun);
}

export async function publishExaminationResults(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationResultsDependencies = {},
) {
  requireApproval(context);
  const input = object(value);
  const eventId = requiredText(input.eventId, "eventId");
  const resultVersion = Number(input.resultVersion);
  const expectedVersion = Number(input.expectedVersion);
  if (
    !Number.isInteger(resultVersion) ||
    resultVersion < 1 ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  )
    throw new ValidationError([
      { field: "expectedVersion", message: "result version and expected version are required" },
    ]);
  const store = dependencies.store ?? planningStore();
  const tenantId = tenant(context);
  const event = await loadEvent(eventId, context, store);
  if (!["EVALUATION_PENDING", "RESULTS_APPROVED", "RESULTS_PUBLISHED"].includes(event.status))
    throw new ConflictError("the examination is not ready to publish results");
  const id = runId(eventId, resultVersion);
  const document = await store.get("examination_result_runs", tenantId, id);
  if (!document) throw new NotFoundError("result calculation was not found");
  const run = fromDocument<ExaminationResultRunRecord>(document);
  if (run.version !== expectedVersion || run.status !== "APPROVED")
    throw new ConflictError("the result version must be fully approved before publication");
  const approvals = (
    await store.listPage(
      "examination_approvals",
      tenantId,
      { eventId, resultVersion },
      {
        skip: 0,
        limit: 100,
        sort: { sequence: 1 },
      },
    )
  ).items.map((row) => fromDocument<ExaminationApprovalRecord>(row));
  if (
    approvals.length !== run.approvalRoles.length ||
    approvals.some((row) => row.status !== "APPROVED")
  )
    throw new ConflictError("every configured approval step must be complete before publication");
  const lastRole = run.approvalRoles.at(-1);
  if (!lastRole || !roleAllowed(context, lastRole))
    throw new ForbiddenError("only the final configured result approver may publish this version");
  if ([run.calculatedBy, ...approvals.map((row) => row.actorId)].includes(actor(context)))
    throw new ForbiddenError(
      "the calculator and approvers cannot publish their own result version",
    );
  const now = (dependencies.now ?? (() => new Date()))().toISOString();
  const updated = {
    ...run,
    status: "PUBLISHED" as const,
    publishedBy: actor(context),
    publishedAt: now,
    version: run.version + 1,
    updatedAt: now,
  };
  const saved = await store.replace("examination_result_runs", tenantId, run.id, run.version, {
    ...updated,
    _id: run.id,
  });
  if (!saved) throw new ConflictError("result run changed while publication was being saved");
  await updateEventStatus(event, "RESULTS_PUBLISHED", "RESULTS_PUBLISHED", context, store, now);
  return fromDocument<ExaminationResultRunRecord>(saved);
}

export async function openExaminationCorrection(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationResultsDependencies = {},
) {
  if (
    !hasPermission(context, "academics.examination.manage") &&
    !hasPermission(context, "academics.marks.approve")
  )
    throw new ForbiddenError("permission to manage examination result corrections is required");
  const input = object(value);
  const eventId = requiredText(input.eventId, "eventId");
  const candidateId = requiredText(input.candidateId, "candidateId");
  const paperId = requiredText(input.paperId, "paperId");
  const reason = requiredText(input.reason, "reason");
  if (reason.length > 500)
    throw new ValidationError([
      { field: "reason", message: "reason must be at most 500 characters" },
    ]);
  const store = dependencies.store ?? planningStore();
  const event = await loadEvent(eventId, context, store);
  if (event.status !== "RESULTS_PUBLISHED")
    throw new ConflictError("correction cases can be opened only after results are published");
  const publishedRun = await latestRun(store, tenant(context), eventId);
  if (!publishedRun || publishedRun.status !== "PUBLISHED")
    throw new ConflictError("the latest result version is not published");
  const publishedResult = (
    await store.listPage(
      "examination_results",
      tenant(context),
      { eventId, runId: publishedRun.id, candidateId },
      { skip: 0, limit: 1 },
    )
  ).items[0];
  if (!publishedResult || Number(publishedResult.resultVersion) !== publishedRun.resultVersion)
    throw new ConflictError("the candidate is not included in the published result version");
  const paper = event.papers.find((row) => row.id === paperId);
  if (!paper) throw new NotFoundError("examination paper was not found");
  const markDocument = await store.get(
    "examination_marks",
    tenant(context),
    `exam_mark_${eventId}_${paperId}_${candidateId}`,
  );
  if (!markDocument) throw new NotFoundError("published mark row was not found");
  const mark = fromDocument<ExaminationMarkRecord>(markDocument);
  const markSheet = await store.get(
    "examination_mark_sheets",
    tenant(context),
    `exam_mark_sheet_${eventId}_${paperId}`,
  );
  if (!markSheet || markSheet.status !== "APPROVED")
    throw new ConflictError(
      "the paper's approved marks sheet is unavailable for a correction request",
    );
  const outstanding = await store.listPage(
    "examination_correction_cases",
    tenant(context),
    {
      eventId,
      markId: mark.id,
      status: { $in: ["REQUESTED", "APPROVED", "APPLYING"] },
    },
    { skip: 0, limit: 1, sort: { createdAt: -1 } },
  );
  if (outstanding.total)
    throw new ConflictError("an open correction case already exists for this mark");
  const candidateDocument = await store.get("examination_candidates", tenant(context), candidateId);
  if (!candidateDocument) throw new NotFoundError("examination candidate was not found");
  const candidate = fromDocument<Record<string, unknown>>(candidateDocument);
  const eligible = await paperCandidateIds(store, tenant(context), eventId, paper, {
    campusId: event.campusId,
    academicYearId: event.academicYearId,
  });
  if (!eligible.candidateIds.includes(candidateId))
    throw new ConflictError("the candidate is not registered for this paper");
  const now = (dependencies.now ?? (() => new Date()))().toISOString();
  const id = `exam_correction_${crypto.randomUUID()}`;
  const correction: ExaminationCorrectionCaseRecord = {
    id,
    tenantId: tenant(context),
    eventId,
    campusId: event.campusId,
    candidateId,
    studentId: String(candidate.studentId),
    studentName: String(candidate.studentName),
    admissionNumber: String(candidate.admissionNumber),
    paperId,
    markId: mark.id,
    markSheetId: String(markSheet.id),
    requestedBy: actor(context),
    requestedAt: now,
    reason,
    status: "REQUESTED",
    markVersionBefore: mark.version,
    markSheetVersionBefore: Number(markSheet.version),
    history: [{ action: "REQUESTED", actorId: actor(context), occurredAt: now, reason }],
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  return fromDocument<ExaminationCorrectionCaseRecord>(
    await store.insert("examination_correction_cases", tenant(context), {
      ...correction,
      _id: id,
    }),
  );
}

export async function decideExaminationCorrection(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationResultsDependencies = {},
) {
  requireApproval(context);
  const input = object(value);
  const caseId = requiredText(input.caseId, "caseId");
  const expectedVersion = Number(input.expectedVersion);
  const decision = input.decision;
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1)
    throw new ValidationError([
      { field: "expectedVersion", message: "expectedVersion is required" },
    ]);
  if (decision !== "APPROVE" && decision !== "REJECT")
    throw new ValidationError([
      { field: "decision", message: "decision must be APPROVE or REJECT" },
    ]);
  if (decision === "REJECT" && !reason)
    throw new ValidationError([
      { field: "reason", message: "a reason is required to reject a correction" },
    ]);
  const store = dependencies.store ?? planningStore();
  const document = await store.get("examination_correction_cases", tenant(context), caseId);
  if (!document) throw new NotFoundError("correction case was not found");
  const current = fromDocument<ExaminationCorrectionCaseRecord>(document);
  await loadEvent(current.eventId, context, store);
  if (current.version !== expectedVersion || current.status !== "REQUESTED")
    throw new ConflictError("correction case changed or is no longer awaiting review");
  if (current.requestedBy === actor(context))
    throw new ForbiddenError("the person requesting a correction cannot approve it");
  const now = (dependencies.now ?? (() => new Date()))().toISOString();
  const updated: ExaminationCorrectionCaseRecord = {
    ...current,
    status: decision === "APPROVE" ? "APPROVED" : "REJECTED",
    decidedBy: actor(context),
    decidedAt: now,
    ...(reason ? { decisionReason: reason } : {}),
    version: current.version + 1,
    updatedAt: now,
    history: [
      ...current.history,
      {
        action: decision === "APPROVE" ? "APPROVED" : "REJECTED",
        actorId: actor(context),
        occurredAt: now,
        ...(reason ? { reason } : {}),
      },
    ],
  };
  const saved = await store.replace(
    "examination_correction_cases",
    tenant(context),
    caseId,
    current.version,
    {
      ...updated,
      _id: caseId,
    },
  );
  if (!saved) throw new ConflictError("correction case changed while it was being reviewed");
  return fromDocument<ExaminationCorrectionCaseRecord>(saved);
}

export async function applyExaminationCorrection(
  value: unknown,
  context: RequestContext,
  dependencies: ExaminationResultsDependencies = {},
) {
  if (
    !hasPermission(context, "academics.examination.evaluate") &&
    !hasPermission(context, "academics.examination.manage")
  )
    throw new ForbiddenError("permission to evaluate examination marks is required");
  const input = object(value);
  const caseId = requiredText(input.caseId, "caseId");
  const expectedVersion = Number(input.expectedVersion);
  const markVersion = Number(input.markVersion);
  const status = input.status;
  const reason = requiredText(input.reason, "reason");
  if (
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1 ||
    !Number.isInteger(markVersion) ||
    markVersion < 1
  )
    throw new ValidationError([
      { field: "expectedVersion", message: "case and mark versions are required" },
    ]);
  if (!["RECORDED", "ABSENT", "EXEMPT", "WITHHELD"].includes(String(status)))
    throw new ValidationError([{ field: "status", message: "select a valid marks status" }]);
  const store = dependencies.store ?? planningStore();
  const caseDocument = await store.get("examination_correction_cases", tenant(context), caseId);
  if (!caseDocument) throw new NotFoundError("correction case was not found");
  const correction = fromDocument<ExaminationCorrectionCaseRecord>(caseDocument);
  const event = await loadEvent(correction.eventId, context, store);
  if (event.status !== "RESULTS_PUBLISHED")
    throw new ConflictError(
      "corrections can be applied only while a published result version is current",
    );
  if (correction.status === "APPLIED") return correction;
  if (
    !["APPROVED", "APPLYING"].includes(correction.status) ||
    correction.version !== expectedVersion
  )
    throw new ConflictError("only an approved current correction case can be applied");
  const paper = event.papers.find((row) => row.id === correction.paperId);
  if (!paper) throw new NotFoundError("examination paper was not found");
  const markDocument = await store.get("examination_marks", tenant(context), correction.markId);
  if (!markDocument) throw new NotFoundError("mark row was not found");
  const current = fromDocument<ExaminationMarkRecord>(markDocument);
  if (!manager(context)) {
    if (!hasPermission(context, "academics.examination.evaluate"))
      throw new ForbiddenError("permission academics.examination.evaluate is required");
    const references = dependencies.references ?? planningReferenceReader();
    const principalId = context.authContext?.user?.id;
    const employee = principalId
      ? await references.getEmployeeByPrincipal(tenant(context), principalId)
      : null;
    const logistics = await store.get(
      "examination_logistics",
      tenant(context),
      `exam_logistics_${event.id}_${paper.id}`,
    );
    if (
      !employee ||
      !Array.isArray(logistics?.evaluatorEmployeeIds) ||
      !logistics.evaluatorEmployeeIds.includes(employee.id)
    )
      throw new ForbiddenError(
        "only the assigned evaluator for this paper can apply the approved correction",
      );
  }
  const eligible = await paperCandidateIds(store, tenant(context), event.id, paper, {
    campusId: event.campusId,
    academicYearId: event.academicYearId,
  });
  if (!eligible.candidateIds.includes(correction.candidateId))
    throw new ConflictError("the candidate is no longer registered for this paper");
  if (correction.markVersionBefore !== markVersion)
    throw new ConflictError("the correction request no longer matches the original mark version");
  const score = status === "RECORDED" ? Number(input.score) : undefined;
  const schemeDocument = event.examinationSchemeId
    ? await store.get("examination_schemes", tenant(context), event.examinationSchemeId)
    : null;
  const scheme = schemeDocument ? fromDocument<ExaminationSchemeRecord>(schemeDocument) : null;
  if (
    status === "RECORDED" &&
    (!Number.isFinite(score) || score! < 0 || score! > paper.maximumMarks)
  )
    throw new ValidationError([
      { field: "score", message: `score must be from 0 to ${paper.maximumMarks}` },
    ]);
  if (status === "RECORDED" && scheme && Number(score!.toFixed(scheme.decimalPlaces)) !== score)
    throw new ValidationError([
      { field: "score", message: `score allows at most ${scheme.decimalPlaces} decimal places` },
    ]);
  if (["EXEMPT", "WITHHELD"].includes(String(status)) && !reason.trim())
    throw new ValidationError([
      { field: "reason", message: "add a reason for exempt or withheld marks" },
    ]);
  const now = (dependencies.now ?? (() => new Date()))().toISOString();
  const applyingDocument =
    correction.status === "APPROVED"
      ? await store.replace(
          "examination_correction_cases",
          tenant(context),
          caseId,
          correction.version,
          {
            ...correction,
            _id: caseId,
            status: "APPLYING",
            appliedMarkStatus: status,
            ...(score === undefined ? {} : { appliedScore: score }),
            applicationReason: reason,
            version: correction.version + 1,
            updatedAt: now,
            history: [
              ...correction.history,
              { action: "APPLYING", actorId: actor(context), occurredAt: now, reason },
            ],
          },
        )
      : caseDocument;
  if (!applyingDocument)
    throw new ConflictError("correction case changed while application was being started");
  const applying = fromDocument<ExaminationCorrectionCaseRecord>(applyingDocument);
  if (
    applying.appliedMarkStatus !== status ||
    applying.appliedScore !== score ||
    applying.applicationReason !== reason
  )
    throw new ConflictError(
      "the approved correction is already applying with different values; resume it with its saved details",
    );

  let correctedMark: ExaminationMarkRecord;
  if (current.history.some((entry) => entry.correctionCaseId === caseId)) {
    if (current.version !== correction.markVersionBefore! + 1)
      throw new ConflictError("the mark history does not match the correction case version");
    correctedMark = current;
  } else {
    if (current.version !== correction.markVersionBefore)
      throw new ConflictError("mark row changed; reload before applying correction");
    const { score: _oldScore, ...markWithoutScore } = current;
    const updatedMark: ExaminationMarkRecord = {
      ...markWithoutScore,
      status: applying.appliedMarkStatus as ExaminationMarkRecord["status"],
      ...(applying.appliedScore === undefined ? {} : { score: applying.appliedScore }),
      note: applying.applicationReason,
      version: current.version + 1,
      history: [
        ...current.history,
        {
          version: current.version + 1,
          action: "CORRECTED",
          previousStatus: current.status,
          ...(current.score === undefined ? {} : { previousScore: current.score }),
          status: applying.appliedMarkStatus as ExaminationMarkRecord["status"],
          ...(applying.appliedScore === undefined ? {} : { score: applying.appliedScore }),
          source: "MANUAL",
          actorId: actor(context),
          occurredAt: now,
          reason: applying.applicationReason,
          correctionCaseId: caseId,
        },
      ],
      updatedBy: actor(context),
      updatedAt: now,
    };
    const savedMark = await store.replace(
      "examination_marks",
      tenant(context),
      current.id,
      current.version,
      {
        ...updatedMark,
        _id: current.id,
      },
    );
    if (!savedMark)
      throw new ConflictError("mark row changed while the correction was being applied");
    correctedMark = fromDocument<ExaminationMarkRecord>(savedMark);
  }

  const markSheetDocument = await store.get(
    "examination_mark_sheets",
    tenant(context),
    correction.markSheetId,
  );
  if (!markSheetDocument) throw new NotFoundError("approved marks sheet was not found");
  const markSheetHistory = Array.isArray(markSheetDocument.history)
    ? markSheetDocument.history
    : [];
  let markSheetVersionAfter: number;
  if (markSheetHistory.some((entry) => entry.correctionCaseId === caseId)) {
    markSheetVersionAfter = Number(markSheetDocument.version);
    if (markSheetVersionAfter !== correction.markSheetVersionBefore + 1)
      throw new ConflictError("the marks sheet history does not match the correction case version");
  } else {
    if (Number(markSheetDocument.version) !== correction.markSheetVersionBefore)
      throw new ConflictError("marks sheet changed; reload before applying correction");
    markSheetVersionAfter = correction.markSheetVersionBefore + 1;
    const savedSheet = await store.replace(
      "examination_mark_sheets",
      tenant(context),
      correction.markSheetId,
      correction.markSheetVersionBefore,
      {
        ...markSheetDocument,
        _id: correction.markSheetId,
        version: markSheetVersionAfter,
        updatedBy: actor(context),
        updatedAt: now,
        history: [
          ...markSheetHistory,
          {
            version: markSheetVersionAfter,
            action: "CORRECTION_APPLIED",
            actorId: actor(context),
            occurredAt: now,
            reason: applying.applicationReason,
            correctionCaseId: caseId,
          },
        ],
      },
    );
    if (!savedSheet)
      throw new ConflictError("marks sheet changed while the correction was being applied");
  }

  const updatedCase: ExaminationCorrectionCaseRecord = {
    ...applying,
    status: "APPLIED",
    appliedBy: actor(context),
    appliedAt: now,
    markVersionAfter: correctedMark.version,
    markSheetVersionAfter,
    version: applying.version + 1,
    updatedAt: now,
    history: [
      ...applying.history,
      {
        action: "APPLIED",
        actorId: actor(context),
        occurredAt: now,
        reason: applying.applicationReason,
      },
    ],
  };
  const savedCase = await store.replace(
    "examination_correction_cases",
    tenant(context),
    caseId,
    applying.version,
    {
      ...updatedCase,
      _id: caseId,
    },
  );
  if (!savedCase)
    throw new ConflictError("the correction is in progress; retry to finish its audit record");
  return fromDocument<ExaminationCorrectionCaseRecord>(savedCase);
}
