import { academicHierarchyFixture } from "../../../testing/academic-hierarchy.fixture";
import test from "node:test";
import assert from "node:assert/strict";
import { InMemorySectionRepository } from "../sections.repository";
import { createSectionUseCase } from "../use-cases";
import { createSectionContext } from "./fixtures";
import { InMemorySubjectComponentRepository } from "../../subject-components/subject-components.repository";
import { InMemoryAcademicYearSubjectPlanRepository } from "../../academic-year-subject-plans/academic-year-subject-plans.repository";
import { InMemoryPlanningStore } from "../../planning-store/planning-store.repository";

test("create section stores a tenant-scoped active record", async () => {
  const repository = new InMemorySectionRepository();
  const result = await createSectionUseCase(
    {
      campusId: "campus_1",
      programId: "program_1",
      classId: "class_1",
      code: "A",
      name: "Section A",
    },
    createSectionContext(),
    { repository, ...academicHierarchyFixture() },
  );

  assert.equal(result.code, "SEC-001");
  assert.equal(result.classId, "class_1");
  assert.equal(result.status, "ACTIVE");
});

test("create section materializes active class-wide subject offerings", async () => {
  const sectionRepository = new InMemorySectionRepository();
  const planRepository = new InMemoryAcademicYearSubjectPlanRepository();
  const componentRepository = new InMemorySubjectComponentRepository();
  const planningStore = new InMemoryPlanningStore();
  const component = await componentRepository.create("tenant_1", "user_1", {
    curriculumSubjectId: "curriculum_subject_1",
    componentType: "THEORY",
    baselinePeriodsPerWeek: 4,
  });
  const plan = await planRepository.create("tenant_1", "user_1", {
    campusId: "campus_1",
    academicYearId: "year_1",
    academicUnitId: "unit_1",
    curriculumId: "curriculum_1",
    programId: "program_1",
    academicLevelId: "class_1",
    curriculumSubjectId: "curriculum_subject_1",
    appliesToAllSections: true,
    componentPlans: [
      {
        subjectComponentId: component.id,
        plannedPeriodsPerWeek: 4,
        preferredSessionLength: 1,
        isOverride: false,
      },
    ],
  });
  await planRepository.activate("tenant_1", "user_1", plan.id);

  const result = await createSectionUseCase(
    {
      campusId: "campus_1",
      programId: "program_1",
      classId: "class_1",
      name: "Section B",
    },
    createSectionContext(),
    {
      repository: sectionRepository,
      ...academicHierarchyFixture(),
      subjectPlanDeps: {
        repository: planRepository,
        componentRepository,
        planningStore,
      },
    },
  );

  const offerings = await planningStore.list("subject_offerings", "tenant_1");
  assert.equal(offerings.length, 1);
  assert.equal(offerings[0]?.sectionId, result.id);
  assert.equal(offerings[0]?.subjectPlanId, plan.id);
  assert.equal(offerings[0]?.requiredPeriodsPerWeek, 4);
});

test("create section rolls back when an active class subject has no component", async () => {
  const sectionRepository = new InMemorySectionRepository();
  const planRepository = new InMemoryAcademicYearSubjectPlanRepository();
  const planningStore = new InMemoryPlanningStore();
  const plan = await planRepository.create("tenant_1", "user_1", {
    campusId: "campus_1",
    academicYearId: "year_1",
    academicUnitId: "unit_1",
    curriculumId: "curriculum_1",
    programId: "program_1",
    academicLevelId: "class_1",
    curriculumSubjectId: "curriculum_subject_1",
    appliesToAllSections: true,
    componentPlans: [
      {
        subjectComponentId: "missing_component",
        plannedPeriodsPerWeek: 4,
        preferredSessionLength: 1,
        isOverride: false,
      },
    ],
  });
  await planRepository.activate("tenant_1", "user_1", plan.id);

  await assert.rejects(
    createSectionUseCase(
      {
        campusId: "campus_1",
        programId: "program_1",
        classId: "class_1",
        name: "Section B",
      },
      createSectionContext(),
      {
        repository: sectionRepository,
        ...academicHierarchyFixture(),
        subjectPlanDeps: {
          repository: planRepository,
          componentRepository: new InMemorySubjectComponentRepository(),
          planningStore,
        },
      },
    ),
    /Section creation was rolled back/,
  );

  const sections = await sectionRepository.list("tenant_1", { campusId: "campus_1" });
  assert.equal(sections.length, 1);
  assert.equal(sections[0]?.status, "INACTIVE");
  assert.equal((await planningStore.list("subject_offerings", "tenant_1")).length, 0);
});
