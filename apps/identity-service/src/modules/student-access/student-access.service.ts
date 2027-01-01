import type { RequestContext } from "@school-erp/api";
import { resolveEmployeeByPrincipal } from "../employees/employees.service";
import { hasPermission, requireAuth, requirePermission } from "@school-erp/auth";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@school-erp/errors";
import { internalServiceInvoker, type InternalServiceInvoker } from "@school-erp/service-client";
import { requireTenantId } from "@school-erp/tenancy";
import { accessRepository, type AccessRepository } from "../access/access.repository";
import {
  identityAuditRepository,
  type IdentityAuditRepository,
} from "../access/identity-audit.repository";
import { roleRepository, type RoleRepository } from "../roles/roles.repository";
import { userRepository, type UserRepository } from "../users/users.repository";
import type {
  PortalAccountRecord,
  PortalAccountType,
  PortalIdentityGateway,
  StudentAccessContext,
} from "./student-access.model";
import { studentAccessPermissions } from "./student-access.permissions";
import { studentAccessRepository, type StudentAccessRepository } from "./student-access.repository";

interface Deps {
  repository?: StudentAccessRepository | Promise<StudentAccessRepository>;
  users?: UserRepository | Promise<UserRepository>;
  roles?: RoleRepository | Promise<RoleRepository>;
  access?: AccessRepository;
  audit?: IdentityAuditRepository | Promise<IdentityAuditRepository>;
  classEmployee?: (
    tenantId: string,
    principal: string,
  ) => Promise<{ id: string; status: string } | null>;
  identityGateway: PortalIdentityGateway;
  invoker?: InternalServiceInvoker;
  academicsFunctionName: string;
  financeFunctionName?: string;
  settingsFunctionName?: string;
  storageFunctionName?: string;
}

function tenant(context: RequestContext) {
  requireAuth(context.authContext);
  return requireTenantId(context.tenantContext);
}
function actor(context: RequestContext) {
  return requireAuth(context.authContext).user!.id;
}
function normalizeInstitutionCode(value: unknown) {
  const code = String(value ?? "")
    .trim()
    .toUpperCase();
  if (!/^[A-Z][A-Z0-9]{1,7}$/.test(code))
    throw new ValidationError([
      {
        field: "institutionCode",
        message: "Use 2 to 8 uppercase letters or numbers, starting with a letter",
      },
    ]);
  return code;
}
function normalizeEmail(value: unknown) {
  if (value === undefined || value === null || String(value).trim() === "") return undefined;
  const email = String(value).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new ValidationError([{ field: "email", message: "Enter a valid email address" }]);
  return email;
}
function temporaryPassword() {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const seed = crypto.randomUUID().replaceAll("-", "");
  let value = `Vb@${10 + (Number.parseInt(seed.slice(0, 4), 16) % 90)}`;
  let offset = 4;
  while (value.length < 16) {
    value += letters[Number.parseInt(seed.slice(offset, offset + 2), 16) % letters.length];
    offset = (offset + 2) % (seed.length - 2);
  }
  return value;
}
async function audit(
  context: RequestContext,
  deps: Deps,
  action: string,
  entityId: string,
  details?: Record<string, unknown>,
) {
  await (
    await (deps.audit ?? identityAuditRepository())
  ).append({
    id: `identity_audit_${crypto.randomUUID()}`,
    tenantId: tenant(context),
    actorId: actor(context),
    action,
    entityType: "PORTAL_ACCOUNT",
    entityId,
    ...(details ? { details } : {}),
    createdAt: new Date(),
  });
}
function view(account: PortalAccountRecord) {
  return {
    ...account,
    createdAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString(),
    passwordResetAt: account.passwordResetAt?.toISOString(),
  };
}
const classLoginPermission = "identity.student-access.manage-class";
function classAccess(
  context: RequestContext,
  permission: (typeof studentAccessPermissions)[keyof typeof studentAccessPermissions],
) {
  const user = requireAuth(context.authContext).user!;
  if (hasPermission(context.authContext, permission)) return false;
  if (!hasPermission(context.authContext, classLoginPermission))
    requirePermission(context.authContext, permission);
  if (
    !user.scopes?.some(
      (a) => a.roleCode === "CLASS_TEACHER" && a.permissions?.includes(classLoginPermission),
    )
  )
    throw new ForbiddenError("Only an assigned class teacher can manage student logins.");
  return true;
}
async function assignedStudent(studentId: string, context: RequestContext, deps: Deps) {
  const employee = await (deps.classEmployee ?? resolveEmployeeByPrincipal)(
    tenant(context),
    actor(context),
  );
  if (!employee || employee.status !== "ACTIVE")
    throw new ForbiddenError("An active class teacher assignment is required.");
  const profile = await student(studentId, context, deps, employee.id);
  if (
    !profile.classTeacherAccess ||
    profile.studentId !== studentId ||
    !profile.sectionId ||
    !context.authContext?.user?.scopes?.some(({ roleCode, permissions, scope }) => {
      if (roleCode !== "CLASS_TEACHER" || !permissions?.includes(classLoginPermission))
        return false;
      switch (scope.scopeType) {
        case "SECTION":
          return scope.sectionIds?.includes(profile.sectionId!);
        case "CLASS":
          return scope.classIds?.includes(profile.classId);
        case "CAMPUS":
          return scope.campusIds?.includes(profile.campusId);
        case "PROGRAM":
          return !!profile.programId && scope.programIds?.includes(profile.programId);
        case "ASSIGNED_ONLY":
        case "TENANT":
          return true;
        default:
          return false;
      }
    })
  )
    throw new ForbiddenError("This student is outside your assigned section.");
  return profile;
}
async function student(
  studentId: string,
  context: RequestContext,
  deps: Deps,
  classTeacherEmployeeId?: string,
  includeYears = false,
) {
  if (!studentId.trim())
    throw new ValidationError([{ field: "studentId", message: "studentId is required" }]);
  return (deps.invoker ?? internalServiceInvoker()).invoke<
    {
      tenantId: string;
      studentId: string;
      classTeacherEmployeeId?: string;
      includeYears?: boolean;
    },
    StudentAccessContext
  >(deps.academicsFunctionName, {
    operation: "GET_STUDENT_ACCESS_CONTEXT",
    payload: {
      tenantId: tenant(context),
      studentId: studentId.trim(),
      ...(classTeacherEmployeeId ? { classTeacherEmployeeId } : {}),
      ...(includeYears ? { includeYears: true } : {}),
    },
  });
}

async function activePortalAccount(context: RequestContext, deps: Deps) {
  const tenantId = tenant(context);
  const authenticatedUser = requireAuth(context.authContext).user;
  if (!authenticatedUser) throw new ForbiddenError("authenticated portal account is required");

  const repository = await (deps.repository ?? studentAccessRepository());
  const account = await repository.getAccountBySubject(tenantId, authenticatedUser.id);
  const role = authenticatedUser.role?.trim().toUpperCase() || undefined;
  // Portal users are intentionally not employee-directory users. The tenant-scoped Cognito
  // subject binding remains the source of truth when the employee role is absent.
  if (
    !account ||
    account.status !== "ACTIVE" ||
    (role !== undefined && account.accountType !== role)
  ) {
    throw new ForbiddenError("an active student or parent portal account is required");
  }
  if (account.studentIds.length === 0) {
    throw new ForbiddenError("no student profiles are linked to this portal account");
  }
  return { tenantId, account };
}
async function nextLoginId(
  code: string,
  type: PortalAccountType,
  tenantId: string,
  repository: StudentAccessRepository,
) {
  const marker = type === "STUDENT" ? "S" : "P";
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const suffix =
      Number.parseInt(crypto.randomUUID().replaceAll("-", "").slice(0, 8), 16) % 100000;
    const loginId = `${code}-${marker}${String(suffix).padStart(5, "0")}`;
    if (!(await repository.getAccountByLoginId(tenantId, loginId))) return loginId;
  }
  throw new ConflictError("could not allocate a unique login ID; try again");
}
async function ensureRole(type: PortalAccountType, tenantId: string, deps: Deps) {
  const roles = await (deps.roles ?? roleRepository());
  const existing = await roles.getByCode(tenantId, type);
  return (
    existing ??
    roles.create(tenantId, {
      code: type,
      name: type === "STUDENT" ? "Student" : "Parent",
      description: `${type === "STUDENT" ? "Student" : "Parent"} self-service portal`,
      isSystemRole: true,
    })
  );
}

export async function getInstitutionAccessSettings(context: RequestContext, deps: Deps) {
  requirePermission(context.authContext, studentAccessPermissions.read);
  const value = await (
    await (deps.repository ?? studentAccessRepository())
  ).getSettings(tenant(context));
  return value
    ? {
        ...value,
        createdAt: value.createdAt.toISOString(),
        updatedAt: value.updatedAt.toISOString(),
      }
    : null;
}
export async function configureInstitutionAccess(
  input: Record<string, unknown>,
  context: RequestContext,
  deps: Deps,
) {
  requirePermission(context.authContext, studentAccessPermissions.manage);
  const value = await (
    await (deps.repository ?? studentAccessRepository())
  ).saveSettings(tenant(context), normalizeInstitutionCode(input.institutionCode));
  await audit(context, deps, "INSTITUTION_ACCESS_CONFIGURED", value.id, {
    institutionCode: value.institutionCode,
  });
  return {
    ...value,
    createdAt: value.createdAt.toISOString(),
    updatedAt: value.updatedAt.toISOString(),
  };
}
export async function getStudentPortalAccess(
  studentId: string,
  context: RequestContext,
  deps: Deps,
) {
  const classOnly = classAccess(context, studentAccessPermissions.read);
  if (classOnly) await assignedStudent(studentId, context, deps);
  const repository = await (deps.repository ?? studentAccessRepository()),
    tenantId = tenant(context);
  const [studentAccount, parentAccount] = await Promise.all([
    repository.getAccountByStudent(tenantId, studentId, "STUDENT"),
    classOnly ? null : repository.getAccountByStudent(tenantId, studentId, "PARENT"),
  ]);
  return {
    studentAccount: studentAccount ? view(studentAccount) : null,
    parentAccount: parentAccount ? view(parentAccount) : null,
  };
}

export async function submitMyPractice(
  input: Record<string, unknown>,
  context: RequestContext,
  deps: Deps,
) {
  const { tenantId, account } = await activePortalAccount(context, deps);
  if (
    account.accountType !== "STUDENT" ||
    account.studentIds.length !== 1 ||
    input.studentId !== account.studentIds[0]
  )
    throw new ForbiddenError("Only the linked student can submit an answer.");
  return (deps.invoker ?? internalServiceInvoker()).invoke<
    Record<string, unknown>,
    Record<string, unknown>
  >(deps.academicsFunctionName, {
    operation: "SUBMIT_PRACTICE_RESPONSE",
    payload: {
      tenantId,
      actorId: actor(context),
      studentId: account.studentIds[0],
      courseworkId: input.courseworkId,
      courseworkVersion: input.courseworkVersion,
      responseText: input.responseText,
      expectedVersion: input.expectedVersion,
    },
  });
}
export async function getMyPortalContext(context: RequestContext, deps: Deps) {
  const { tenantId, account } = await activePortalAccount(context, deps);

  const invoker = deps.invoker ?? internalServiceInvoker();
  type InternalPortalStudentContext = Record<string, unknown> & {
    studentId: string;
    fullName: string;
    campusId: string;
    academicYearId: string;
    academicUnitId?: string | null;
  };
  const profiles = await Promise.all(
    [...new Set(account.studentIds)].map((studentId) =>
      invoker.invoke<Record<string, string>, InternalPortalStudentContext>(
        deps.academicsFunctionName,
        {
          operation: "GET_STUDENT_PORTAL_CONTEXT",
          payload: { tenantId, studentId },
        },
      ),
    ),
  );

  const campusYearKeys = [
    ...new Set(profiles.map((profile) => `${profile.campusId}:${profile.academicYearId}`)),
  ];
  const institutionContexts = new Map<string, Record<string, unknown>>();
  if (deps.settingsFunctionName) {
    const resolved = await Promise.all(
      campusYearKeys.map(async (key) => {
        const [campusId, academicYearId] = key.split(":");
        if (!campusId || !academicYearId) throw new Error("student enrollment context is invalid");
        const settings = await invoker.invoke<Record<string, string>, Record<string, unknown>>(
          deps.settingsFunctionName!,
          {
            operation: "GET_INSTITUTION_CONTEXT",
            payload: {
              tenantId,
              campusId,
              academicYearId,
            },
          },
        );
        return [key, settings] as const;
      }),
    );
    for (const [key, value] of resolved) institutionContexts.set(key, value);
  }

  const students = profiles
    .map((profile) => {
      const key = `${profile.campusId}:${profile.academicYearId}`;
      const institution = institutionContexts.get(key);
      const campus = institution?.campus as Record<string, unknown> | undefined;
      const academicYear = institution?.academicYear as Record<string, unknown> | undefined;
      const academicUnits = Array.isArray(institution?.academicUnits)
        ? (institution.academicUnits as Array<Record<string, unknown>>)
        : [];
      const academicUnit = academicUnits.find((unit) => unit.id === profile.academicUnitId);
      const details = institution?.profile as Record<string, unknown> | undefined;
      return {
        ...profile,
        institutionName: details?.name,
        campusAddress: campus?.address || details?.address,
        campusContactEmail: campus?.contactEmail || details?.contactEmail,
        campusContactPhone: campus?.contactPhone || details?.contactPhone,
        affiliationName: academicUnit?.affiliationName,
        affiliationNumber: academicUnit?.affiliationNumber,
        curriculum: academicUnit?.curriculumOrAffiliationId,
        campusName: typeof campus?.name === "string" ? campus.name : null,
        academicYear: typeof academicYear?.name === "string" ? academicYear.name : null,
        academicUnitType: typeof academicUnit?.type === "string" ? academicUnit.type : null,
        academicUnitName: typeof academicUnit?.name === "string" ? academicUnit.name : null,
      };
    })
    .sort((left, right) => String(left.fullName ?? "").localeCompare(String(right.fullName ?? "")));

  return {
    accountType: account.accountType,
    displayName: account.displayName,
    loginId: account.loginId,
    ...(account.email ? { email: account.email } : {}),
    ...(account.profilePhotoFileId ? { profilePhotoFileId: account.profilePhotoFileId } : {}),
    students,
  };
}

export async function setMyPortalProfilePhoto(
  fileIdValue: string | null,
  context: RequestContext,
  deps: Deps,
): Promise<string | null> {
  const { tenantId, account } = await activePortalAccount(context, deps);
  const fileId = fileIdValue?.trim() || undefined;
  if (fileId) {
    if (!deps.storageFunctionName)
      throw new ConflictError("profile photo storage validation is not configured");
    const owned = await (deps.invoker ?? internalServiceInvoker()).invoke<
      { tenantId: string; fileId: string; userId: string },
      boolean
    >(deps.storageFunctionName, {
      operation: "VERIFY_PORTAL_PROFILE_PHOTO",
      payload: { tenantId, fileId, userId: actor(context) },
    });
    if (!owned) throw new ForbiddenError("profile photo must be uploaded by this account");
  }

  const repository = await (deps.repository ?? studentAccessRepository());
  const nextAccount: PortalAccountRecord = {
    ...account,
    updatedAt: new Date(),
  };
  if (fileId) nextAccount.profilePhotoFileId = fileId;
  else delete nextAccount.profilePhotoFileId;
  const updated = await repository.updateAccount(nextAccount);
  await audit(
    context,
    deps,
    fileId ? "PORTAL_PROFILE_PHOTO_UPDATED" : "PORTAL_PROFILE_PHOTO_REMOVED",
    account.id,
  );
  return updated.profilePhotoFileId ?? null;
}

export async function getMyPortalSemesterAttendance(
  studentId: string,
  semesterId: string,
  context: RequestContext,
  deps: Deps,
) {
  const { tenantId, account } = await activePortalAccount(context, deps);
  if (!account.studentIds.includes(studentId))
    throw new ForbiddenError("This student is not linked to the signed-in portal account.");
  return (deps.invoker ?? internalServiceInvoker()).invoke<
    Record<string, string>,
    Record<string, unknown>
  >(deps.academicsFunctionName, {
    operation: "GET_PORTAL_SEMESTER_ATTENDANCE",
    payload: { tenantId, studentId, semesterId },
  });
}

export async function getMyPortalFeeLedger(
  studentIdValue: string,
  context: RequestContext,
  deps: Deps,
  requestedYear?: string,
) {
  const studentId = studentIdValue.trim();
  if (!studentId)
    throw new ValidationError([{ field: "studentId", message: "studentId is required" }]);
  if (!deps.financeFunctionName)
    throw new ConflictError("student fee ledger service is not configured");
  const { tenantId, account } = await activePortalAccount(context, deps);
  if (!account.studentIds.includes(studentId))
    throw new ForbiddenError("this student is not linked to the signed-in portal account");
  const invoker = deps.invoker ?? internalServiceInvoker();
  const studentContext = await student(studentId, context, deps, undefined, true);
  const yearId = requestedYear || studentContext.academicYearId;
  if (studentContext.portalYearActive === false && !studentContext.degreeYearIds?.length)
    throw new ConflictError("Fees will be available when the academic year opens.");
  if (yearId !== studentContext.academicYearId && !studentContext.degreeYearIds?.includes(yearId))
    throw new ForbiddenError("This academic year is outside the linked student's enrolment.");
  let academicYear: string | undefined;
  if (deps.settingsFunctionName) {
    const institution = await invoker.invoke<Record<string, string>, Record<string, unknown>>(
      deps.settingsFunctionName,
      {
        operation: "GET_INSTITUTION_CONTEXT",
        payload: {
          tenantId,
          campusId: studentContext.campusId,
          academicYearId: yearId,
        },
      },
    );
    const academicYearContext = institution.academicYear as Record<string, unknown> | undefined;
    academicYear =
      typeof academicYearContext?.name === "string" ? academicYearContext.name : undefined;
  }
  return invoker.invoke<Record<string, string>, Record<string, unknown>>(deps.financeFunctionName, {
    operation: "GET_STUDENT_PORTAL_FEE_LEDGER",
    payload: {
      tenantId,
      studentId,
      academicYearId: yearId,
      ...(academicYear ? { academicYear } : {}),
    },
  });
}

export async function getMyPortalPaymentAvailability(context: RequestContext, deps: Deps) {
  const { tenantId } = await activePortalAccount(context, deps);
  if (!deps.financeFunctionName) return { enabled: false, minimumAnnualInstallmentMinor: 0 };
  return (deps.invoker ?? internalServiceInvoker()).invoke<
    Record<string, unknown>,
    { enabled: boolean; minimumAnnualInstallmentMinor: number }
  >(deps.financeFunctionName, {
    operation: "GET_PORTAL_RAZORPAY_AVAILABILITY",
    payload: { tenantId },
  });
}

export async function getMyPortalReceiptPdf(
  paymentIdValue: string,
  context: RequestContext,
  deps: Deps,
) {
  const paymentId = paymentIdValue.trim();
  if (!paymentId)
    throw new ValidationError([{ field: "paymentId", message: "paymentId is required" }]);
  if (!deps.financeFunctionName)
    throw new ConflictError("student receipt service is not configured");
  const { tenantId, account } = await activePortalAccount(context, deps);
  return (deps.invoker ?? internalServiceInvoker()).invoke<
    Record<string, unknown>,
    { fileName: string; contentType: string; base64: string }
  >(deps.financeFunctionName, {
    operation: "GET_PORTAL_RECEIPT_PDF",
    payload: {
      tenantId,
      paymentId,
      actorId: actor(context),
      allowedStudentIds: account.studentIds,
    },
  });
}

export async function createMyPortalRazorpayOrder(
  input: unknown,
  context: RequestContext,
  deps: Deps,
) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new ValidationError([{ field: "input", message: "payment details are required" }]);
  const value = input as Record<string, unknown>;
  const studentId = typeof value.studentId === "string" ? value.studentId.trim() : "";
  if (!studentId)
    throw new ValidationError([{ field: "input.studentId", message: "studentId is required" }]);
  if (!deps.financeFunctionName)
    throw new ConflictError("online payment service is not configured");
  const { tenantId, account } = await activePortalAccount(context, deps);
  if (!account.studentIds.includes(studentId))
    throw new ForbiddenError("this student is not linked to the signed-in portal account");
  const scope = await student(studentId, context, deps, undefined, true);
  if (!scope.portalYearActive)
    throw new ConflictError("Online payment is available only for the active academic year.");
  return (deps.invoker ?? internalServiceInvoker()).invoke<
    Record<string, unknown>,
    Record<string, unknown>
  >(deps.financeFunctionName, {
    operation: "CREATE_PORTAL_RAZORPAY_ORDER",
    payload: {
      academicYearId: scope.academicYearId,
      campusId: scope.campusId,
      tenantId,
      actorId: actor(context),
      allowedStudentIds: account.studentIds,
      input: value,
    },
  });
}

export async function verifyMyPortalRazorpayPayment(
  input: unknown,
  context: RequestContext,
  deps: Deps,
) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new ValidationError([{ field: "input", message: "payment details are required" }]);
  if (!deps.financeFunctionName)
    throw new ConflictError("online payment service is not configured");
  const { tenantId, account } = await activePortalAccount(context, deps);
  return (deps.invoker ?? internalServiceInvoker()).invoke<
    Record<string, unknown>,
    Record<string, unknown>
  >(deps.financeFunctionName, {
    operation: "VERIFY_PORTAL_RAZORPAY_PAYMENT",
    payload: {
      tenantId,
      actorId: actor(context),
      allowedStudentIds: account.studentIds,
      input,
    },
  });
}

export async function recordMyPortalRazorpayCheckoutOutcome(
  input: unknown,
  context: RequestContext,
  deps: Deps,
) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new ValidationError([{ field: "input", message: "checkout status is required" }]);
  if (!deps.financeFunctionName)
    throw new ConflictError("online payment service is not configured");
  const { tenantId, account } = await activePortalAccount(context, deps);
  return (deps.invoker ?? internalServiceInvoker()).invoke<
    Record<string, unknown>,
    Record<string, unknown>
  >(deps.financeFunctionName, {
    operation: "RECORD_PORTAL_RAZORPAY_CHECKOUT_OUTCOME",
    payload: {
      tenantId,
      actorId: actor(context),
      allowedStudentIds: account.studentIds,
      input,
    },
  });
}

export async function provisionPortalAccount(
  input: Record<string, unknown>,
  context: RequestContext,
  deps: Deps,
) {
  const classOnly = classAccess(context, studentAccessPermissions.manage);
  const type = input.accountType;
  if (classOnly && (type !== "STUDENT" || input.email != null || input.displayName != null))
    throw new ForbiddenError(
      "Class teachers can only create a login for the enrolled student using the saved profile.",
    );
  if (type !== "STUDENT" && type !== "PARENT")
    throw new ValidationError([
      { field: "accountType", message: "accountType must be STUDENT or PARENT" },
    ]);
  const studentId = String(input.studentId ?? "").trim();
  const profile = classOnly
    ? await assignedStudent(studentId, context, deps)
    : await student(studentId, context, deps);
  if (!profile.classId || !profile.sectionId)
    throw new ConflictError("Confirm both class and section before creating portal access");
  const repository = await (deps.repository ?? studentAccessRepository()),
    tenantId = tenant(context);
  const existingForStudent = await repository.getAccountByStudent(tenantId, studentId, type);
  if (existingForStudent)
    throw new ConflictError(
      `${type === "STUDENT" ? "student" : "parent"} account already exists for this student`,
    );
  const email = normalizeEmail(type === "STUDENT" ? (input.email ?? profile.email) : input.email);
  const displayName =
    type === "STUDENT" ? profile.name : String(input.displayName ?? profile.guardian.name).trim();
  if (!displayName)
    throw new ValidationError([{ field: "displayName", message: "parent name is required" }]);
  if (type === "PARENT" && email) {
    const existingParent = await repository.getAccountByEmail(tenantId, email, "PARENT");
    if (existingParent) {
      const updated = await repository.updateAccount({
        ...existingParent,
        studentIds: [...new Set([...existingParent.studentIds, studentId])],
        updatedAt: new Date(),
      });
      await audit(context, deps, "PARENT_STUDENT_LINKED", updated.id, { studentId });
      return { account: view(updated), temporaryPassword: null, created: false };
    }
  }
  const settings = await repository.getSettings(tenantId);
  if (!settings)
    throw new ConflictError("Configure the institution login code before creating portal accounts");
  const loginId = await nextLoginId(settings.institutionCode, type, tenantId, repository),
    password = temporaryPassword();
  const identity = await deps.identityGateway.create({
    username: loginId,
    temporaryPassword: password,
    displayName,
    ...(email ? { email } : {}),
    tenantId,
    roleCode: type,
  });
  try {
    const users = await (deps.users ?? userRepository());
    const user = await users.create(tenantId, {
      authUserId: identity.subject,
      ...(email ? { email } : {}),
      loginId,
      principalType: type,
      principalId: type === "STUDENT" ? studentId : `guardian:${email ?? loginId}`,
      name: displayName,
      status: "ACTIVE",
    });
    const role = await ensureRole(type, tenantId, deps);
    await (deps.access ?? accessRepository).assignRole(
      tenantId,
      user.id,
      role.id,
      type === "STUDENT"
        ? {
            scopeType: "ASSIGNED_ONLY",
            campusIds: [profile.campusId],
            classIds: [profile.classId],
            sectionIds: [profile.sectionId],
          }
        : { scopeType: "ASSIGNED_ONLY" },
    );
    const now = new Date();
    const account = await repository.createAccount({
      id: `portal_account_${crypto.randomUUID()}`,
      tenantId,
      userId: user.id,
      cognitoUsername: identity.username,
      cognitoSubject: identity.subject,
      accountType: type,
      loginId,
      ...(email ? { email } : {}),
      displayName,
      studentIds: [studentId],
      status: "INVITED",
      createdBy: actor(context),
      createdAt: now,
      updatedAt: now,
    });
    await audit(context, deps, "PORTAL_ACCOUNT_CREATED", account.id, {
      accountType: type,
      studentId,
      loginId,
    });
    return { account: view(account), temporaryPassword: password, created: true };
  } catch (error) {
    await deps.identityGateway.delete(identity.username).catch(() => undefined);
    throw error;
  }
}
export async function resetPortalPassword(accountId: string, context: RequestContext, deps: Deps) {
  const classOnly = classAccess(context, studentAccessPermissions.resetPassword);
  const repository = await (deps.repository ?? studentAccessRepository()),
    account = await repository.getAccount(tenant(context), accountId);
  if (!account) throw new NotFoundError("portal account was not found");
  if (classOnly) {
    if (
      account.accountType !== "STUDENT" ||
      account.status === "DISABLED" ||
      account.studentIds.length !== 1 ||
      !account.studentIds[0]
    )
      throw new ForbiddenError(
        "Only active or invited student logins in your section can be reset.",
      );
    await assignedStudent(account.studentIds[0], context, deps);
  }
  const password = temporaryPassword();
  await deps.identityGateway.setTemporaryPassword(account.cognitoUsername, password);
  const updated = await repository.updateAccount({
    ...account,
    status: "INVITED",
    passwordResetAt: new Date(),
    updatedAt: new Date(),
  });
  await audit(context, deps, "PORTAL_PASSWORD_RESET", account.id, {
    accountType: account.accountType,
  });
  return { account: view(updated), temporaryPassword: password };
}

export async function activatePortalAccountLogin(
  tenantId: string,
  cognitoSubject: string,
  repository?: StudentAccessRepository | Promise<StudentAccessRepository>,
) {
  const accounts = await (repository ?? studentAccessRepository());
  const account = await accounts.getAccountBySubject(tenantId, cognitoSubject);
  if (!account || account.status !== "INVITED") return account;
  return accounts.updateAccount({ ...account, status: "ACTIVE", updatedAt: new Date() });
}
