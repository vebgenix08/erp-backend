import type { PlanningDocument } from "../planning-store/planning-store.repository";

// Component identifiers are local to a scheme. Never infer a name from marks or paper order.
export function paperComponentNames(
  schemes: PlanningDocument[],
  campusId: string,
  academicYearId: string,
) {
  const byScheme = new Map<string, Map<string, string>>();
  for (const scheme of schemes) {
    if (scheme.campusId !== campusId || scheme.academicYearId !== academicYearId) continue;
    if (!Array.isArray(scheme.components)) continue;
    const names = new Map<string, string>();
    for (const component of scheme.components) {
      if (
        typeof component?.id === "string" &&
        typeof component.name === "string" &&
        component.name.trim()
      )
        names.set(component.id, component.name.trim());
    }
    byScheme.set(scheme.id, names);
  }
  return (schemeId: unknown, componentId: unknown) =>
    typeof schemeId === "string" && typeof componentId === "string"
      ? byScheme.get(schemeId)?.get(componentId)
      : undefined;
}
