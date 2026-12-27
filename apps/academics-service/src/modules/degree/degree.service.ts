import type { RequestContext } from "@school-erp/api";
import { getPermissionScopes, type Permission } from "@school-erp/auth";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "@school-erp/errors";
import { academicsPermissions } from "../../permissions";
import {
  planningStore,
  type PlanningStore,
  type PlanningDocument,
} from "../planning-store/planning-store.repository";
import {
  planningReferenceReader,
  type PlanningReferenceReader,
} from "../planning-store/planning-reference.repository";
import {
  requireActorId,
  requireTenantId,
  requireProgramPermissions,
} from "../programs/programs.shared";

interface Semester {
  id: string;
  academicYearId: string;
  classId: string;
  semesterNumber: number;
  studyYear: number;
  startDate: string;
  endDate: string;
}
export interface DegreePlacement {
  calendarYear?: number;
  entry?: string;
  batchId: string;
  batchName: string;
  semesterId: string;
  semesterNumber: number;
  studyYear: number;
  startDate: string;
  endDate: string;
}
export interface DegreeDeps {
  store?: PlanningStore;
  refs?: PlanningReferenceReader;
}
type Batch = PlanningDocument & {
  programId: string;
  campusId: string;
  admissionYear: number;
  graduationYear: number;
  durationYears: number;
  version: number;
  semesters: Semester[];
};
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new BadRequestError(message);
}
function dateOnly(value: unknown) {
  const date = String(value).slice(0, 10);
  check(
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().startsWith(date),
    "Enter a valid calendar date.",
  );
  return date;
}
async function authorize(
  programId: string,
  ctx: RequestContext,
  store: PlanningStore,
  access: "read" | "update",
) {
  requireProgramPermissions(ctx, access);
  const tenantId = requireTenantId(ctx);
  const program = await store.get("academics_programs", tenantId, programId);
  if (!program || program.status !== "ACTIVE")
    throw new NotFoundError("Active programme not found.");
  const scopes = getPermissionScopes(
    ctx.authContext?.user,
    academicsPermissions.programs[access] as Permission,
  );
  if (
    !scopes.some(
      ({ scope }) =>
        scope.scopeType === "TENANT" ||
        (scope.scopeType === "CAMPUS" && scope.campusIds?.includes(String(program.campusId))) ||
        (scope.scopeType === "PROGRAM" &&
          scope.programIds?.includes(programId) &&
          (!scope.campusIds?.length || scope.campusIds.includes(String(program.campusId)))),
    )
  )
    throw new ForbiddenError("Programme is outside your assigned scope.");
  return { tenantId, program };
}
export async function listDegreeBatches(programId: string, ctx: RequestContext, deps?: DegreeDeps) {
  const store = deps?.store ?? planningStore();
  const { tenantId } = await authorize(programId, ctx, store, "read");
  return (await store.list("degree_batches", tenantId, { programId })).sort(
    (a, b) => Number(b.admissionYear) - Number(a.admissionYear),
  );
}
// Calendar rows are appended in complete academic years. Published placement keys
// stay immutable so past marks, fees and enrolments cannot drift to a new intake.
export async function saveDegreeBatch(
  input: Record<string, unknown>,
  ctx: RequestContext,
  deps?: DegreeDeps,
) {
  const store = deps?.store ?? planningStore(),
    refs = deps?.refs ?? planningReferenceReader();
  const programId = String(input.programId ?? "");
  const { tenantId, program } = await authorize(programId, ctx, store, "update");
  const unit = await refs.getProgramUnit?.(tenantId, String(program.academicUnitId));
  check(
    unit?.type === "DEGREE" && unit.status === "ACTIVE" && unit.campusId === program.campusId,
    "Choose an active degree programme.",
  );
  const admissionYear = Number(input.admissionYear),
    durationYears = Number(input.durationYears);
  check(
    Number.isInteger(admissionYear) && admissionYear >= 1900 && admissionYear <= 2200,
    "Enter the four-digit intake year.",
  );
  check(
    Number.isInteger(durationYears) && durationYears >= 1 && durationYears <= 10,
    "Duration must be between one and ten years.",
  );
  const rows = input.semesters;
  check(
    Array.isArray(rows) && rows.length === 2,
    "Set up both semesters of one academic year together.",
  );
  const prior = (await store.list("degree_batches", tenantId, { programId, admissionYear }))[0] as
    | Batch
    | undefined;
  if ((prior?.version ?? 0) !== input.version)
    throw new ConflictError("Batch changed. Refresh before saving.");
  check(
    !prior || prior.durationYears === durationYears,
    "The batch duration is fixed at admission.",
  );
  const semesters = [...(prior?.semesters ?? [])];
  check(semesters.length < durationYears * 2, "The batch calendar is complete.");
  const id = prior?.id ?? "batch_" + crypto.randomUUID();
  const yearId = String(rows[0]?.academicYearId ?? "");
  const [year, classes] = await Promise.all([
    refs.getAcademicYear(tenantId, yearId),
    store.list("academics_classes", tenantId, { programId, status: "ACTIVE" }),
  ]);
  const studyYear = semesters.length / 2 + 1;
  check(
    Number(dateOnly(year.startDate).slice(0, 4)) === admissionYear + studyYear - 1,
    "Select the academic year that matches the next year of study.",
  );
  for (const row of rows) {
    const classId = String(row?.classId ?? "");
    check(
      row?.academicYearId === yearId &&
        classes.some((c) => c.id === classId && c.campusId === program.campusId),
      "Both classes must belong to this programme and academic year.",
    );
    check(
      !semesters.some((t) => t.classId === classId),
      "Choose a separate teaching class for each semester.",
    );
    const startDate = dateOnly(row.startDate),
      endDate = dateOnly(row.endDate),
      previous = semesters.at(-1);
    check(
      startDate <= endDate &&
        startDate >= dateOnly(year.startDate) &&
        endDate <= dateOnly(year.endDate) &&
        (!previous || previous.endDate < startDate),
      "Semester dates must be in order, within the academic year and cannot overlap.",
    );
    semesters.push({
      id: "term_" + crypto.randomUUID(),
      academicYearId: yearId,
      semesterNumber: semesters.length + 1,
      classId,
      startDate,
      endDate,
      studyYear,
    });
  }
  const now = new Date().toISOString(),
    user = requireActorId(ctx);
  const next = {
    _id: id,
    id,
    tenantId,
    programId,
    campusId: program.campusId,
    admissionYear,
    graduationYear: admissionYear + durationYears,
    durationYears,
    semesters,
    placementKeys: semesters.map((term) => term.academicYearId + "/" + term.classId),
    version: (prior?.version ?? 0) + 1,
    createdAt: prior?.createdAt ?? now,
    createdBy: prior?.createdBy ?? user,
    updatedBy: user,
    updatedAt: now,
  };
  try {
    const saved = prior
      ? await store.replace("degree_batches", tenantId, id, prior.version, next)
      : await store.insert("degree_batches", tenantId, next);
    if (!saved) throw new ConflictError("Batch changed. Refresh before saving.");
    return saved;
  } catch (e) {
    if ((e as { code?: number }).code === 11000)
      throw new ConflictError(
        "This batch or teaching class is already mapped for the academic year.",
      );
    throw e;
  }
}
export async function resolveDegreePlacement(
  store: PlanningStore,
  tenantId: string,
  programId: string,
  target: {
    degreeAction?: string;
    academicYearId: string;
    classId: string;
    batchId?: string;
    semesterNumber?: number;
  },
  current?: DegreePlacement,
) {
  const key = target.academicYearId + "/" + target.classId;
  const matches = await store.list("degree_batches", tenantId, {
    programId,
    placementKeys: { $in: [key] },
  });
  const batch = matches[0] as Batch | undefined;
  if (!batch && !current && !target.batchId && !target.semesterNumber) return;
  check(matches.length === 1 && batch, "No matching semester. Check the batch calendar.");
  const term = batch.semesters.find(
    (t) => t.classId === target.classId && t.academicYearId === target.academicYearId,
  );
  check(term, "The selected class does not match this semester.");
  const repeat = target.degreeAction === "REPEAT";
  const resume = target.degreeAction === "RESUME";
  const original = current?.batchId ?? batch.id;
  check(
    !target.batchId || target.batchId === original,
    "The original admission batch must be retained.",
  );
  if (current && batch.id !== current.batchId && term.id !== current.semesterId) {
    check(
      repeat ||
        resume ||
        (current.calendarYear !== undefined &&
          !!current.entry &&
          current.entry !== "STANDARD" &&
          term.startDate > current.endDate &&
          current.calendarYear + Number(term.studyYear !== current.studyYear) ===
            batch.admissionYear + term.studyYear - 1),
      "The original admission batch must be retained.",
    );
    const origin = await store.get("degree_batches", tenantId, current.batchId);
    check(
      origin &&
        origin.programId === programId &&
        origin.durationYears === batch.durationYears &&
        origin.campusId === batch.campusId,
      "Select a compatible programme calendar.",
    );
  }
  if (repeat || resume) {
    check(
      current &&
        current.endDate < term.startDate &&
        (term.semesterNumber === current.semesterNumber ||
          (resume && term.semesterNumber === current.semesterNumber + 1)),
      "Choose the same semester in a later calendar or the next semester after a break.",
    );
  } else if (current && term.id !== current.semesterId)
    check(term.startDate > current.endDate, "The new semester must follow the current one.");
  check(
    target.semesterNumber === undefined || target.semesterNumber === term.semesterNumber,
    "Semester and class do not match.",
  );
  if (current)
    check(
      current.semesterId === term.id ||
        current.semesterNumber + 1 === term.semesterNumber ||
        ((repeat || resume) && current.semesterNumber === term.semesterNumber),
      "Progress one semester at a time.",
    );
  return {
    batchId: original,
    calendarYear: batch.admissionYear + term.studyYear - 1,
    entry: repeat
      ? "REPEAT"
      : resume
        ? "RESUME"
        : current?.semesterId === term.id
          ? (current.entry ?? "STANDARD")
          : original === batch.id
            ? "STANDARD"
            : "DEFERRED",
    batchName: current?.batchName ?? batch.admissionYear + "–" + batch.graduationYear,
    semesterId: term.id,
    semesterNumber: term.semesterNumber,
    studyYear: term.studyYear,
    startDate: term.startDate,
    endDate: term.endDate,
  };
}
