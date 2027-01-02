import type { PlanningDocument, PlanningStore } from "./planning-store.repository";

// Limit reference reads to the offerings in the current workspace. A component
// can supply the curriculum reference when the offering has none of its own.
export async function loadSubjectReferences(
  store: PlanningStore,
  tenantId: string,
  offerings: PlanningDocument[],
) {
  const load = async (
    collection: "subject_components" | "curriculum_subjects" | "subject_catalogue",
    ids: unknown[],
  ) => {
    const values = [...new Set(ids.filter((id): id is string => typeof id === "string" && !!id))];
    return values.length
      ? store.list(collection, tenantId, { status: "ACTIVE", id: { $in: values } })
      : [];
  };
  const components = await load(
    "subject_components",
    offerings.map((item) => item.subjectComponentId),
  );
  const curriculumSubjects = await load(
    "curriculum_subjects",
    [...offerings, ...components].map((item) => item.curriculumSubjectId),
  );
  const subjectCatalogue = await load(
    "subject_catalogue",
    curriculumSubjects.map((item) => item.subjectCatalogueId),
  );
  return { components, curriculumSubjects, subjectCatalogue };
}
