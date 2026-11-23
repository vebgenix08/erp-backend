import type { RequestContext } from "@school-erp/api";
import { requirePermission } from "@school-erp/auth";

const workspaceOperationPermissions: Readonly<Record<string, string>> = {
  teacherWorkloadWorkspace: "academics.teacher-workload.read",
  teacherClassWorkspace: "academics.classes.read",
  teacherAttendanceHistory: "academics.attendance.read",
  teacherMarksHistory: "academics.assessment.read",
  teacherMentees: "academics.student-note.read",
  teacherMenteeWorkspace: "academics.student-note.read",
  teacherSectionWorkspace: "academics.sections.read",
  teacherDepartmentWorkspace: "academics.faculty-planning.read",
  teacherCoordinationWorkspace: "academics.faculty-planning.read",
  teacherLeadershipWorkspace: "academics.faculty-planning.read",
  teacherAttendanceWorkspace: "academics.attendance.read",
  studentAcademicProgress: "academics.student.read",
  assessmentDefinitions: "academics.assessment.read",
  assessmentDefinitionPage: "academics.assessment.read",
  examinationEventPage: "academics.examination.read",
  examinationEventWorkspace: "academics.examination.read",
  examinationSchemePage: "academics.examination.read",
  examinationRosterWorkspace: "academics.examination.read",
  examinationLogisticsWorkspace: "academics.examination.read",
  teacherMarksWorkspace: "academics.assessment.read",
  marksModerationQueue: "academics.marks.approve",
  teacherDailyStudentUpdates: "academics.daily-update.read",
  teacherLessonPlans: "academics.teacher-content.read",
  teacherDiaryEntries: "academics.teacher-content.read",
  teacherResources: "academics.teacher-content.read",
  teacherCoursework: "academics.teacher-content.read",
  teacherCourseworkSubmissions: "academics.teacher-content.read",
  teacherAcademicDoubts: "academics.teacher-content.read",
  saveTeacherAttendance: "academics.attendance.mark",
  saveAssessmentDefinition: "academics.assessment.manage",
  deleteAssessmentDefinition: "academics.assessment.manage",
  setAssessmentDefinitionStatus: "academics.assessment.manage",
  saveExaminationEvent: "academics.examination.manage",
  deleteExaminationEvent: "academics.examination.manage",
  transitionExaminationEvent: "academics.examination.manage",
  saveExaminationScheme: "academics.examination.manage",
  transitionExaminationScheme: "academics.examination.manage",
  freezeExaminationRoster: "academics.examination.manage",
  amendExaminationRoster: "academics.examination.manage",
  saveExaminationLogistics: "academics.examination.manage",
  generateExaminationSeating: "academics.examination.manage",
  saveTeacherMarks: "academics.marks.record",
  moderateMarksSheet: "academics.marks.approve",
  saveTeacherDailyStudentUpdate: "academics.daily-update.create",
  publishTeacherDailyStudentUpdate: "academics.daily-update.publish",
  archiveTeacherDailyStudentUpdate: "academics.daily-update.archive",
  saveTeacherLessonPlan: "academics.teacher-content.manage",
  setTeacherLessonPlanStatus: "academics.teacher-content.manage",
  saveTeacherDiaryEntry: "academics.teacher-content.manage",
  setTeacherDiaryStatus: "academics.teacher-content.manage",
  saveTeacherResource: "academics.teacher-content.manage",
  archiveTeacherResource: "academics.teacher-content.manage",
  saveTeacherCoursework: "academics.teacher-content.manage",
  setTeacherCourseworkStatus: "academics.teacher-content.manage",
  reviewTeacherCourseworkSubmission: "academics.teacher-content.manage",
  replyTeacherAcademicDoubt: "academics.teacher-content.manage",
  closeTeacherAcademicDoubt: "academics.teacher-content.manage",
  assignStudentMentor: "academics.mentoring.assign",
  saveTeacherMentorInteraction: "academics.student-note.create",
  setTeacherMentorInteractionStatus: "academics.student-note.update",
  saveTeacherSectionFollowUp: "academics.student-note.create",
  resolveTeacherSectionFollowUp: "academics.student-note.update",
};

export function requiredWorkspaceOperationPermission(fieldName: string): string | undefined {
  return workspaceOperationPermissions[fieldName];
}

export function requireWorkspaceOperationPermission(
  fieldName: string,
  context: RequestContext,
): void {
  const permission = requiredWorkspaceOperationPermission(fieldName);
  if (permission) requirePermission(context.authContext, permission);
}
