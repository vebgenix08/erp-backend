export type AccessScopeType =
  | "TENANT"
  | "CAMPUS"
  | "PROGRAM"
  | "CLASS"
  | "SECTION"
  | "ASSIGNED_ONLY";
export interface AccessScope {
  scopeType: AccessScopeType;
  campusIds?: string[];
  programIds?: string[];
  classIds?: string[];
  sectionIds?: string[];
}
export interface UserRoleAssignment {
  id: string;
  tenantId: string;
  userId: string;
  roleId: string;
  scope: AccessScope;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}
export interface AssignmentPageFilter {
  userId?: string;
  userIds?: string[];
  roleId?: string;
  isActive?: boolean;
  page?: number;
  pageSize?: number;
}
export interface AssignmentPage {
  items: UserRoleAssignment[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
export interface RolePermissionBinding {
  id: string;
  tenantId: string;
  roleId: string;
  permission: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ResolvedAuthorizationRole {
  id: string;
  code: string;
  name: string;
}

export interface ResolvedAuthorizationScope {
  assignmentId: string;
  roleId: string;
  roleCode: string;
  scope: AccessScope;
  permissions: import("@school-erp/auth").Permission[];
}

export interface ResolvedAuthorizationSnapshot {
  userId: string;
  principalId: string;
  role?: string;
  roles: ResolvedAuthorizationRole[];
  permissions: string[];
  scopes: ResolvedAuthorizationScope[];
  capabilities: import("@school-erp/types").TenantCapabilityAccess;
}
export interface PermissionCatalogItem {
  code: string;
  domain: string;
  resource: string;
  action: string;
  label: string;
}
const PERMISSION_ROWS = [
  ["settings.institution.read", "Settings", "Institution", "Read"],
  ["settings.institution.update", "Settings", "Institution", "Update"],
  ["settings.campuses.read", "Settings", "Campuses", "Read"],
  ["settings.campuses.create", "Settings", "Campuses", "Create"],
  ["settings.campuses.update", "Settings", "Campuses", "Update"],
  ["settings.academicYears.read", "Settings", "Academic years", "Read"],
  ["settings.academicYears.create", "Settings", "Academic years", "Create"],
  ["settings.academicYears.update", "Settings", "Academic years", "Update"],
  ["settings.academicYears.activate", "Settings", "Academic years", "Activate"],
  ["settings.templates.read", "Settings", "Templates", "Read"],
  ["settings.templates.create", "Settings", "Templates", "Create"],
  ["settings.templates.update", "Settings", "Templates", "Update"],
  ["settings.templates.publish", "Settings", "Templates", "Publish"],
  ["settings.numbering.read", "Settings", "Numbering", "Read"],
  ["settings.numbering.manage", "Settings", "Numbering", "Manage"],
  ["settings.notifications.read", "Settings", "Notifications", "Read"],
  ["settings.notifications.update", "Settings", "Notifications", "Update"],
  ["identity.user.read", "Identity", "Users", "Read"],
  ["identity.user.create", "Identity", "Users", "Create"],
  ["identity.user.update", "Identity", "Users", "Update"],
  ["identity.user.deactivate", "Identity", "Users", "Deactivate"],
  ["identity.user.invite", "Identity", "Users", "Invite"],
  [
    "identity.student-access.manage-class",
    "Identity",
    "Assigned students only",
    "Manage student logins",
  ],
  ["identity.student-access.read", "Identity", "Student and parent access", "Read"],
  ["identity.student-access.manage", "Identity", "Student and parent access", "Manage"],
  [
    "identity.student-access.reset-password",
    "Identity",
    "Student and parent access",
    "Reset password",
  ],
  ["identity.role.read", "Identity", "Roles", "Read"],
  ["identity.role.create", "Identity", "Roles", "Create"],
  ["identity.role.update", "Identity", "Roles", "Update"],
  ["identity.role.assign", "Identity", "Roles", "Assign"],
  ["identity.permissions.read", "Identity", "Permissions", "Read"],
  ["identity.permissions.assign", "Identity", "Permissions", "Assign"],
  ["identity.employee.read", "Identity", "Employees", "Read"],
  ["identity.employee.create", "Identity", "Employees", "Create"],
  ["identity.employee.update", "Identity", "Employees", "Update"],
  ["identity.employee.invite", "Identity", "Employees", "Invite"],
  ["identity.employee.disableLogin", "Identity", "Employees", "Disable login"],
  ["academics.structure.read", "Academics", "Structure", "Read"],
  ["academics.structure.manage", "Academics", "Structure", "Manage"],
  ["academics.student.read", "Academics", "Students", "Read"],
  ["academics.student.directory.read", "Academics", "Student directory", "Read"],
  ["academics.student.create", "Academics", "Students", "Create"],
  ["academics.student.update", "Academics", "Students", "Update"],
  ["academics.campus-transfer.read", "Academics", "Campus transfers", "Read"],
  ["academics.campus-transfer.create", "Academics", "Campus transfers", "Create"],
  ["academics.campus-transfer.approve", "Academics", "Campus transfers", "Approve"],
  ["academics.campus-transfer.cancel", "Academics", "Campus transfers", "Cancel"],
  ["admissions.enquiry.read", "Admissions", "Enquiries", "Read"],
  ["admissions.enquiry.create", "Admissions", "Enquiries", "Create"],
  ["admissions.enquiry.update", "Admissions", "Enquiries", "Update"],
  ["admissions.application.read", "Admissions", "Applications", "Read"],
  ["admissions.application.create", "Admissions", "Applications", "Create"],
  ["admissions.application.approve", "Admissions", "Applications", "Approve"],
  ["admissions.admission.confirm", "Admissions", "Admissions", "Confirm"],
  ["finance.setup.read", "Finance", "Fee setup", "Read"],
  ["finance.setup.manage", "Finance", "Fee setup", "Manage"],
  ["finance.payment.read", "Finance", "Payments", "Read"],
  ["finance.payment.collect", "Finance", "Payments", "Collect"],
  ["finance.payment-gateway.manage", "Finance", "Online payments", "Manage gateway"],
  ["finance.payment.void", "Finance", "Payments", "Void incorrect payment"],
  ["finance.payment.refund", "Finance", "Payments", "Refund eligible payment"],
  ["finance.payment-adjustment.read", "Finance", "Payment adjustments", "Read"],
  ["finance.fee-order-recovery.read", "Finance", "Fee order recovery", "Read"],
  ["finance.fee-order-recovery.retry", "Finance", "Fee order recovery", "Retry"],
  ["finance.receipt.read", "Finance", "Receipts", "Read"],
  ["finance.reconciliation.manage", "Finance", "Reconciliation", "Manage"],
] as const;
const SERVICE_PERMISSION_CODES = [
  "academics.academic-offering.read",
  "academics.academic-offering.create",
  "academics.academic-offering.update",
  "academics.academic-offering.deactivate",
  "academics.assessment.read",
  "academics.assessment.manage",
  "academics.examination.read",
  "academics.examination.manage",
  "academics.examination.conduct",
  "academics.examination.evaluate",
  "academics.marks.record",
  "academics.marks.approve",
  "academics.attendance.read",
  "academics.attendance.mark",
  "academics.attendance.correct",
  "academics.classes.read",
  "academics.classes.create",
  "academics.classes.update",
  "academics.classes.deactivate",
  "academics.curriculum.read",
  "academics.curriculum.create",
  "academics.curriculum.update",
  "academics.curriculum.deactivate",
  "academics.daily-update.read",
  "academics.daily-update.create",
  "academics.daily-update.publish",
  "academics.daily-update.archive",
  "academics.programs.read",
  "academics.programs.create",
  "academics.programs.update",
  "academics.programs.deactivate",
  "academics.sections.read",
  "academics.sections.create",
  "academics.sections.update",
  "academics.sections.deactivate",
  "academics.enrollment.create",
  "academics.subject-catalogue.read",
  "academics.subject-catalogue.create",
  "academics.subject-catalogue.update",
  "academics.subject-catalogue.deactivate",
  "academics.subjects.read",
  "academics.subjects.create",
  "academics.subjects.update",
  "academics.subjects.deactivate",
  "academics.teacher-content.read",
  "academics.teacher-content.manage",
  "academics.mentoring.assign",
  "academics.faculty-planning.read",
  "academics.teacher-workload.read",
  "academics.curriculum-subject.read",
  "academics.curriculum-subject.create",
  "academics.curriculum-subject.update",
  "academics.curriculum-subject.deactivate",
  "academics.subject-component.read",
  "academics.subject-component.create",
  "academics.subject-component.deactivate",
  "academics.subject-plan.read",
  "academics.subject-plan.create",
  "academics.subject-plan.activate",
  "academics.section-subject-exception.manage",
  "academics.section-subject-exception.read",
  "academics.subject-choice-group.manage",
  "academics.subject-choice-group.read",
  "academics.student-subject-choice.manage",
  "academics.student-subject-choice.read",
  "academics.teaching-group.manage",
  "academics.teaching-group.read",
  "academics.subject-batch.read",
  "academics.subject-offering.manage",
  "academics.subject-offering.read",
  "academics.timetable.manage",
  "academics.timetable.read",
  "academics.timetable.validate",
  "academics.timetable.publish",
  "academics.faculty-planning.manage",
  "academics.teaching-assignment.read",
  "academics.teaching-assignment.manage",
  "academics.student-document.read",
  "academics.student-document.issue",
  "academics.student-document.revoke",
  "academics.student-note.read",
  "academics.student-note.create",
  "academics.student-note.update",
  "admissions.application.update",
  "admissions.enquiry.close",
  "comms.invites.send",
  "comms.invites.read",
  "finance.dashboard.read",
  "finance.fee-configuration.read",
  "finance.fee-configuration.create",
  "finance.fee-configuration.update",
  "finance.fee-configuration.deactivate",
  "finance.fee-order.read",
  "finance.fee-order.create",
  "finance.general-charge.read",
  "finance.general-charge.assign",
  "finance.receipt-template.read",
  "finance.receipt-template.manage",
  "identity.cognito-sync.read",
  "identity.cognito-sync.create",
  "identity.cognito-sync.update",
  "identity.cognito-sync.delete",
  "identity.role.deactivate",
  "identity.session.read",
  "identity.session.select-tenant",
  "identity.session.logout",
  "identity.users.create",
  "identity.users.read",
  "identity.users.update",
  "identity.users.delete",
  "identity.roles.create",
  "identity.roles.read",
  "identity.roles.update",
  "identity.roles.delete",
  "identity.permissions.create",
  "identity.permissions.update",
  "identity.permissions.delete",
  "identity.invites.create",
  "identity.invites.read",
  "identity.invites.delete",
  "settings.academicYears.close",
  "settings.academicYears.reopen",
  "settings.dashboard.read",
  "settings.academic-units.read",
  "settings.academic-units.create",
  "settings.academic-units.update",
  "settings.campuses.deactivate",
  "settings.campuses.activate",
  "settings.templates.delete",
  "storage.files.create",
  "storage.files.read",
  "storage.files.update",
  "storage.files.delete",
] as const;

function humanizePermissionPart(value: string) {
  return value
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll("-", " ")
    .replace(/^./, (character) => character.toUpperCase());
}

function createCatalogItem(code: string): PermissionCatalogItem {
  const [domain = "", resource = "", action = ""] = code.split(".");
  const resourceLabel = humanizePermissionPart(resource);
  const actionLabel = humanizePermissionPart(action);
  return {
    code,
    domain: humanizePermissionPart(domain),
    resource: resourceLabel,
    action: actionLabel,
    label: `${resourceLabel} ${actionLabel.toLowerCase()}`,
  };
}

export const PERMISSION_CATALOG: PermissionCatalogItem[] = [
  ...PERMISSION_ROWS.map(([code, domain, resource, action]) => ({
    code,
    domain,
    resource,
    action,
    label: `${resource} ${action.toLowerCase()}`,
  })),
  ...SERVICE_PERMISSION_CODES.map(createCatalogItem),
];
