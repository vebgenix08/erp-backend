import { BadRequestError, ConflictError } from "@school-erp/errors";
import { planningReferenceReader } from "../planning-store/planning-reference.repository";
import { levelName, levelChoices } from "../students/study-level";
import type { ClassServiceDeps } from "./classes.shared";
import type { ClassRepository } from "./classes.repository";
import type { ProgramRecord } from "../programs/programs.model";

export async function checkedClassName(
  repo: ClassRepository,
  tid: string,
  program: ProgramRecord,
  name: string,
  deps?: ClassServiceDeps,
  exceptId?: string,
) {
  const unit = deps?.unitReader
    ? await deps.unitReader(tid, program.academicUnitId)
    : await planningReferenceReader().getProgramUnit?.(tid, program.academicUnitId);
  if (!unit || unit.status !== "ACTIVE" || unit.campusId !== program.campusId)
    throw new BadRequestError("Select an active academic unit in this campus.");
  if (!levelChoices(unit.type)) return name;
  const normalized = levelName(unit.type, name);
  if (!normalized)
    throw new BadRequestError(
      unit.type === "PU"
        ? "Choose I PUC or II PUC."
        : "Choose Nursery, LKG, UKG or Class 1 to Class 12.",
    );
  const rows = await repo.list(tid, {
    campusId: program.campusId,
    programId: program.id,
    status: "ACTIVE",
  });
  if (rows.some((c) => c.id !== exceptId && levelName(unit.type, c.name) === normalized))
    throw new ConflictError(normalized + " already exists in this programme.");
  return normalized;
}
