import type { RequestContext } from "@school-erp/api";
import { toSectionView } from "../sections.mapper";
import { validateSectionCreateInput } from "../sections.validator";
import type { SectionServiceDeps } from "../sections.shared";
import type { SectionView } from "../sections.model";
import {
  requireSectionPermission,
  requireSectionTenantId,
  resolveSectionRepository,
} from "../sections.shared";
import { sectionPermissions } from "../sections.permissions";
import type { Permission } from "@school-erp/auth";
import { ConflictError } from "@school-erp/errors";
import { requireClassInHierarchy } from "../../academic-hierarchy.policy";
import { ensureSectionSubjectOfferings } from "../../academic-year-subject-plans/academic-year-subject-plans.service";

export async function createSectionUseCase(
  input: unknown,
  context: RequestContext,
  deps?: SectionServiceDeps,
): Promise<SectionView> {
  requireSectionPermission(context, sectionPermissions.create as Permission);
  const repository = await resolveSectionRepository(deps);
  const tenantId = requireSectionTenantId(context);
  const validated = validateSectionCreateInput(input);
  await requireClassInHierarchy(
    tenantId,
    validated.campusId,
    validated.programId,
    validated.classId,
    deps,
  );
  const code = await repository.reserveNextCode(tenantId, validated.campusId);
  const record = await repository.create(tenantId, { ...validated, code });
  try {
    await ensureSectionSubjectOfferings(
      { id: record.id, campusId: record.campusId, classId: record.classId },
      context,
      deps?.subjectPlanDeps,
    );
  } catch {
    const inactive = await repository.deactivate(tenantId, record.id);
    if (!inactive)
      throw new ConflictError(
        "Class subject setup failed after section creation, and the section could not be rolled back. Review the section before retrying.",
      );
    throw new ConflictError(
      "Section creation was rolled back because its active class subjects could not be prepared. Correct the class subject setup, then retry.",
    );
  }
  return toSectionView(record) as SectionView;
}
