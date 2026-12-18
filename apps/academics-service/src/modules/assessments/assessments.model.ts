export type AssessmentDefinitionStatus = "DRAFT" | "OPEN" | "CLOSED";
export type AssessmentScoringMode = "MARKS" | "RUBRIC";
export type AssessmentDeliveryMode = "ONLINE" | "OFFLINE" | "EXTERNAL";
export type AssessmentKind = "EXAMINATION" | "INSTITUTION_TEST";
export type MarksSheetStatus = "DRAFT" | "SUBMITTED" | "CHANGES_REQUESTED" | "APPROVED" | "LOCKED";
export type StudentMarkStatus = "NOT_RECORDED" | "RECORDED" | "ABSENT";

export interface AssessmentGradeBand {
  code: string;
  label: string;
  minimumPercentage: number;
  maximumPercentage: number;
  gradePoint?: number;
}

export interface AssessmentRubricCriterion {
  id: string;
  name: string;
  description?: string;
  maximumMarks: number;
}

export interface StudentRubricScore {
  criterionId: string;
  score: number;
}

export interface AssessmentDefinitionRecord {
  id: string;
  tenantId: string;
  campusId: string;
  academicYearId: string;
  classId?: string;
  subjectOfferingId?: string;
  name: string;
  assessmentKind: AssessmentKind;
  assessmentDate: string;
  attendanceWindowStart: string;
  attendanceWindowEnd: string;
  maximumMarks: number;
  passMarks: number;
  weightage: number;
  decimalPlaces: number;
  deliveryMode: AssessmentDeliveryMode;
  scoringMode: AssessmentScoringMode;
  commentsEnabled: boolean;
  moderationRequired: boolean;
  gradeScale: AssessmentGradeBand[];
  rubricCriteria: AssessmentRubricCriterion[];
  sequence: number;
  status: AssessmentDefinitionStatus;
  version: number;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

export interface AssessmentDefinitionPage {
  items: AssessmentDefinitionRecord[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface MarksSheetStudentEntry {
  studentId: string;
  enrollmentId: string;
  studentName: string;
  rollNumber?: string;
  status: StudentMarkStatus;
  marks?: number;
  percentage?: number;
  weightedScore?: number;
  gradeCode?: string;
  gradeLabel?: string;
  gradePoint?: number;
  passed?: boolean;
  comment?: string;
  rubricScores?: StudentRubricScore[];
}

export interface MarksHistoryEntry {
  action: "SAVE" | "SUBMIT" | "APPROVE" | "RETURN" | "LOCK";
  version: number;
  actorId: string;
  actorName?: string;
  at: string;
  note?: string;
}

export interface MarksSheetRecord {
  id: string;
  tenantId: string;
  employeeId: string;
  academicYearId: string;
  campusId: string;
  assessmentId: string;
  subjectOfferingId: string;
  teacherName: string;
  subjectName: string;
  classId?: string;
  className?: string;
  sectionName?: string;
  sectionId?: string;
  subjectBatchId?: string;
  status: MarksSheetStatus;
  students: MarksSheetStudentEntry[];
  version: number;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  submittedBy?: string;
  submittedAt?: string;
  moderatedBy?: string;
  moderatedAt?: string;
  moderationNote?: string;
  lockedBy?: string;
  lockedAt?: string;
  history?: MarksHistoryEntry[];
}

export interface TeacherMarksOffering {
  id: string;
  campusId: string;
  campusName: string;
  programId?: string;
  programName?: string;
  subjectName: string;
  classId?: string;
  className?: string;
  sectionId?: string;
  sectionName?: string;
  subjectBatchId?: string;
  subjectBatchName?: string;
}

export interface TeacherMarksStudent extends MarksSheetStudentEntry {
  registrationNumber: string;
  attendanceAttended: number;
  attendanceHeld: number;
  attendancePercentage?: number;
}

export interface TeacherMarksWorkspace {
  teacher: { id: string; name: string };
  academicYear: { id: string; name: string };
  offerings: TeacherMarksOffering[];
  assessments: AssessmentDefinitionRecord[];
  selectedOffering?: TeacherMarksOffering;
  selectedAssessment?: AssessmentDefinitionRecord;
  sheet?: MarksSheetRecord;
  students: TeacherMarksStudent[];
  summary: {
    students: number;
    recorded: number;
    absent: number;
    pending: number;
    averageMarks?: number;
    highestMarks?: number;
    lowestMarks?: number;
  };
  canEdit: boolean;
}

export interface MarksModerationItem {
  sheet: MarksSheetRecord;
  assessment: AssessmentDefinitionRecord;
  recorded: number;
  absent: number;
  passed: number;
  failed: number;
  averagePercentage?: number;
}

export interface MarksModerationQueue {
  academicYear: { id: string; name: string };
  items: MarksModerationItem[];
}
