export type TenantType = "INSTITUTION" | "SCHOOL" | "COLLEGE" | "DEGREE_COLLEGE";
export type TenantStatus = "ONBOARDING" | "ACTIVE" | "INACTIVE" | "SUSPENDED" | "DELETION_PENDING";

export type UserStatus = "ACTIVE" | "INACTIVE" | "SUSPENDED" | "INVITED";
export type AdmissionStatus = "DRAFT" | "SUBMITTED" | "UNDER_REVIEW" | "ACCEPTED" | "REJECTED";
export type StudentStatus = "ACTIVE" | "INACTIVE" | "GRADUATED" | "TRANSFERRED" | "DROPPED_OUT";
export type FeeOrderStatus =
  | "DRAFT"
  | "PENDING"
  | "PARTIALLY_PAID"
  | "PAID"
  | "CANCELLED"
  | "REFUNDED";
export type PaymentStatus = "PENDING" | "AUTHORIZED" | "CAPTURED" | "FAILED" | "REFUNDED";
export type ReceiptStatus = "ISSUED" | "VOID" | "CANCELLED";
export type PermissionAction = "CREATE" | "READ" | "UPDATE" | "DELETE" | "LIST" | "MANAGE";

export const TENANT_CAPABILITY_CODES = [
  "STAFF_MANAGEMENT",
  "ACADEMICS",
  "STUDENT_MANAGEMENT",
  "ADMISSIONS",
  "FINANCE",
  "ATTENDANCE",
  "TIMETABLE",
  "EXAMS_RESULTS",
  "COMMUNICATIONS",
  "LEAVE",
  "REPORTING",
  "PARENT_STUDENT_PORTAL",
] as const;

export type TenantCapabilityCode = (typeof TENANT_CAPABILITY_CODES)[number];
export type TenantCapabilityAccess = Record<TenantCapabilityCode, boolean>;
