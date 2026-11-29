import type { PlanningDocument, PlanningStore } from "../planning-store/planning-store.repository";

export interface ExaminationPaperScopeLabels {
  subjectName?: string;
  className?: string;
  sectionName?: string;
}

export interface ExaminationPaperLabelReferences {
  offerings?: PlanningDocument[];
  curriculumSubjects?: PlanningDocument[];
  catalogue?: PlanningDocument[];
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export async function loadExaminationPaperScopeLabels(
  store: PlanningStore,
  tenantId: string,
  offeringIds: string[],
  references: ExaminationPaperLabelReferences = {},
) {
  const ids = [...new Set(offeringIds.filter(Boolean))];
  if (!ids.length) return new Map<string, ExaminationPaperScopeLabels>();

  const offerings = references.offerings
    ? references.offerings.filter((item) => ids.includes(item.id))
    : await store.list("subject_offerings", tenantId, { id: { $in: ids } });
  const curriculumSubjectIds = [
    ...new Set(offerings.map((item) => text(item.curriculumSubjectId)).filter(Boolean)),
  ];
  const curriculumSubjects = references.curriculumSubjects
    ? references.curriculumSubjects.filter((item) => curriculumSubjectIds.includes(item.id))
    : curriculumSubjectIds.length
      ? await store.list("curriculum_subjects", tenantId, {
          id: { $in: curriculumSubjectIds },
        })
      : [];
  const catalogueIds = [
    ...new Set(curriculumSubjects.map((item) => text(item.subjectCatalogueId)).filter(Boolean)),
  ];
  const catalogue = references.catalogue
    ? references.catalogue.filter((item) => catalogueIds.includes(item.id))
    : catalogueIds.length
      ? await store.list("subject_catalogue", tenantId, { id: { $in: catalogueIds } })
      : [];
  const catalogueIdByCurriculumId = new Map(
    curriculumSubjects.map((item) => [item.id, text(item.subjectCatalogueId)]),
  );
  const subjectNameByCatalogueId = new Map(catalogue.map((item) => [item.id, text(item.name)]));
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
      const catalogueId = catalogueIdByCurriculumId.get(text(offering.curriculumSubjectId));
      const subjectName =
        subjectNameByCatalogueId.get(catalogueId ?? "") || text(offering.subjectName);
      return [
        offering.id,
        {
          ...(subjectName ? { subjectName } : {}),
          ...(className ? { className } : {}),
          ...(sectionName ? { sectionName } : {}),
        },
      ];
    }),
  );
}
