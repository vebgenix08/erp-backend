export type ExaminationEventType = "INSTITUTION" | "BOARD" | "UNIVERSITY" | "OTHER";
export type ExaminationMode = "ON_CAMPUS" | "ONLINE" | "EXTERNAL";
export type ExaminationEventStatus =
  | "DRAFT"
  | "PLANNED"
  | "VALIDATED"
  | "PUBLISHED"
  | "IN_PROGRESS"
  | "EVALUATION_PENDING"
  | "RESULTS_APPROVED"
  | "RESULTS_PUBLISHED"
  | "CLOSED"
  | "ARCHIVED"
  | "CANCELLED";
export type ExaminationEventAction =
  | "PLAN"
  | "VALIDATE"
  | "PUBLISH"
  | "START"
  | "COMPLETE_CONDUCT"
  | "CANCEL";

export interface ExaminationPaperRecord {
  id: string;
  subjectOfferingId: string;
  schemeComponentId?: string;
  subjectName?: string;
  examinationSchemeId?: string;
  examDate: string;
  startTime: string;
  durationMinutes: number;
  maximumMarks: number;
  passingMarks: number;
}

export interface ExaminationPaperWorkspaceRecord extends ExaminationPaperRecord {
  componentName?: string;
  className?: string;
  sectionName?: string;
}

export interface ExaminationEventHistoryRecord {
  version: number;
  action: string;
  fromStatus?: ExaminationEventStatus;
  toStatus?: ExaminationEventStatus;
  reason?: string;
  actorId: string;
  occurredAt: string;
}

export interface ExaminationEventRecord {
  id: string;
  tenantId: string;
  campusId: string;
  academicYearId: string;
  programIds: string[];
  classIds: string[];
  name: string;
  nameKey: string;
  eventType: ExaminationEventType;
  mode: ExaminationMode;
  examinationSchemeId?: string;
  startDate: string;
  endDate: string;
  attendanceFrom?: string;
  attendanceTo?: string;
  papers: ExaminationPaperRecord[];
  status: ExaminationEventStatus;
  version: number;
  history: ExaminationEventHistoryRecord[];
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

export interface ExaminationEventPage {
  items: ExaminationEventRecord[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface ExaminationEventValidationIssue {
  code: string;
  message: string;
  paperId?: string;
}

export interface ExaminationEventWorkspace {
  event: Omit<ExaminationEventRecord, "papers"> & {
    papers: ExaminationPaperWorkspaceRecord[];
    paperCount: number;
  };
  issues: ExaminationEventValidationIssue[];
  canManage: boolean;
}
