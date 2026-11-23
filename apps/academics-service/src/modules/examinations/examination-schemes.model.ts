export type ExaminationScoringModel = "MARKS" | "CREDITS" | "PASS_FAIL";
export type ExaminationPassRule = "OVERALL" | "EACH_COMPONENT";
export type ExaminationRoundingMode = "HALF_UP" | "HALF_EVEN" | "DOWN" | "UP";
export type ExaminationSchemeStatus = "DRAFT" | "ACTIVE" | "INACTIVE";
export type ExaminationApprovalRole =
  | "PRINCIPAL"
  | "VICE_PRINCIPAL"
  | "DEAN"
  | "HOD"
  | "ACADEMIC_COORDINATOR"
  | "TENANT_ADMIN";

export interface ExaminationSchemeComponent {
  id: string;
  code: string;
  name: string;
  maximumMarks: number;
  passingMarks: number;
  weightagePercentage: number;
  mandatory: boolean;
}

export interface ExaminationSchemeGradeBand {
  id: string;
  code: string;
  label: string;
  minimumPercentage: number;
  maximumPercentage: number;
  gradePoint?: number;
}

export interface ExaminationSchemeHistoryEntry {
  version: number;
  action: string;
  actorId: string;
  occurredAt: string;
  reason?: string;
}

export interface ExaminationSchemeRecord {
  id: string;
  tenantId: string;
  campusId: string;
  academicYearId: string;
  academicUnitId?: string;
  programId?: string;
  name: string;
  nameKey: string;
  scoringModel: ExaminationScoringModel;
  passRule: ExaminationPassRule;
  overallPassPercentage: number;
  decimalPlaces: number;
  roundingMode: ExaminationRoundingMode;
  components: ExaminationSchemeComponent[];
  gradeBands: ExaminationSchemeGradeBand[];
  approvalRoles: ExaminationApprovalRole[];
  moderationRequired: boolean;
  status: ExaminationSchemeStatus;
  version: number;
  history: ExaminationSchemeHistoryEntry[];
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

export interface ExaminationSchemePage {
  items: ExaminationSchemeRecord[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
