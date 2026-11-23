export type ExaminationRosterStatus = "FROZEN" | "AMENDED";
export type ExaminationCandidateStatus = "ACTIVE" | "WITHDRAWN";

export interface ExaminationCandidateHistoryEntry {
  version: number;
  action: "FROZEN" | "ADDED" | "WITHDRAWN";
  actorId: string;
  occurredAt: string;
  reason?: string;
}

export interface ExaminationRosterRecord {
  id: string;
  tenantId: string;
  eventId: string;
  campusId: string;
  academicYearId: string;
  status: ExaminationRosterStatus;
  version: number;
  candidateCount: number;
  frozenBy: string;
  frozenAt: string;
  history: Array<{
    version: number;
    action: string;
    actorId: string;
    occurredAt: string;
    reason?: string;
  }>;
  updatedAt: string;
}

export interface ExaminationCandidateRecord {
  id: string;
  tenantId: string;
  eventId: string;
  rosterId: string;
  enrollmentId: string;
  studentId: string;
  campusId: string;
  academicYearId: string;
  programId: string;
  classId: string;
  sectionId?: string;
  studentName: string;
  admissionNumber: string;
  registrationNumber: string;
  rollNumber?: string;
  status: ExaminationCandidateStatus;
  version: number;
  history: ExaminationCandidateHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface ExaminationCandidatePage {
  items: ExaminationCandidateRecord[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
