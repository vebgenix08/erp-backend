import type { RequestContext } from "@school-erp/api";
import { normalizePermissions } from "@school-erp/auth";
import { ForbiddenError, NotFoundError, ValidationError, toGraphqlError } from "@school-erp/errors";
import { academicRecord, recordBacklog } from "../modules/degree/academic-record";
import { listDegreeBatches, saveDegreeBatch } from "../modules/degree/degree.service";
import { academicsPermissions } from "../permissions";
import {
  createProgram,
  deactivateProgram,
  listPrograms,
  updateProgram,
} from "../modules/programs/programs.service";
import { programRepository } from "../modules/programs/programs.repository";
import {
  createClass,
  deactivateClass,
  listClasses,
  updateClass,
} from "../modules/classes/classes.service";
import {
  createSection,
  deactivateSection,
  listSections,
  updateSection,
} from "../modules/sections/sections.service";
import {
  createSubject,
  deactivateSubject,
  listSubjects,
  updateSubject,
} from "../modules/subjects/subjects.service";
import {
  changeStudentEnrollment,
  enrollmentHistory,
  degreeHistory,
  generateClassRegistrationNumbers,
  generateSectionRollNumbers,
  getStudent,
  getStudentByAdmissionApplicationId,
  listStudentLookupPage,
  listStudentPage,
  listStudents,
  setClassRepresentative,
  updateStudent,
} from "../modules/students/students.service";
import { hydrateAcademicsRuntimeConfig } from "./runtime-config";
import {
  createTeachingAssignment,
  deactivateTeachingAssignment,
  listTeachingAssignments,
} from "../modules/teaching-assignments/teaching-assignments.service";
import {
  getStudentDocument,
  issueStudentDocument,
  listStudentDocumentPage,
  listStudentDocuments,
  revokeStudentDocument,
} from "../modules/student-documents/student-documents.service";
import {
  createStudentNote,
  listStudentNotes,
  updateStudentNote,
} from "../modules/student-notes/student-notes.service";
import {
  createCurriculum,
  deactivateCurriculum,
  listCurricula,
  updateCurriculum,
} from "../modules/curricula/curricula.service";
import {
  createAcademicOffering,
  deactivateAcademicOffering,
  listAcademicOfferings,
  updateAcademicOffering,
} from "../modules/academic-offerings/academic-offerings.service";
import {
  createSubjectCatalogue,
  deactivateSubjectCatalogue,
  getSubjectCatalogue,
  listSubjectCatalogue,
  updateSubjectCatalogue,
} from "../modules/subject-catalogue/subject-catalogue.service";
import {
  createCurriculumSubject,
  deactivateCurriculumSubject,
  listCurriculumSubjects,
  updateCurriculumSubject,
} from "../modules/curriculum-subjects/curriculum-subjects.service";
import {
  createSubjectComponent,
  deactivateSubjectComponent,
  listSubjectComponents,
} from "../modules/subject-components/subject-components.service";
import {
  activateSubjectPlan,
  createSubjectPlan,
  listSubjectPlans,
} from "../modules/academic-year-subject-plans/academic-year-subject-plans.service";
import {
  addSubjectBatchMembership,
  addTeachingGroupMembership,
  createParallelBlockRecord,
  createSectionSubjectException,
  createSubjectBatch,
  createSubjectChoiceGroup,
  createSubjectOfferingRecord,
  createTeachingGroupRecord,
  listDeliveryRecords,
  listSubjectOfferingRecords,
  selectStudentSubject,
} from "../modules/learning-delivery/learning-delivery.service";
import {
  addAcademicResponsibility,
  addTeacherEligibility,
  assignEmployeeCampus,
  assignOfferingTeacher,
  facultyWorkload,
  listFacultyRecords,
  saveWorkloadPolicy,
  setTeacherAvailability,
} from "../modules/faculty-planning/faculty-planning.service";
import {
  addTimetableEntry,
  createCampusTravelRule,
  createPeriodSetRecord,
  createPeriodSlotRecord,
  createRoomRecord,
  createTimetableConstraint,
  createTimetableRevision,
  createTimetableVersion,
  deactivateTimetableEntry,
  generateTimetable,
  listTimetableRecords,
  publishTimetable,
  resolveTimetableConflict,
  timetableReadiness,
  updateTimetableEntry,
  validateTimetable,
} from "../modules/timetable/timetable.service";
import {
  generateClassTimetable,
  getClassSetupWorkspace,
  removeClassSetupSubject,
  saveClassSetupTiming,
  updateClassSetupSubject,
} from "../modules/class-setup/class-setup.service";
import { getTeacherWorkloadWorkspace } from "../modules/teacher-workload/teacher-workload.service";
import { getTeacherClassWorkspace } from "../modules/teacher-classes/teacher-classes.service";
import {
  listTeacherAttendanceHistory,
  listTeacherMarksHistory,
} from "../modules/teacher-history/teacher-history.service";
import {
  assignStudentMentor,
  getTeacherMenteeWorkspace,
  listTeacherMentees,
  saveTeacherMentorInteraction,
  setTeacherMentorInteractionStatus,
} from "../modules/teacher-mentoring/teacher-mentoring.service";
import {
  getTeacherSectionWorkspace,
  resolveTeacherSectionFollowUp,
  saveTeacherSectionFollowUp,
} from "../modules/teacher-section/teacher-section.service";
import { getTeacherSectionExaminationWorkspace } from "../modules/teacher-section/teacher-section-examinations.service";
import {
  getTeacherCoordinationWorkspace,
  getTeacherDepartmentWorkspace,
  getTeacherLeadershipWorkspace,
} from "../modules/teacher-department/teacher-department.service";
import {
  correctTeacherAttendance,
  createTeacherAttendanceSession,
  getTeacherAttendanceWorkspace,
  saveTeacherAttendance,
} from "../modules/attendance/attendance.service";
import { getStudentAcademicProgress } from "../modules/student-academic-progress/student-academic-progress.service";
import { portalPlacement } from "../modules/student-portal/portal-placement";
import { planningReferenceReader } from "../modules/planning-store/planning-reference.repository";
async function portalYears(tenantId: string) {
  return (await planningReferenceReader().listAcademicYears(tenantId)).map((y) => ({
    id: String(y.id),
    status: String(y.status),
    name: String(y.name),
  }));
}
import {
  getStudentPortalContext,
  getPortalSemesterAttendance,
  submitPracticeResponse,
} from "../modules/student-portal/student-portal.service";
import {
  getTeacherMarksWorkspace,
  getMarksModerationQueue,
  listAssessmentDefinitions,
  listAssessmentDefinitionPage,
  deleteAssessmentDefinition,
  saveAssessmentDefinition,
  saveTeacherMarks,
  moderateMarksSheet,
  setAssessmentDefinitionStatus,
} from "../modules/assessments/assessments.service";
import {
  deleteExaminationEvent,
  getExaminationEventWorkspace,
  listExaminationEventPage,
  saveExaminationEvent,
  transitionExaminationEvent,
} from "../modules/examinations/examinations.service";
import {
  listExaminationSchemePage,
  saveExaminationScheme,
  transitionExaminationScheme,
} from "../modules/examinations/examination-schemes.service";
import {
  amendExaminationRoster,
  freezeExaminationRoster,
  getExaminationRosterWorkspace,
} from "../modules/examinations/examination-rosters.service";
import {
  generateExaminationSeating,
  getExaminationLogisticsWorkspace,
  saveExaminationLogistics,
} from "../modules/examinations/examination-logistics.service";
import {
  getExaminationAttendanceWorkspace,
  saveExaminationAttendance,
} from "../modules/examinations/examination-attendance.service";
import {
  getExaminationMarksWorkspace,
  reviewExaminationMarkSheet,
  getExaminationEvaluatorQueue,
  getExaminationMarkReviewQueue,
  saveExaminationMarks,
  submitExaminationMarkSheet,
} from "../modules/examinations/examination-marks.service";
import {
  approveExaminationResults,
  applyExaminationCorrection,
  calculateExaminationResults,
  decideExaminationCorrection,
  getExaminationResultRunHistory,
  getExaminationResultsWorkspace,
  openExaminationCorrection,
  publishExaminationResults,
} from "../modules/examinations/examination-results.service";
import { generateExaminationOperationsReport } from "../modules/examinations/examination-reports.service";
import {
  archiveTeacherDailyStudentUpdate,
  listTeacherDailyStudentUpdates,
  publishTeacherDailyStudentUpdate,
  saveTeacherDailyStudentUpdate,
} from "../modules/daily-student-updates/daily-student-updates.service";
import {
  archiveTeacherResource,
  listTeacherDiaryEntries,
  listTeacherLessonPlans,
  listTeacherResources,
  saveTeacherDiaryEntry,
  saveTeacherLessonPlan,
  saveTeacherResource,
  setTeacherDiaryStatus,
  setTeacherLessonPlanStatus,
} from "../modules/teacher-content/teacher-content.service";
import {
  closeTeacherAcademicDoubt,
  listTeacherAcademicDoubts,
  listTeacherCoursework,
  listPracticeQuestions,
  savePracticeQuestion,
  schedulePractice,
  listTeacherCourseworkSubmissions,
  replyTeacherAcademicDoubt,
  reviewTeacherCourseworkSubmission,
  saveTeacherCoursework,
  setTeacherCourseworkStatus,
} from "../modules/teacher-engagement/teacher-engagement.service";
import { StartExecutionCommand, SFNClient } from "@aws-sdk/client-sfn";
import {
  approveCampusTransfer,
  cancelCampusTransfer,
  createCampusTransfer,
  getCampusTransfer,
  listCampusTransferPage,
  listCampusTransfers,
  retryCampusTransfer,
} from "../modules/campus-transfers/campus-transfers.service";
import { ownsCurrentSection } from "../modules/teacher-section/class-responsibility";
import { studentRepository } from "../modules/students/students.repository";
import { classRepository } from "../modules/classes/classes.repository";
import { sectionRepository } from "../modules/sections/sections.repository";
import { readAcademicsDashboardSlice } from "../modules/admin-dashboard/admin-dashboard-slice.repository";
import { hydrateConfiguredAuthorization } from "@school-erp/service-client";
import { requireWorkspaceOperationPermission } from "../modules/authorization/workspace-operation-permissions";

interface Event {
  info: { fieldName: string };
  arguments?: Record<string, unknown>;
  identity?: { sub?: string; claims?: Record<string, unknown> } | null;
  request?: { headers?: Record<string, string> };
  source?: string;
  operation?: string;
  payload?: Record<string, unknown>;
}
const ADMIN_PERMISSIONS = Object.values(academicsPermissions).flatMap((resource) =>
  Object.values(resource),
);
function claim(claims: Record<string, unknown>, ...names: string[]) {
  for (const name of names) {
    const value = claims[name];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}
function context(event: Event): RequestContext {
  const claims = event.identity?.claims ?? {};
  const groupsValue = claims["cognito:groups"];
  const groups = Array.isArray(groupsValue)
    ? groupsValue
    : typeof groupsValue === "string"
      ? groupsValue.split(",")
      : [];
  const role =
    claim(claims, "custom:role", "role") ??
    (groups.includes("TENANT_ADMIN") ? "TENANT_ADMIN" : undefined);
  const userId = event.identity?.sub ?? claim(claims, "sub");
  const tenantId = claim(claims, "custom:tenantId", "tenantId");
  if (!userId || !tenantId) throw new ForbiddenError("authenticated tenant identity is required");
  const permissions = normalizePermissions([
    ...(role === "TENANT_ADMIN" ? ADMIN_PERMISSIONS : []),
    ...normalizePermissions(claims["custom:permissions"] ?? claims.permissions),
  ]);
  return {
    requestId: event.request?.headers?.["x-amzn-trace-id"] ?? `gql_${crypto.randomUUID()}`,
    path: `graphql:${event.info.fieldName}`,
    method: "POST",
    headers: event.request?.headers ?? {},
    query: {},
    body: event.arguments ?? {},
    params: {},
    tenantContext: { tenantId, source: "jwt-claims", resolvedAt: new Date() },
    authContext: {
      source: "jwt-claims",
      authenticatedAt: new Date(),
      user: { id: userId, email: claim(claims, "email"), role, permissions, source: "jwt-claims" },
    },
  };
}
function input(args: Record<string, unknown>) {
  if (!args.input || typeof args.input !== "object" || Array.isArray(args.input))
    throw new ValidationError([{ field: "input", message: "input is required" }]);
  return args.input as Record<string, unknown>;
}
function id(args: Record<string, unknown>) {
  if (typeof args.id !== "string" || !args.id.trim())
    throw new ValidationError([{ field: "id", message: "id is required" }]);
  return args.id.trim();
}
function filter(args: Record<string, unknown>) {
  return args.filter && typeof args.filter === "object" && !Array.isArray(args.filter)
    ? args.filter
    : undefined;
}
function campusTransferOrchestrator() {
  const env =
    (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env ?? {};
  const stateMachineArn = env.CAMPUS_TRANSFER_STATE_MACHINE_ARN?.trim();
  if (!stateMachineArn) throw new Error("CAMPUS_TRANSFER_STATE_MACHINE_ARN is required");
  const client = new SFNClient({});
  return {
    start: async (payload: { transferId: string; tenantId: string; financeApproved: boolean }) => {
      const attempt = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
      const executionName =
        `${payload.transferId}-${payload.financeApproved ? "approved" : "run"}-${attempt}`
          .replace(/[^A-Za-z0-9-_]/g, "-")
          .slice(0, 80);
      const response = await client.send(
        new StartExecutionCommand({
          stateMachineArn,
          name: executionName,
          input: JSON.stringify(payload),
        }),
      );
      if (!response.executionArn) throw new Error("Step Functions did not return an execution ARN");
      return { executionArn: response.executionArn };
    },
  };
}

export async function handleAcademicsGraphql(event: Event): Promise<unknown> {
  const ctx = context(event);
  await hydrateConfiguredAuthorization(ctx);
  requireWorkspaceOperationPermission(event.info.fieldName, ctx);
  const args = event.arguments ?? {};
  switch (event.info.fieldName) {
    case "curricula":
      return listCurricula(ctx, filter(args));
    case "academicOfferings":
      return listAcademicOfferings(ctx, filter(args));
    case "degreeBatches":
      return listDegreeBatches(id(args), ctx);
    case "degreeAcademicRecord":
      return academicRecord(id(args), ctx);
    case "recordDegreeBacklog":
      return recordBacklog(input(args), ctx);
    case "enrollmentHistory":
      return enrollmentHistory(id(args), ctx);
    case "degreeHistory":
      return degreeHistory(id(args), ctx);
    case "saveDegreeBatch":
      return saveDegreeBatch(input(args), ctx);
    case "academicPrograms":
      return listPrograms(ctx, undefined, filter(args));
    case "academicClasses":
      return listClasses(ctx, undefined, filter(args));
    case "academicSections":
      return listSections(ctx, undefined, filter(args));
    case "academicSubjects":
      return listSubjects(ctx, undefined, filter(args));
    case "subjectCatalogue":
      return listSubjectCatalogue(ctx, filter(args));
    case "subjectCatalogueItem":
      return getSubjectCatalogue(id(args), ctx);
    case "curriculumSubjects":
      return listCurriculumSubjects(ctx, filter(args));
    case "subjectComponents":
      return listSubjectComponents(
        ctx,
        typeof args.curriculumSubjectId === "string" ? args.curriculumSubjectId : undefined,
      );
    case "academicYearSubjectPlans":
      return listSubjectPlans(ctx, (filter(args) ?? {}) as Record<string, unknown>);
    case "sectionSubjectExceptions":
      return listDeliveryRecords(
        "section_subject_exceptions",
        "section-subject-exception",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "subjectChoiceGroups":
      return listDeliveryRecords(
        "subject_choice_groups",
        "subject-choice-group",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "studentSubjectChoices":
      return listDeliveryRecords(
        "student_subject_choices",
        "student-subject-choice",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "teachingGroups":
      return listDeliveryRecords(
        "teaching_groups",
        "teaching-group",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "teachingGroupMemberships":
      return listDeliveryRecords(
        "teaching_group_memberships",
        "teaching-group",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "subjectBatches":
      return listDeliveryRecords(
        "subject_batches",
        "subject-batch",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "subjectBatchMemberships":
      return listDeliveryRecords(
        "subject_batch_memberships",
        "subject-batch",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "subjectOfferings":
      return listSubjectOfferingRecords((filter(args) ?? {}) as Record<string, unknown>, ctx);
    case "parallelTimetableBlocks":
      return listDeliveryRecords(
        "parallel_timetable_blocks",
        "timetable",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "employeeCampusAssignments":
      return listFacultyRecords(
        "employee_campus_assignments",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "teacherSubjectEligibility":
      return listFacultyRecords(
        "teacher_subject_eligibility",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "offeringTeacherAssignments":
      return listFacultyRecords(
        "teaching_assignments_v2",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "academicResponsibilities":
      return listFacultyRecords(
        "academic_responsibilities",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "teacherAvailability":
      return listFacultyRecords(
        "teacher_availability",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "teacherWorkloadPolicies":
      return listFacultyRecords(
        "teacher_workload_policies",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "facultyWorkload":
      return facultyWorkload(id({ id: args.employeeId }), ctx);
    case "teacherWorkloadWorkspace":
      return getTeacherWorkloadWorkspace(input(args), ctx);
    case "teacherClassWorkspace":
      return getTeacherClassWorkspace(input(args), ctx);
    case "teacherAttendanceHistory":
      return listTeacherAttendanceHistory(input(args), ctx);
    case "teacherMarksHistory":
      return listTeacherMarksHistory(input(args), ctx);
    case "teacherMentees":
      return listTeacherMentees(input(args), ctx);
    case "teacherMenteeWorkspace":
      return getTeacherMenteeWorkspace(input(args), ctx);
    case "teacherSectionWorkspace":
      return getTeacherSectionWorkspace(input(args), ctx);
    case "teacherSectionExaminationWorkspace":
      return getTeacherSectionExaminationWorkspace(input(args), ctx);
    case "teacherDepartmentWorkspace":
      return getTeacherDepartmentWorkspace(input(args), ctx);
    case "teacherCoordinationWorkspace":
      return getTeacherCoordinationWorkspace(input(args), ctx);
    case "teacherLeadershipWorkspace":
      return getTeacherLeadershipWorkspace(input(args), ctx);
    case "teacherAttendanceWorkspace":
      return getTeacherAttendanceWorkspace(input(args), ctx);
    case "studentAcademicProgress":
      return getStudentAcademicProgress(input(args), ctx);
    case "assessmentDefinitions":
      return listAssessmentDefinitions(input(args), ctx);
    case "assessmentDefinitionPage":
      return listAssessmentDefinitionPage(input(args), ctx);
    case "examinationEventPage":
      return listExaminationEventPage(input(args), ctx);
    case "examinationEventWorkspace":
      return getExaminationEventWorkspace(
        { id: id(args), includeLetterhead: args.includeLetterhead === true },
        ctx,
      );
    case "generateExaminationOperationsReport":
      return generateExaminationOperationsReport({ eventId: args.eventId }, ctx);
    case "examinationSchemePage":
      return listExaminationSchemePage(input(args), ctx);
    case "examinationRosterWorkspace":
      return getExaminationRosterWorkspace(input(args), ctx);
    case "examinationLogisticsWorkspace":
      return getExaminationLogisticsWorkspace(input(args), ctx);
    case "examinationAttendanceWorkspace":
      return getExaminationAttendanceWorkspace(input(args), ctx);
    case "examinationMarksWorkspace":
      return getExaminationMarksWorkspace(input(args), ctx);
    case "examinationEvaluatorQueue":
      return getExaminationEvaluatorQueue(input(args), ctx);
    case "examinationMarkReviewQueue":
      return getExaminationMarkReviewQueue(input(args), ctx);
    case "examinationResultsWorkspace":
      return getExaminationResultsWorkspace(input(args), ctx);
    case "examinationResultRunHistory":
      return getExaminationResultRunHistory(input(args), ctx);
    case "teacherMarksWorkspace":
      return getTeacherMarksWorkspace(input(args), ctx);
    case "marksModerationQueue":
      return getMarksModerationQueue(input(args), ctx);
    case "teacherDailyStudentUpdates":
      return listTeacherDailyStudentUpdates(input(args), ctx);
    case "teacherLessonPlans":
      return listTeacherLessonPlans(input(args), ctx);
    case "teacherDiaryEntries":
      return listTeacherDiaryEntries(input(args), ctx);
    case "teacherResources":
      return listTeacherResources(input(args), ctx);
    case "teacherPracticeQuestions":
      return listPracticeQuestions(input(args), ctx);
    case "saveTeacherPracticeQuestion":
      return savePracticeQuestion(input(args), ctx);
    case "scheduleTeacherPractice":
      return schedulePractice(input(args), ctx);
    case "teacherCoursework":
      return listTeacherCoursework(input(args), ctx);
    case "teacherCourseworkSubmissions":
      return listTeacherCourseworkSubmissions(input(args), ctx);
    case "teacherAcademicDoubts":
      return listTeacherAcademicDoubts(input(args), ctx);
    case "academicRooms":
      return listTimetableRecords("rooms", (filter(args) ?? {}) as Record<string, unknown>, ctx);
    case "campusTravelRules":
      return listTimetableRecords(
        "campus_travel_rules",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "timetablePeriodSets":
      return listTimetableRecords(
        "timetable_period_sets",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "timetablePeriodSlots":
      return listTimetableRecords(
        "timetable_period_slots",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "timetableVersions":
      return listTimetableRecords(
        "timetable_versions",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "timetableEntries":
      return listTimetableRecords(
        "timetable_entries",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "timetableReadiness":
      return timetableReadiness(id({ id: args.campusId }), id({ id: args.academicYearId }), ctx);
    case "timetableValidationRuns":
      return listTimetableRecords(
        "timetable_validation_runs",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "timetableConflicts":
      return listTimetableRecords(
        "timetable_conflicts",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "timetableConstraints":
      return listTimetableRecords(
        "timetable_constraints",
        (filter(args) ?? {}) as Record<string, unknown>,
        ctx,
      );
    case "classSetupWorkspace":
      return getClassSetupWorkspace(input(args), ctx);
    case "teachingAssignments":
      return listTeachingAssignments(ctx, filter(args));
    case "students":
      return listStudents(ctx, filter(args));
    case "studentPage":
      return listStudentPage(ctx, filter(args));
    case "studentLookupPage":
      return listStudentLookupPage(ctx, filter(args));
    case "student":
      return getStudent(id(args), ctx);
    case "studentByAdmissionApplicationId":
      return getStudentByAdmissionApplicationId(id(args), ctx);
    case "studentDocuments":
      return listStudentDocuments(filter(args), ctx);
    case "studentDocumentPage":
      return listStudentDocumentPage(filter(args), ctx);
    case "studentDocument":
      return getStudentDocument(id(args), ctx);
    case "studentNotes":
      return listStudentNotes(id(args), ctx);
    case "campusTransfers":
      return listCampusTransfers(id({ id: args.studentId }), ctx);
    case "campusTransferPage":
      return listCampusTransferPage((filter(args) ?? {}) as never, ctx);
    case "campusTransfer":
      return getCampusTransfer(id(args), ctx);
    case "changeStudentEnrollment":
      return changeStudentEnrollment(id(args), input(args), ctx);
    case "updateStudent":
      return updateStudent(id(args), input(args), ctx);
    case "setClassRepresentative":
      return setClassRepresentative(input(args), ctx);
    case "generateClassRegistrationNumbers":
      return generateClassRegistrationNumbers(input(args), ctx);
    case "generateSectionRollNumbers":
      return generateSectionRollNumbers(input(args), ctx);
    case "createCampusTransfer":
      return createCampusTransfer(input(args), ctx, { orchestrator: campusTransferOrchestrator() });
    case "approveCampusTransfer":
      return approveCampusTransfer(id(args), ctx, { orchestrator: campusTransferOrchestrator() });
    case "retryCampusTransfer":
      return retryCampusTransfer(id(args), ctx, { orchestrator: campusTransferOrchestrator() });
    case "cancelCampusTransfer":
      return cancelCampusTransfer(
        id(args),
        typeof args.reason === "string" ? args.reason : "",
        ctx,
      );
    case "createCurriculum":
      return createCurriculum(input(args), ctx);
    case "updateCurriculum":
      return updateCurriculum(id(args), input(args), ctx);
    case "deactivateCurriculum":
      return deactivateCurriculum(id(args), ctx);
    case "createAcademicOffering":
      return createAcademicOffering(input(args), ctx);
    case "updateAcademicOffering":
      return updateAcademicOffering(id(args), input(args), ctx);
    case "deactivateAcademicOffering":
      return deactivateAcademicOffering(id(args), ctx);
    case "createAcademicProgram":
      return createProgram(input(args), ctx);
    case "updateAcademicProgram":
      return updateProgram(id(args), input(args), ctx);
    case "deactivateAcademicProgram":
      return deactivateProgram(id(args), ctx);
    case "createAcademicClass":
      return createClass(input(args), ctx);
    case "updateAcademicClass":
      return updateClass(id(args), input(args), ctx);
    case "deactivateAcademicClass":
      return deactivateClass(id(args), ctx);
    case "createAcademicSection":
      return createSection(input(args), ctx);
    case "updateAcademicSection":
      return updateSection(id(args), input(args), ctx);
    case "deactivateAcademicSection":
      return deactivateSection(id(args), ctx);
    case "createAcademicSubject":
      return createSubject(input(args), ctx);
    case "updateAcademicSubject":
      return updateSubject(id(args), input(args), ctx);
    case "deactivateAcademicSubject":
      return deactivateSubject(id(args), ctx);
    case "createSubjectCatalogueItem":
      return createSubjectCatalogue(input(args), ctx);
    case "updateSubjectCatalogueItem":
      return updateSubjectCatalogue(id(args), input(args), ctx);
    case "deactivateSubjectCatalogueItem":
      return deactivateSubjectCatalogue(
        id(args),
        typeof args.reason === "string" ? args.reason : "",
        ctx,
      );
    case "createCurriculumSubject":
      return createCurriculumSubject(input(args), ctx);
    case "updateCurriculumSubject":
      return updateCurriculumSubject(id(args), input(args), ctx);
    case "deactivateCurriculumSubject":
      return deactivateCurriculumSubject(
        id(args),
        typeof args.reason === "string" ? args.reason : "",
        ctx,
      );
    case "createSubjectComponent":
      return createSubjectComponent(input(args), ctx);
    case "deactivateSubjectComponent":
      return deactivateSubjectComponent(
        id(args),
        typeof args.reason === "string" ? args.reason : "",
        ctx,
      );
    case "createAcademicYearSubjectPlan":
      return createSubjectPlan(input(args), ctx);
    case "activateAcademicYearSubjectPlan":
      return activateSubjectPlan(id(args), ctx);
    case "createSectionSubjectException":
      return createSectionSubjectException(input(args), ctx);
    case "createSubjectChoiceGroup":
      return createSubjectChoiceGroup(input(args), ctx);
    case "selectStudentSubject":
      return selectStudentSubject(input(args), ctx);
    case "createTeachingGroup":
      return createTeachingGroupRecord(input(args), ctx);
    case "addTeachingGroupMembership":
      return addTeachingGroupMembership(input(args), ctx);
    case "createSubjectBatch":
      return createSubjectBatch(input(args), ctx);
    case "addSubjectBatchMembership":
      return addSubjectBatchMembership(input(args), ctx);
    case "createSubjectOffering":
      return createSubjectOfferingRecord(input(args), ctx);
    case "createParallelTimetableBlock":
      return createParallelBlockRecord(input(args), ctx);
    case "assignEmployeeCampus":
      return assignEmployeeCampus(input(args), ctx);
    case "addTeacherEligibility":
      return addTeacherEligibility(input(args), ctx);
    case "assignOfferingTeacher":
      return assignOfferingTeacher(input(args), ctx);
    case "addAcademicResponsibility":
      return addAcademicResponsibility(input(args), ctx);
    case "setTeacherAvailability":
      return setTeacherAvailability(input(args), ctx);
    case "saveTeacherWorkloadPolicy":
      return saveWorkloadPolicy(input(args), ctx);
    case "saveTeacherAttendance":
      return saveTeacherAttendance(input(args), ctx);
    case "correctTeacherAttendance":
      return correctTeacherAttendance(input(args), ctx);
    case "createTeacherAttendanceSession":
      return createTeacherAttendanceSession(input(args), ctx);
    case "saveAssessmentDefinition":
      return saveAssessmentDefinition(input(args), ctx);
    case "deleteAssessmentDefinition":
      return deleteAssessmentDefinition(input(args), ctx);
    case "setAssessmentDefinitionStatus":
      return setAssessmentDefinitionStatus(input(args), ctx);
    case "saveExaminationEvent":
      return saveExaminationEvent(input(args), ctx);
    case "deleteExaminationEvent":
      return deleteExaminationEvent(input(args), ctx);
    case "transitionExaminationEvent":
      return transitionExaminationEvent(input(args), ctx);
    case "saveExaminationScheme":
      return saveExaminationScheme(input(args), ctx);
    case "transitionExaminationScheme":
      return transitionExaminationScheme(input(args), ctx);
    case "freezeExaminationRoster":
      return freezeExaminationRoster(input(args), ctx);
    case "amendExaminationRoster":
      return amendExaminationRoster(input(args), ctx);
    case "saveExaminationLogistics":
      return saveExaminationLogistics(input(args), ctx);
    case "generateExaminationSeating":
      return generateExaminationSeating(input(args), ctx);
    case "saveExaminationAttendance":
      return saveExaminationAttendance(input(args), ctx);
    case "saveExaminationMarks":
      return saveExaminationMarks(input(args), ctx);
    case "submitExaminationMarkSheet":
      return submitExaminationMarkSheet(input(args), ctx);
    case "reviewExaminationMarkSheet":
      return reviewExaminationMarkSheet(input(args), ctx);
    case "calculateExaminationResults":
      return calculateExaminationResults(input(args), ctx);
    case "approveExaminationResults":
      return approveExaminationResults(input(args), ctx);
    case "publishExaminationResults":
      return publishExaminationResults(input(args), ctx);
    case "openExaminationCorrection":
      return openExaminationCorrection(input(args), ctx);
    case "decideExaminationCorrection":
      return decideExaminationCorrection(input(args), ctx);
    case "applyExaminationCorrection":
      return applyExaminationCorrection(input(args), ctx);
    case "saveTeacherMarks":
      return saveTeacherMarks(input(args), ctx);
    case "moderateMarksSheet":
      return moderateMarksSheet(input(args), ctx);
    case "saveTeacherDailyStudentUpdate":
      return saveTeacherDailyStudentUpdate(input(args), ctx);
    case "publishTeacherDailyStudentUpdate":
      return publishTeacherDailyStudentUpdate(input(args), ctx);
    case "archiveTeacherDailyStudentUpdate":
      return archiveTeacherDailyStudentUpdate(input(args), ctx);
    case "saveTeacherLessonPlan":
      return saveTeacherLessonPlan(input(args), ctx);
    case "setTeacherLessonPlanStatus":
      return setTeacherLessonPlanStatus(input(args), ctx);
    case "saveTeacherDiaryEntry":
      return saveTeacherDiaryEntry(input(args), ctx);
    case "setTeacherDiaryStatus":
      return setTeacherDiaryStatus(input(args), ctx);
    case "saveTeacherResource":
      return saveTeacherResource(input(args), ctx);
    case "archiveTeacherResource":
      return archiveTeacherResource(input(args), ctx);
    case "saveTeacherCoursework":
      return saveTeacherCoursework(input(args), ctx);
    case "setTeacherCourseworkStatus":
      return setTeacherCourseworkStatus(input(args), ctx);
    case "reviewTeacherCourseworkSubmission":
      return reviewTeacherCourseworkSubmission(input(args), ctx);
    case "replyTeacherAcademicDoubt":
      return replyTeacherAcademicDoubt(input(args), ctx);
    case "closeTeacherAcademicDoubt":
      return closeTeacherAcademicDoubt(input(args), ctx);
    case "assignStudentMentor":
      return assignStudentMentor(input(args), ctx);
    case "saveTeacherMentorInteraction":
      return saveTeacherMentorInteraction(input(args), ctx);
    case "setTeacherMentorInteractionStatus":
      return setTeacherMentorInteractionStatus(input(args), ctx);
    case "saveTeacherSectionFollowUp":
      return saveTeacherSectionFollowUp(input(args), ctx);
    case "resolveTeacherSectionFollowUp":
      return resolveTeacherSectionFollowUp(input(args), ctx);
    case "createAcademicRoom":
      return createRoomRecord(input(args), ctx);
    case "createCampusTravelRule":
      return createCampusTravelRule(input(args), ctx);
    case "createTimetablePeriodSet":
      return createPeriodSetRecord(input(args), ctx);
    case "createTimetablePeriodSlot":
      return createPeriodSlotRecord(input(args), ctx);
    case "createTimetableVersion":
      return createTimetableVersion(input(args), ctx);
    case "addTimetableEntry":
      return addTimetableEntry(input(args), ctx);
    case "updateTimetableEntry":
      return updateTimetableEntry(id(args), input(args), ctx);
    case "deactivateTimetableEntry":
      return deactivateTimetableEntry(id(args), ctx);
    case "createTimetableRevision":
      return createTimetableRevision(id(args), ctx);
    case "generateTimetable":
      return generateTimetable(id(args), ctx);
    case "validateTimetable":
      return validateTimetable(id(args), ctx);
    case "publishTimetable":
      return publishTimetable(id(args), id({ id: args.validationRunId }), ctx);
    case "createTimetableConstraint":
      return createTimetableConstraint(input(args), ctx);
    case "resolveTimetableConflict":
      return resolveTimetableConflict(
        id(args),
        typeof args.overrideReason === "string" ? args.overrideReason : undefined,
        ctx,
      );
    case "generateClassTimetable":
      return generateClassTimetable(input(args), ctx);
    case "updateClassSetupSubject":
      return updateClassSetupSubject(input(args), ctx);
    case "removeClassSetupSubject":
      return removeClassSetupSubject(input(args), ctx);
    case "saveClassSetupTiming":
      return saveClassSetupTiming(input(args), ctx);
    case "createTeachingAssignment":
      return createTeachingAssignment(input(args), ctx);
    case "deactivateTeachingAssignment":
      return deactivateTeachingAssignment(id(args), ctx);
    case "issueStudentDocument":
      return issueStudentDocument(input(args), ctx);
    case "revokeStudentDocument":
      return revokeStudentDocument(
        id(args),
        typeof args.reason === "string" ? args.reason : "",
        ctx,
      );
    case "createStudentNote":
      return createStudentNote(id(args), input(args), ctx);
    case "updateStudentNote":
      return updateStudentNote(id(args), input(args), ctx);
    default:
      throw new NotFoundError(`unsupported academics GraphQL field: ${event.info.fieldName}`);
  }
}

export async function handler(event: Event): Promise<unknown> {
  try {
    await hydrateAcademicsRuntimeConfig();
    if (event.source === "erp.internal" && event.operation === "MESSAGE_RECIPIENTS") {
      const { messageRecipients } = await import("../modules/admin-dashboard/message-recipients");
      return { result: await messageRecipients(event.payload ?? {}) };
    }
    if (event.source === "erp.internal" && event.operation === "GET_ADMIN_DASHBOARD_SLICE") {
      const tenantId = event.payload?.tenantId;
      const scope = event.payload?.scope;
      if (
        typeof tenantId !== "string" ||
        !scope ||
        typeof scope !== "object" ||
        Array.isArray(scope)
      ) {
        throw new ValidationError([{ field: "payload", message: "dashboard scope is required" }]);
      }
      return {
        result: await readAcademicsDashboardSlice(tenantId.trim(), scope as never),
      };
    }
    if (event.source === "erp.internal" && event.operation === "GET_STUDENT_FINANCE_CONTEXT") {
      const tenantId = event.payload?.tenantId;
      const studentId = event.payload?.studentId;
      if (typeof tenantId !== "string" || typeof studentId !== "string") {
        throw new ValidationError([
          { field: "context", message: "tenantId and studentId are required" },
        ]);
      }
      const students = await studentRepository();
      const record = await students.getById(tenantId.trim(), studentId.trim());
      if (!record) throw new NotFoundError("student was not found");
      const classId =
        typeof event.payload?.classId === "string"
          ? event.payload.classId
          : record.enrollment.classId;
      const sectionId =
        typeof event.payload?.sectionId === "string"
          ? event.payload.sectionId
          : record.enrollment.sectionId;
      const [academicClass, section] = await Promise.all([
        classId ? classRepository.getById(tenantId.trim(), classId) : null,
        sectionId ? sectionRepository.getById(tenantId.trim(), sectionId) : null,
      ]);
      const program = academicClass
        ? await programRepository.getById(tenantId.trim(), academicClass.programId)
        : null;
      return {
        result: {
          admissionNumber: record.student.admissionNumber,
          dateOfBirth: record.student.dateOfBirth?.toISOString(),
          className: academicClass?.name,
          sectionName: section?.name,
          ...(program && academicClass && program.campusId === academicClass.campusId
            ? { academicUnitId: program.academicUnitId }
            : {}),
        },
      };
    }
    if (event.source === "erp.internal" && event.operation === "GET_FINANCE_CLASS_SECTION_NAMES") {
      const tenantId = event.payload?.tenantId;
      const entries = event.payload?.entries;
      if (
        typeof tenantId !== "string" ||
        !Array.isArray(entries) ||
        entries.length > 100 ||
        entries.some(
          (entry) =>
            !entry ||
            typeof entry !== "object" ||
            typeof (entry as Record<string, unknown>).classId !== "string" ||
            !(entry as Record<string, unknown>).classId ||
            ((entry as Record<string, unknown>).sectionId !== undefined &&
              typeof (entry as Record<string, unknown>).sectionId !== "string"),
        )
      ) {
        throw new ValidationError([
          {
            field: "entries",
            message: "up to 100 valid class and section references are required",
          },
        ]);
      }
      const names = await Promise.all(
        entries.map(async (entry) => {
          const value = entry as { classId: string; sectionId?: string };
          const [academicClass, section] = await Promise.all([
            classRepository.getById(tenantId.trim(), value.classId.trim()),
            value.sectionId
              ? sectionRepository.getById(tenantId.trim(), value.sectionId.trim())
              : null,
          ]);
          return {
            classId: value.classId,
            ...(value.sectionId ? { sectionId: value.sectionId } : {}),
            ...(academicClass?.name ? { className: academicClass.name } : {}),
            ...(section?.name ? { sectionName: section.name } : {}),
          };
        }),
      );
      return { result: names };
    }
    if (
      event.source === "erp.internal" &&
      event.operation === "GET_ADMISSIONS_PLACEMENT_REFERENCE"
    ) {
      const tenantId = event.payload?.tenantId;
      const classId = event.payload?.classId;
      const sectionId = event.payload?.sectionId;
      if (
        typeof tenantId !== "string" ||
        !tenantId.trim() ||
        typeof classId !== "string" ||
        !classId.trim() ||
        (sectionId !== undefined && typeof sectionId !== "string")
      ) {
        throw new ValidationError([
          {
            field: "placement",
            message:
              "tenantId and classId are required. Provide a valid section ID when selecting a section.",
          },
        ]);
      }
      const [academicClass, section] = await Promise.all([
        classRepository.getById(tenantId.trim(), classId.trim()),
        sectionId?.trim() ? sectionRepository.getById(tenantId.trim(), sectionId.trim()) : null,
      ]);
      return {
        result: {
          academicClass: academicClass
            ? {
                id: academicClass.id,
                campusId: academicClass.campusId,
                programId: academicClass.programId,
                status: academicClass.status,
              }
            : null,
          section: section
            ? {
                id: section.id,
                campusId: section.campusId,
                programId: section.programId,
                classId: section.classId,
                status: section.status,
              }
            : null,
        },
      };
    }
    if (
      event.source === "erp.internal" &&
      event.operation === "GET_ADMISSIONS_CLASS_SCOPE_REFERENCES"
    ) {
      const tenantId = event.payload?.tenantId;
      const campusIds = event.payload?.campusIds;
      const programIds = event.payload?.programIds;
      if (
        typeof tenantId !== "string" ||
        !Array.isArray(campusIds) ||
        campusIds.length > 100 ||
        campusIds.some((campusId) => typeof campusId !== "string" || !campusId.trim()) ||
        !Array.isArray(programIds) ||
        programIds.length > 200 ||
        programIds.some((programId) => typeof programId !== "string" || !programId.trim())
      ) {
        throw new ValidationError([
          {
            field: "scope",
            message: "tenantId, up to 100 campus IDs, and up to 200 program IDs are required",
          },
        ]);
      }
      const classes = await Promise.all(
        [...new Set(campusIds.map((campusId) => campusId.trim()))].map((campusId) =>
          classRepository.list(tenantId.trim(), { campusId }),
        ),
      );
      const allowedPrograms = new Set(programIds.map((programId) => programId.trim()));
      return {
        result: {
          classes: classes
            .flat()
            .filter(({ programId }) => allowedPrograms.has(programId))
            .map(({ id, campusId, programId }) => ({ id, campusId, programId })),
        },
      };
    }
    if (event.source === "erp.internal" && event.operation === "GET_STUDENT_ACCESS_CONTEXT") {
      const tenantId = event.payload?.tenantId;
      const studentId = event.payload?.studentId;
      if (typeof tenantId !== "string" || typeof studentId !== "string") {
        throw new ValidationError([
          { field: "context", message: "tenantId and studentId are required" },
        ]);
      }
      const students = await studentRepository();
      const record = await students.getById(tenantId.trim(), studentId.trim());
      if (!record) throw new NotFoundError("student was not found");
      const placement =
        event.payload?.includeYears === true
          ? await portalPlacement(students, record, await portalYears(tenantId.trim()))
          : undefined;
      const employeeId = event.payload?.classTeacherEmployeeId;
      const classTeacherAccess =
        typeof employeeId === "string" &&
        record.student.status === "ACTIVE" &&
        record.enrollment.status === "ACTIVE" &&
        (await ownsCurrentSection(tenantId.trim(), employeeId, record.enrollment));
      return {
        result: {
          ...(placement
            ? {
                degreeYearIds: [...new Set(placement.history.map((e) => e.academicYearId))],
                portalYearActive: !!placement.active,
              }
            : {}),
          ...(classTeacherAccess
            ? { classTeacherAccess: true, programId: record.enrollment.programId }
            : {}),
          studentId: record.student.id,
          name: record.student.name,
          ...(record.student.email ? { email: record.student.email } : {}),
          registrationNumber: record.student.registrationNumber,
          campusId: record.enrollment.campusId,
          academicYearId: placement?.enrollment.academicYearId ?? record.enrollment.academicYearId,
          classId: record.enrollment.classId,
          ...(record.enrollment.sectionId ? { sectionId: record.enrollment.sectionId } : {}),
          guardian: record.student.guardian,
        },
      };
    }
    if (event.source === "erp.internal" && event.operation === "SUBMIT_PRACTICE_RESPONSE")
      return { result: await submitPracticeResponse(event.payload ?? {}) };
    if (event.source === "erp.internal" && event.operation === "GET_PORTAL_SEMESTER_ATTENDANCE") {
      const { tenantId, studentId, semesterId } = event.payload ?? {};
      if (
        typeof tenantId !== "string" ||
        typeof studentId !== "string" ||
        typeof semesterId !== "string"
      )
        throw new ForbiddenError("A linked student and semester are required.");
      return { result: await getPortalSemesterAttendance(tenantId, studentId, semesterId) };
    }
    if (event.source === "erp.internal" && event.operation === "GET_STUDENT_PORTAL_CONTEXT") {
      const tenantId = event.payload?.tenantId;
      const studentId = event.payload?.studentId;
      if (typeof tenantId !== "string" || typeof studentId !== "string") {
        throw new ValidationError([
          { field: "context", message: "tenantId and studentId are required" },
        ]);
      }
      return {
        result: await getStudentPortalContext(tenantId, studentId, {
          academicYears: await portalYears(tenantId.trim()),
        }),
      };
    }
    return await handleAcademicsGraphql(event);
  } catch (error) {
    const candidate = error as { name?: string; message?: string; details?: unknown };
    console.error("academics GraphQL operation failed", {
      fieldName: event.info?.fieldName ?? event.operation,
      errorName: candidate.name,
      message: candidate.message,
      details: candidate.details,
    });
    throw toGraphqlError(error, event.request?.headers?.["x-amzn-trace-id"]);
  }
}
