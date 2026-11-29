import type { PlanningDocument, PlanningStore } from "../planning-store/planning-store.repository";

export interface ExaminationPaperScopeLabels {
  className?: string;
  sectionName?: string;
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export async function loadExaminationPaperScopeLabels(
  store: PlanningStore,
  tenantId: string,
  offeringIds: string[],
  existingOfferings?: PlanningDocument[],
) {
  const ids = [...new Set(offeringIds.filter(Boolean))];
  if (!ids.length) return new Map<string, ExaminationPaperScopeLabels>();

  const offerings = existingOfferings
    ? existingOfferings.filter((item) => ids.includes(item.id))
    : await store.list("subject_offerings", tenantId, { id: { $in: ids } });
  const sectionIds = [...new Set(offerings.map((item) => text(item.sectionId)).filter(Boolean))];
  const sections = sectionIds.length
    ? await store.list("academics_sections", tenantId, { id: { $in: sectionIds } })
    : [];
  const classIds = [
    ...new Set(
      [
        ...offerings.map((item) => text(item.classId)),
        ...sections.map((item) => text(item.classId)),
      ].filter(Boolean),
    ),
  ];
  const classes = classIds.length
    ? await store.list("academics_classes", tenantId, { id: { $in: classIds } })
    : [];
  const classNames = new Map(classes.map((item) => [item.id, text(item.name)]));
  const sectionNames = new Map(sections.map((item) => [item.id, text(item.name)]));
  const classIdBySectionId = new Map(sections.map((item) => [item.id, text(item.classId)]));

  return new Map(
    offerings.map((offering) => {
      const classId = text(offering.classId) || classIdBySectionId.get(text(offering.sectionId));
      const className = classNames.get(classId ?? "") || text(offering.className);
      const sectionName = sectionNames.get(text(offering.sectionId)) || text(offering.sectionName);
      return [
        offering.id,
        {
          ...(className ? { className } : {}),
          ...(sectionName ? { sectionName } : {}),
        },
      ];
    }),
  );
}
