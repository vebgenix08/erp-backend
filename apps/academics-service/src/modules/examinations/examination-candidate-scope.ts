import { ConflictError } from "@school-erp/errors";
import type { ExaminationPaperRecord } from "./examinations.model";
import type { PlanningStore } from "../planning-store/planning-store.repository";

export async function paperCandidateFilter(
  store: PlanningStore,
  tenantId: string,
  paper: ExaminationPaperRecord,
  expectedScope?: { campusId: string; academicYearId: string },
) {
  const offering = await store.get("subject_offerings", tenantId, paper.subjectOfferingId);
  if (!offering || offering.status !== "ACTIVE")
    throw new ConflictError("the paper subject offering is no longer active");
  if (
    expectedScope &&
    (offering.campusId !== expectedScope.campusId ||
      offering.academicYearId !== expectedScope.academicYearId)
  )
    throw new ConflictError("the paper offering does not match the examination campus and year");
  if (offering.targetType === "SECTION" && typeof offering.sectionId === "string")
    return { sectionId: offering.sectionId };
  if (offering.targetType === "SUBJECT_BATCH" && typeof offering.subjectBatchId === "string") {
    const memberships = await store.list("subject_batch_memberships", tenantId, {
      subjectBatchId: offering.subjectBatchId,
      status: "ACTIVE",
    });
    const enrollmentIds = memberships
      .map((membership) => membership.enrollmentId)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    if (!enrollmentIds.length)
      throw new ConflictError("the paper subject batch has no active student registrations");
    return { enrollmentId: { $in: [...new Set(enrollmentIds)] } };
  }
  throw new ConflictError("the paper must target an active section or subject batch offering");
}

export async function paperCandidateIds(
  store: PlanningStore,
  tenantId: string,
  eventId: string,
  paper: ExaminationPaperRecord,
  expectedScope?: { campusId: string; academicYearId: string },
) {
  const scope = await paperCandidateFilter(store, tenantId, paper, expectedScope);
  const candidateIds: string[] = [];
  let skip = 0;
  let total = 0;
  do {
    const page = await store.listPage(
      "examination_candidates",
      tenantId,
      { eventId, status: "ACTIVE", ...scope },
      { skip, limit: 500, sort: { classId: 1, rollNumber: 1, admissionNumber: 1 } },
    );
    total = page.total;
    candidateIds.push(...page.items.map(({ id }) => id));
    skip += page.items.length;
    if (!page.items.length) break;
  } while (skip < total);
  if (candidateIds.length !== total)
    throw new ConflictError("candidate registrations changed while the paper roster was loading");
  return { candidateIds, candidateCount: total, filter: scope };
}
