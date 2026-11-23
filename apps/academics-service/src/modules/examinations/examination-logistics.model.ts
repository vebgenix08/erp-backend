export interface ExaminationLogisticsHistoryEntry {
  version: number;
  action: "ROOMS_ASSIGNED" | "STAFF_ASSIGNED" | "LOGISTICS_UPDATED" | "SEATING_GENERATED";
  actorId: string;
  occurredAt: string;
  reason?: string;
}

export interface ExaminationLogisticsRecord {
  id: string;
  tenantId: string;
  eventId: string;
  paperId: string;
  campusId: string;
  roomIds: string[];
  invigilatorEmployeeIds: string[];
  evaluatorEmployeeIds: string[];
  reservationSlots: string[];
  version: number;
  candidateCount: number;
  rosterVersion?: number;
  seatingGeneration?: string;
  seatingRoomIds?: string[];
  seatingGeneratedBy?: string;
  seatingGeneratedAt?: string;
  history: ExaminationLogisticsHistoryEntry[];
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

export interface ExaminationSeatRecord {
  id: string;
  tenantId: string;
  eventId: string;
  paperId: string;
  generation: string;
  candidateId: string;
  studentId: string;
  studentName: string;
  admissionNumber: string;
  registrationNumber: string;
  classId: string;
  sectionId?: string;
  rollNumber?: string;
  roomId: string;
  roomCode: string;
  roomName: string;
  seatLabel: string;
  createdAt: string;
}

export interface ExaminationSeatPage {
  items: ExaminationSeatRecord[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface ExaminationStaffOption {
  id: string;
  fullName: string;
  employeeCode: string;
  staffCategory: "TEACHING" | "NON_TEACHING";
  staffType: string;
}

export interface ExaminationStaffPage {
  items: ExaminationStaffOption[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface ExaminationLogisticsWorkspace {
  eventId: string;
  paperId: string;
  plan: ExaminationLogisticsRecord | null;
  rooms: Array<{
    id: string;
    code: string;
    name: string;
    capacity: number;
    roomType: string;
  }>;
  availableStaff: ExaminationStaffPage;
  availableEvaluators: ExaminationStaffPage;
  activeCandidateCount: number;
  seatingCurrent: boolean;
  seats: ExaminationSeatPage;
}
