import type { ExaminationEventStatus } from "./examinations.model";
import type { ExaminationApprovalRole } from "./examination-schemes.model";

export type ExaminationResultStatus = "PASS" | "FAIL" | "WITHHELD";
export type ExaminationResultRunStatus =
  | "CALCULATING"
  | "APPROVAL_PENDING"
  | "RETURNED"
  | "APPROVED"
  | "PUBLISHED"
  | "SUPERSEDED"
  | "FAILED";
export type ExaminationApprovalStatus = "PENDING" | "APPROVED" | "RETURNED";
export type ExaminationCorrectionStatus =
  | "REQUESTED"
  | "APPROVED"
  | "APPLYING"
  | "REJECTED"
  | "APPLIED";

export interface ExaminationResultComponent {
  componentId: string;
  componentCode: string;
  componentName: string;
  status: "SCORED" | "EXEMPT" | "WITHHELD";
  score?: number;
  maximumMarks: number;
  percentage?: number;
  passed?: boolean;
}

export interface ExaminationSubjectResult {
  courseCode?: string;
  curriculumSubjectId?: string;
  subjectOfferingId: string;
  subjectName: string;
  classesHeld?: number;
  classesAttended?: number;
  credits?: number;
  components: ExaminationResultComponent[];
  percentage?: number;
  grade?: string;
  gradePoint?: number;
  status: ExaminationResultStatus;
}

export interface ExaminationResultRunRecord {
  id: string;
  tenantId: string;
  eventId: string;
  campusId: string;
  academicYearId: string;
  resultVersion: number;
  schemeId: string;
  schemeVersion: number;
  decimalPlaces?: number;
  roundingMode?: import("./examination-schemes.model").ExaminationRoundingMode;
  status: ExaminationResultRunStatus;
  candidateCount: number;
  passedCount: number;
  failedCount: number;
  withheldCount: number;
  resultHash: string;
  sourceMarkVersions: Array<{ paperId: string; sheetVersion: number; markCount: number }>;
  approvalRoles: ExaminationApprovalRole[];
  calculatedBy: string;
  calculatedAt: string;
  approvedAt?: string;
  publishedBy?: string;
  publishedAt?: string;
  correctionCaseId?: string;
  reason?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExaminationResultRecord {
  id: string;
  tenantId: string;
  eventId: string;
  runId: string;
  resultVersion: number;
  candidateId: string;
  studentId: string;
  studentName: string;
  admissionNumber: string;
  registrationNumber: string;
  rollNumber?: string;
  attendanceFrom?: string;
  attendanceTo?: string;
  subjects: ExaminationSubjectResult[];
  percentage?: number;
  grade?: string;
  gradePointAverage?: number;
  cumulativeGradePointAverage?: number;
  programId?: string;
  status: ExaminationResultStatus;
  calculatedAt: string;
}

export interface ExaminationApprovalRecord {
  id: string;
  tenantId: string;
  eventId: string;
  runId: string;
  resultVersion: number;
  sequence: number;
  role: ExaminationApprovalRole;
  status: ExaminationApprovalStatus;
  actorId?: string;
  actedAt?: string;
  reason?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExaminationCorrectionCaseRecord {
  id: string;
  tenantId: string;
  eventId: string;
  campusId: string;
  candidateId: string;
  studentId: string;
  studentName: string;
  admissionNumber: string;
  paperId: string;
  markId: string;
  markSheetId: string;
  requestedBy: string;
  requestedAt: string;
  reason: string;
  status: ExaminationCorrectionStatus;
  appliedMarkStatus?: string;
  appliedScore?: number;
  applicationReason?: string;
  decidedBy?: string;
  decidedAt?: string;
  decisionReason?: string;
  appliedBy?: string;
  appliedAt?: string;
  markVersionBefore?: number;
  markVersionAfter?: number;
  markSheetVersionBefore: number;
  markSheetVersionAfter?: number;
  history: Array<{
    action: string;
    actorId: string;
    occurredAt: string;
    reason?: string;
  }>;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExaminationResultsWorkspace {
  eventId: string;
  eventStatus: ExaminationEventStatus;
  run?: ExaminationResultRunRecord | null;
  approvals: ExaminationApprovalRecord[];
  results: {
    items: ExaminationResultRecord[];
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  corrections: ExaminationCorrectionCaseRecord[];
  canCalculate: boolean;
  canApprove: boolean;
  canPublish: boolean;
  canRequestCorrection: boolean;
}
