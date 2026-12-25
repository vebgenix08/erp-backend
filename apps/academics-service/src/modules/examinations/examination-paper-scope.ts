import { catalogueCourseCode } from "./academic-record";
import type { PlanningDocument, PlanningStore } from "../planning-store/planning-store.repository";

export interface ExaminationPaperScopeLabels {
  subjectName?: string;
  courseCode?: string;
  programId?: string;
  classId?: string;
  sectionId?: string;
  className?: string;
  sectionName?: string;
}

export interface ExaminationPaperLabelReferences {
  offerings?: PlanningDocument[];
  curriculumSubjects?: PlanningDocument[];
  catalogue?: PlanningDocument[];
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

async function loadByIds(
  store: PlanningStore,
  collection:
    | "subject_offerings"
    | "curriculum_subjects"
    | "subject_catalogue"
    | "academics_sections"
    | "academics_classes",
  tenantId: string,
  ids: string[],
) {
  const documents = await Promise.all(ids.map((id) => store.get(collection, tenantId, id)));
  return documents.filter((document): document is PlanningDocument => document !== null);
}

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
    : await loadByIds(store, "subject_offerings", tenantId, ids);
  const curriculumSubjectIds = [
    ...new Set(offerings.map((item) => text(item.curriculumSubjectId)).filter(Boolean)),
  ];
  const curriculumSubjects = references.curriculumSubjects
    ? references.curriculumSubjects.filter((item) => curriculumSubjectIds.includes(item.id))
    : curriculumSubjectIds.length
      ? await loadByIds(store, "curriculum_subjects", tenantId, curriculumSubjectIds)
      : [];
  const catalogueIds = [
    ...new Set(curriculumSubjects.map((item) => text(item.subjectCatalogueId)).filter(Boolean)),
  ];
  const catalogue = references.catalogue
    ? references.catalogue.filter((item) => catalogueIds.includes(item.id))
    : catalogueIds.length
      ? await loadByIds(store, "subject_catalogue", tenantId, catalogueIds)
      : [];
  const catalogueIdByCurriculumId = new Map(
    curriculumSubjects.map((item) => [item.id, text(item.subjectCatalogueId)]),
  );
  const programs = new Map(curriculumSubjects.map((item) => [item.id, text(item.programId)]));
  const catalogueCodes = new Map(catalogue.map((item) => [item.id, catalogueCourseCode(item)]));
  const codes = new Map(
    curriculumSubjects.map((item) => [
      item.id,
      text(item.localSubjectCode) || catalogueCodes.get(text(item.subjectCatalogueId)),
    ]),
  );
  const subjectNameByCatalogueId = new Map(catalogue.map((item) => [item.id, text(item.name)]));
  const sectionIds = [...new Set(offerings.map((item) => text(item.sectionId)).filter(Boolean))];
  const sections = sectionIds.length
    ? await loadByIds(store, "academics_sections", tenantId, sectionIds)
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
    ? await loadByIds(store, "academics_classes", tenantId, classIds)
    : [];
  const classNames = new Map(classes.map((item) => [item.id, text(item.name)]));
  const sectionNames = new Map(sections.map((item) => [item.id, text(item.name)]));
  const classIdBySectionId = new Map(sections.map((item) => [item.id, text(item.classId)]));

  return new Map(
    offerings.map((offering) => {
      const classId = text(offering.classId) || classIdBySectionId.get(text(offering.sectionId));
      const className = classNames.get(classId ?? "") || text(offering.className);
      const sectionName = sectionNames.get(text(offering.sectionId)) || text(offering.sectionName);
      const courseCode = codes.get(text(offering.curriculumSubjectId));
      const programId = programs.get(text(offering.curriculumSubjectId));
      const catalogueId = catalogueIdByCurriculumId.get(text(offering.curriculumSubjectId));
      const subjectName =
        subjectNameByCatalogueId.get(catalogueId ?? "") || text(offering.subjectName);
      return [
        offering.id,
        {
          ...(subjectName ? { subjectName } : {}),
          ...(courseCode ? { courseCode } : {}),
          ...(programId ? { programId } : {}),
          ...(classId ? { classId } : {}),
          ...(text(offering.sectionId) ? { sectionId: text(offering.sectionId) } : {}),
          ...(className ? { className } : {}),
          ...(sectionName ? { sectionName } : {}),
        },
      ];
    }),
  );
}
