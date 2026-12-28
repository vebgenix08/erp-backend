export type StudentStatus = "ACTIVE" | "INACTIVE" | "GRADUATED" | "TRANSFERRED";
export type EnrollmentStatus =
  | "ACTIVE"
  | "COMPLETED"
  | "CANCELLED"
  | "ON_BREAK"
  | "WITHDRAWN"
  | "FINISHED"
  | "INTERRUPTED";
export type StudentGender = "MALE" | "FEMALE" | "OTHER";
export interface GuardianSnapshot {
  name?: string;
  phone?: string;
  relation?: string;
}
export interface StudentRecord {
  id: string;
  tenantId: string;
  admissionApplicationId: string;
  admissionNumber: string;
  registrationNumber: string;
  name: string;
  dateOfBirth?: Date;
  gender?: StudentGender;
  phone: string;
  email?: string;
  address?: string;
  guardian: GuardianSnapshot;
  status: StudentStatus;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}
export type PromotionOutcome = "PROMOTE" | "REPEAT" | "CUSTOM";
export interface EnrollmentRecord {
  promotion?: { fromEnrollmentId: string; outcome: PromotionOutcome; reason: string };
  exit?: { by: string; reason: string; at: string };
  degree?: import("../degree/degree.service").DegreePlacement;
  id: string;
  tenantId: string;
  studentId: string;
  campusId: string;
  academicYearId: string;
  programId: string;
  classId: string;
  sectionId?: string;
  rollNumber?: string;
  isClassRepresentative?: boolean;
  status: EnrollmentStatus;
  enrolledAt: Date;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}
export interface CreateStudentFromAdmissionInput {
  admissionApplicationId: string;
  admissionNumber: string;
  campusId: string;
  academicYearId: string;
  classId: string;
  sectionId?: string;
  studentName: string;
  dateOfBirth?: string;
  gender?: StudentGender;
  phone: string;
  email?: string;
  address?: string;
  parentName?: string;
  parentPhone?: string;
  parentRelation?: string;
  confirmedBy: string;
  confirmedAt: string;
}
export interface StudentWithEnrollment {
  student: StudentRecord;
  enrollment: EnrollmentRecord;
}
export interface ChangeStudentEnrollmentInput {
  withdraw?: boolean;
  promotionOutcome?: PromotionOutcome;
  degreeAction?: "BREAK" | "COMPLETE" | "REPEAT" | "RESUME";
  batchId?: string;
  semesterNumber?: number;
  expectedEnrollmentId?: string;
  campusId: string;
  academicYearId: string;
  classId: string;
  sectionId?: string;
  reason: string;
}
export interface UpdateStudentInput {
  name: string;
  dateOfBirth: string | null;
  gender: StudentGender | null;
  phone: string;
  email: string | null;
  address: string | null;
  guardianName: string;
  guardianPhone: string | null;
  guardianRelation: string | null;
}
export interface UpdateStudentProfile {
  name: string;
  dateOfBirth: Date | null;
  gender: StudentGender | null;
  phone: string;
  email: string | null;
  address: string | null;
  guardian: {
    name?: string;
    phone: string | null;
    relation: string | null;
  };
}
export interface ClassRegistrationNumberingInput {
  campusId: string;
  academicYearId: string;
  classId: string;
  clientRequestId: string;
}
export interface SectionRollNumberingInput extends ClassRegistrationNumberingInput {
  sectionId: string;
  regenerate: boolean;
}

export interface SetClassRepresentativeInput {
  campusId: string;
  academicYearId: string;
  classId: string;
  sectionId: string;
  studentId: string;
}
export interface StudentNumberingBatchResult {
  updated: number;
  skipped: number;
  students: StudentWithEnrollment[];
}
export interface StudentListFilter {
  batchId?: string;
  semesterNumber?: number;
  campusId?: string;
  academicYearId?: string;
  classId?: string;
  sectionId?: string;
  status?: StudentStatus;
  search?: string;
  limit?: number;
  offset?: number;
  page?: number;
  pageSize?: number;
  sortBy?: StudentSortField;
  sortDirection?: SortDirection;
  /** Internal query option: service directory searches must not match private identifiers or contacts. */
  searchNameOnly?: boolean;
}
export type StudentSortField = "name" | "admissionNumber" | "registrationNumber" | "createdAt";
export type SortDirection = "ASC" | "DESC";
export interface StudentPage {
  degreeOptions?: Array<{
    batchId: string;
    batchName: string;
    classId: string;
    semesterNumber: number;
    studyYear: number;
  }>;
  items: StudentWithEnrollment[];
  overall: StudentDirectorySummary;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  sortBy: StudentSortField;
  sortDirection: SortDirection;
}
export interface StudentLookupEntry {
  id: string;
  name: string;
  className: string;
  sectionName?: string;
  status: StudentStatus;
}
export interface StudentLookupPage {
  items: StudentLookupEntry[];
  overall: StudentDirectorySummary;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
export interface StudentDirectorySummary {
  total: number;
  active: number;
  inactive: number;
  missingSection: number;
}
