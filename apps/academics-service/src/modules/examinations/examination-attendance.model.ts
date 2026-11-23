export type ExaminationAttendanceStatus =
  | "PRESENT"
  | "ABSENT"
  | "LATE"
  | "EXEMPT"
  | "MALPRACTICE"
  | "INTERRUPTED";

export interface ExaminationAttendanceHistoryEntry {
  version: number;
  action: "MARKED" | "CORRECTED";
  previousStatus?: ExaminationAttendanceStatus;
  status: ExaminationAttendanceStatus;
  actorId: string;
  occurredAt: string;
  reason?: string;
}

export interface ExaminationAttendanceRecord {
  id: string;
  tenantId: string;
  eventId: string;
  paperId: string;
  candidateId: string;
  studentId: string;
  status: ExaminationAttendanceStatus;
  lateMinutes?: number;
  note?: string;
  version: number;
  history: ExaminationAttendanceHistoryEntry[];
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

export interface ExaminationAttendanceCandidate {
  id: string;
  studentId: string;
  studentName: string;
  admissionNumber: string;
  registrationNumber: string;
  classId: string;
  sectionId?: string;
  rollNumber?: string;
  roomCode?: string;
  seatLabel?: string;
  attendance?: ExaminationAttendanceRecord | null;
}

export interface ExaminationAttendanceWorkspace {
  eventId: string;
  paperId: string;
  eventStatus: string;
  canMark: boolean;
  candidates: {
    items: ExaminationAttendanceCandidate[];
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  summary: {
    candidateCount: number;
    recordedCount: number;
    pendingCount: number;
    counts: Array<{ status: ExaminationAttendanceStatus; count: number }>;
  };
}

export interface ExaminationAttendanceSaveResult {
  candidateId: string;
  saved: boolean;
  attendance?: ExaminationAttendanceRecord;
  message?: string;
}

export interface ExaminationAttendanceBatchResult {
  savedCount: number;
  rejectedCount: number;
  results: ExaminationAttendanceSaveResult[];
}
