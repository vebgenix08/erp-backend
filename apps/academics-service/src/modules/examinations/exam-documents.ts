import { getCollection } from "@school-erp/mongodb";
import { internalServiceInvoker } from "@school-erp/service-client";
import { ConflictError } from "@school-erp/errors";
import type { ExaminationCandidateRecord } from "./examination-rosters.model";
import type { ExaminationEventRecord } from "./examinations.model";
import type { PlanningStore } from "../planning-store/planning-store.repository";
import { paperCandidateFilter } from "./examination-candidate-scope";

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
function call<T>(service: string, operation: string, payload: Record<string, unknown>) {
  const env = (globalThis as unknown as { process?: { env?: Record<string, string> } }).process
    ?.env;
  return internalServiceInvoker().invoke<Record<string, unknown>, T>(
    env?.[service + "_FUNCTION_NAME"] ?? "",
    { operation, payload },
  );
}
type Application = {
  id: string;
  campusId: string;
  templateId: string;
  refs: { fileId: string; label: string }[];
};
type Portal = { studentId: string; fileId: string; owner: string };
type Link = { studentId: string; url?: string };
export async function loadPortraits(tenantId: string, studentIds: string[]) {
  if (!studentIds.length) return [];
  const collection = await getCollection<{
    _id: string;
    tenantId: string;
    admissionApplicationId: string;
  }>("academics_students");
  const students = await collection
    .find({ tenantId, _id: { $in: studentIds } }, { projection: { admissionApplicationId: 1 } })
    .toArray();
  const applicationIds = [
    ...new Set(students.map((s) => s.admissionApplicationId).filter(Boolean)),
  ];
  const [apps, accounts] = await Promise.all([
    applicationIds.length
      ? call<Application[]>("ADMISSIONS", "APPLICATION_PORTRAITS", { tenantId, applicationIds })
      : [],
    call<Portal[]>("IDENTITY", "STUDENT_PORTRAITS", { tenantId, studentIds }),
  ]);
  const templateIds = [
    ...new Set(
      apps
        .filter((app) => app.refs.some((ref) => /^application[.]/i.test(ref.label)))
        .map((app) => app.templateId)
        .filter(Boolean),
    ),
  ];
  const fields = templateIds.length
    ? await call<{ id: string; fields: string[] }[]>("SETTINGS", "ADMISSION_PHOTO_FIELDS", {
        tenantId,
        templateIds,
      })
    : [];
  const rows = students.map((student) => {
    const app = apps.find((a) => a.id === student.admissionApplicationId);
    const ref = app?.refs.find((r) =>
      /^application[.]/i.test(r.label)
        ? fields.some((t) => t.id === app.templateId && t.fields.includes(r.label))
        : /photo|portrait|picture/i.test(r.label),
    );
    return {
      studentId: student._id,
      application: app && ref ? { campusId: app.campusId, fileId: ref.fileId } : undefined,
      portal: accounts.find((a) => a.studentId === student._id),
    };
  });
  return rows.length ? call<Link[]>("STORAGE", "HALL_TICKET_PORTRAITS", { tenantId, rows }) : [];
}
export async function ticketCandidates(
  store: PlanningStore,
  event: ExaminationEventRecord,
  candidates: ExaminationCandidateRecord[],
  photos: typeof loadPortraits | undefined,
) {
  if (event.status === "CANCELLED" || event.mode !== "ON_CAMPUS")
    throw new ConflictError("Hall tickets require an active on-campus examination.");
  const active = candidates.filter(
    (c) =>
      c.status === "ACTIVE" &&
      c.campusId === event.campusId &&
      c.eventId === event.id &&
      c.tenantId === event.tenantId &&
      c.academicYearId === event.academicYearId,
  );
  if (active.length !== candidates.length)
    throw new ConflictError("Review the examination candidate list before printing.");
  const byOffering = new Map<string, string[]>();
  for (const paper of event.papers) {
    if (byOffering.has(paper.subjectOfferingId)) continue;
    const filter = await paperCandidateFilter(store, event.tenantId, paper, {
      campusId: event.campusId,
      academicYearId: event.academicYearId,
    });
    const ids = new Set(filter.enrollmentId?.$in ?? []);
    byOffering.set(
      paper.subjectOfferingId,
      active
        .filter((c) =>
          filter.sectionId ? c.sectionId === filter.sectionId : ids.has(c.enrollmentId),
        )
        .map((c) => c.id),
    );
  }
  const portraits = photos
    ? await photos(
        event.tenantId,
        active.map((c) => c.studentId),
      )
    : [];
  return active.map((c) => ({
    ...c,
    photoUrl: portraits.find((p) => p.studentId === c.studentId)?.url,
    paperIds: event.papers
      .filter((p) => byOffering.get(p.subjectOfferingId)?.includes(c.id))
      .map((p) => p.id),
  }));
}

type InstitutionContext = {
  profile?: { name: string; address?: string; contactPhone?: string; contactEmail?: string };
  campus: { name: string; address?: string; contactEmail?: string; contactPhone?: string };
  academicYear: { name: string; code: string };
  academicUnits?: {
    id: string;
    type: string;
    affiliationName?: string;
    affiliationNumber?: string;
    curriculumOrAffiliationId: string;
  }[];
};
export async function examinationLetterhead(
  event: ExaminationEventRecord,
  store: PlanningStore,
  programIds: string[],
) {
  const { tenantId, campusId, academicYearId } = event;
  const [context, programs] = await Promise.all([
    call<InstitutionContext | null>("SETTINGS", "GET_INSTITUTION_CONTEXT", {
      tenantId,
      campusId,
      academicYearId,
      allowMissing: true,
    }),
    store.list("academics_programs", tenantId, {
      campusId,
      ...(programIds.length ? { id: { $in: programIds } } : {}),
    }),
  ]);
  if (!context) return undefined;
  const { profile, campus, academicYear } = context;
  return {
    institutionName: text(profile?.name),
    campusName: campus.name,
    address: text(campus.address) || text(profile?.address),
    contactPhone: text(campus.contactPhone) || text(profile?.contactPhone),
    contactEmail: text(campus.contactEmail) || text(profile?.contactEmail),
    year: academicYear.name || academicYear.code,
    programs: programs.map((p) => {
      const unit = context.academicUnits?.find((u) => u.id === p.academicUnitId);
      return {
        programId: p.id,
        name: text(p.name),
        unitType: unit?.type,
        affiliationName: unit?.affiliationName,
        affiliationNumber: unit?.affiliationNumber,
        curriculum: unit?.curriculumOrAffiliationId,
      };
    }),
  };
}
