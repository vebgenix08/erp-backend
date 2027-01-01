export type PortalAccountType = "STUDENT" | "PARENT";
export type PortalAccountStatus = "INVITED" | "ACTIVE" | "DISABLED";

export interface InstitutionAccessSettingsRecord {
  id: string;
  tenantId: string;
  institutionCode: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PortalAccountRecord {
  id: string;
  tenantId: string;
  userId: string;
  cognitoUsername: string;
  cognitoSubject: string;
  accountType: PortalAccountType;
  loginId: string;
  email?: string;
  displayName: string;
  profilePhotoFileId?: string;
  studentIds: string[];
  status: PortalAccountStatus;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  passwordResetAt?: Date;
}

export interface StudentAccessContext {
  degreeYearIds?: string[];
  portalYearActive?: boolean;
  classTeacherAccess?: boolean;
  programId?: string;
  studentId: string;
  name: string;
  email?: string;
  registrationNumber: string;
  campusId: string;
  academicYearId: string;
  classId: string;
  sectionId?: string;
  guardian: { name: string; phone?: string; relation?: string };
}

export interface PortalIdentityGateway {
  create(input: {
    username: string;
    temporaryPassword: string;
    displayName: string;
    email?: string;
    tenantId: string;
    roleCode: PortalAccountType;
  }): Promise<{ username: string; subject: string }>;
  setTemporaryPassword(username: string, temporaryPassword: string): Promise<void>;
  disable(username: string): Promise<void>;
  enable(username: string): Promise<void>;
  delete(username: string): Promise<void>;
}
