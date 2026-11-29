import type { ExaminationEventStatus } from "./examinations.model";

export type ExaminationMarkStatus = "RECORDED" | "ABSENT" | "EXEMPT" | "WITHHELD";
export type ExaminationMarkSheetStatus = "DRAFT" | "SUBMITTED" | "RETURNED" | "APPROVED";

export interface ExaminationMarkHistoryEntry {
  version: number;
  action: "SAVED" | "CORRECTED";
  previousStatus?: ExaminationMarkStatus;
  previousScore?: number;
  status: ExaminationMarkStatus;
  score?: number;
  source: "MANUAL" | "XLSX";
  actorId: string;
  occurredAt: string;
  reason?: string;
  correctionCaseId?: string;
}

export interface ExaminationMarkRecord {
  id: string;
  tenantId: string;
  eventId: string;
  paperId: string;
  candidateId: string;
  studentId: string;
  evaluatorEmployeeId: string;
  schemeComponentId: string;
  status: ExaminationMarkStatus;
  score?: number;
  note?: string;
  version: number;
  history: ExaminationMarkHistoryEntry[];
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

export interface ExaminationMarkSheetHistoryEntry {
  version: number;
  action: "CREATED" | "DRAFT_SAVED" | "SUBMITTED" | "RETURNED" | "APPROVED" | "CORRECTION_APPLIED";
  actorId: string;
  occurredAt: string;
  reason?: string;
  correctionCaseId?: string;
}

export interface ExaminationMarkSheetRecord {
  id: string;
  tenantId: string;
  campusId: string;
  eventId: string;
  paperId: string;
  evaluatorEmployeeIds: string[];
  status: ExaminationMarkSheetStatus;
  version: number;
  candidateCount: number;
  recordedCount: number;
  submittedBy?: string;
  submittedAt?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewReason?: string;
  history: ExaminationMarkSheetHistoryEntry[];
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

export interface ExaminationMarkCandidate {
  id: string;
  studentId: string;
  studentName: string;
  admissionNumber: string;
  registrationNumber: string;
  rollNumber?: string;
  attendanceStatus: string;
  mark?: ExaminationMarkRecord | null;
}

export interface ExaminationMarksWorkspace {
  eventId: string;
  paperId: string;
  eventStatus: ExaminationEventStatus;
  paperMaximumMarks: number;
  passingMarks: number;
  decimalPlaces: number;
  schemeComponentId: string;
  canEdit: boolean;
  canSubmit: boolean;
  canReview: boolean;
  candidates: {
    items: ExaminationMarkCandidate[];
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  summary: {
    candidateCount: number;
    enteredCount: number;
    missingCount: number;
    counts: Array<{ status: ExaminationMarkStatus; count: number }>;
  };
  sheet?: ExaminationMarkSheetRecord | null;
}

export interface ExaminationMarksBatchResult {
  savedCount: number;
  rejectedCount: number;
  results: Array<{
    candidateId: string;
    saved: boolean;
    message?: string;
    mark?: ExaminationMarkRecord;
  }>;
  sheet?: ExaminationMarkSheetRecord;
}

export interface ExaminationMarkQueueItem {
  eventId: string;
  paperId: string;
  eventName: string;
  eventStatus: ExaminationEventStatus;
  subjectName: string;
  className?: string;
  sectionName?: string;
  examDate: string;
  startTime: string;
  paperMaximumMarks: number;
  candidateCount: number;
  enteredCount: number;
  missingCount: number;
  sheetStatus: ExaminationMarkSheetStatus | "NOT_STARTED";
  sheetVersion: number;
}

export interface ExaminationMarkQueuePage {
  items: ExaminationMarkQueueItem[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
