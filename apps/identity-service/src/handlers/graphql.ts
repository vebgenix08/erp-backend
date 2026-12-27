import { studentPortraits } from "../modules/student-access/student-portraits";
import type { RequestContext } from "@school-erp/api";
import { normalizePermissions, requirePermission } from "@school-erp/auth";
import { ForbiddenError, NotFoundError, ValidationError, toGraphqlError } from "@school-erp/errors";
import { createLogger } from "@school-erp/logger";
import { accessPermissions } from "../modules/access/access.permissions";
import {
  assignUserRole,
  bootstrapCurrentTenantAdmin,
  getAccessSnapshot,
  getAssignmentPage,
  revokeUserRole,
  saveRolePermissions,
} from "../modules/access/access.service";
import { rolePermissions } from "../modules/roles/roles.permissions";
import { createRole, listRolePage, listRoles, updateRole } from "../modules/roles/roles.service";
import { userPermissions } from "../modules/users/users.permissions";
import { listUserPage, listUsers } from "../modules/users/users.service";
import { hydrateIdentityRuntimeConfig } from "./runtime-config";
import { CognitoStaffIdentityGateway } from "./cognito-staff-identity";
import { identityAuditRepository } from "../modules/access/identity-audit.repository";
import { employeePermissions } from "../modules/employees/employees.permissions";
import {
  createEmployee,
  deactivateEmployee,
  getEmployee,
  listEmployeeInviteAttempts,
  listEmployeeInviteDeliveryEvents,
  listEmployeePage,
  listEmployees,
  reactivateEmployee,
  resendEmployeeInvite,
  resolveEmployeeByPrincipal,
  resolvePrincipalDisplayName,
  updateEmployee,
} from "../modules/employees/employees.service";
import { employeeRepository } from "../modules/employees/employees.repository";
import { resolvePrincipalAuthorization } from "../modules/access/authorization.service";
import { CognitoPortalIdentityGateway } from "./cognito-portal-identity";
import { studentAccessPermissions } from "../modules/student-access/student-access.permissions";
import {
  configureInstitutionAccess,
  getInstitutionAccessSettings,
  getMyPortalContext,
  submitMyPractice,
  setMyPortalProfilePhoto,
  getMyPortalFeeLedger,
  getMyPortalSemesterAttendance,
  getMyPortalPaymentAvailability,
  getMyPortalReceiptPdf,
  createMyPortalRazorpayOrder,
  verifyMyPortalRazorpayPayment,
  recordMyPortalRazorpayCheckoutOutcome,
  getStudentPortalAccess,
  provisionPortalAccount,
  resetPortalPassword,
} from "../modules/student-access/student-access.service";
import { readIdentityDashboardSlice } from "../modules/admin-dashboard/admin-dashboard-slice.repository";
import {
  handleIdentitySessionHttp,
  isIdentityHttpApiEvent,
} from "../modules/session/session-http.adapter";

interface AppSyncIdentity {
  sub?: string;
  claims?: Record<string, unknown>;
}

const logger = createLogger("identity-service");
export interface IdentityGraphqlEvent {
  info: { fieldName: string };
  arguments?: Record<string, unknown>;
  identity?: AppSyncIdentity | null;
  request?: { headers?: Record<string, string> };
  source?: string;
  operation?: string;
  payload?: Record<string, unknown>;
}

const TENANT_ADMIN_PERMISSIONS = [
  ...Object.values(userPermissions),
  ...Object.values(rolePermissions),
  ...Object.values(accessPermissions),
  ...Object.values(employeePermissions),
  ...Object.values(studentAccessPermissions),
];

function claim(claims: Record<string, unknown>, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = claims[name];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

export function createIdentityGraphqlContext(event: IdentityGraphqlEvent): RequestContext {
  const claims = event.identity?.claims ?? {};
  const groupsValue = claims["cognito:groups"];
  const groups = Array.isArray(groupsValue)
    ? groupsValue
    : typeof groupsValue === "string"
      ? groupsValue.split(",")
      : [];
  const role =
    claim(claims, "custom:role", "role") ??
    (groups.includes("TENANT_ADMIN") ? "TENANT_ADMIN" : undefined);
  const userId = event.identity?.sub ?? claim(claims, "sub");
  const tenantId = claim(claims, "custom:tenantId", "tenantId");
  if (!userId || !tenantId) throw new ForbiddenError("authenticated tenant identity is required");
  const permissions = normalizePermissions([
    ...(role === "TENANT_ADMIN" ? TENANT_ADMIN_PERMISSIONS : []),
    ...normalizePermissions(claims["custom:permissions"] ?? claims.permissions),
  ]);
  return {
    requestId: event.request?.headers?.["x-amzn-trace-id"] ?? `gql_${crypto.randomUUID()}`,
    path: `graphql:${event.info.fieldName}`,
    method: "POST",
    headers: event.request?.headers ?? {},
    query: {},
    body: event.arguments ?? {},
    params: {},
    tenantContext: { tenantId, source: "jwt-claims", resolvedAt: new Date() },
    authContext: {
      source: "jwt-claims",
      authenticatedAt: new Date(),
      user: { id: userId, email: claim(claims, "email"), role, permissions, source: "jwt-claims" },
    },
  };
}

export function hasTrustedTenantAdminGroup(event: IdentityGraphqlEvent): boolean {
  const value = event.identity?.claims?.["cognito:groups"];
  const groups = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",").map((group) => group.trim())
      : [];
  return groups.includes("TENANT_ADMIN");
}

function input(args: Record<string, unknown>): Record<string, unknown> {
  if (!args.input || typeof args.input !== "object" || Array.isArray(args.input))
    throw new ValidationError([{ field: "input", message: "input is required" }]);
  return args.input as Record<string, unknown>;
}
function requiredStringArgument(args: Record<string, unknown>, field: string): string {
  const value = args[field];
  if (typeof value !== "string" || !value.trim())
    throw new ValidationError([{ field, message: `${field} is required` }]);
  return value.trim();
}
function requiredId(args: Record<string, unknown>): string {
  return requiredStringArgument(args, "id");
}

export async function handleIdentityGraphql(event: IdentityGraphqlEvent): Promise<unknown> {
  const context = createIdentityGraphqlContext(event);
  // Only Cognito's server-managed group can trigger first-admin bootstrap.
  // custom:role is a display/assignment claim, never proof of admin authority.
  if (hasTrustedTenantAdminGroup(event)) await bootstrapCurrentTenantAdmin(context);
  const resolvedAuthorization = await resolvePrincipalAuthorization(
    context.tenantContext!.tenantId!,
    context.authContext!.user!.id,
  );
  context.authContext!.user = resolvedAuthorization
    ? {
        ...context.authContext!.user!,
        role: resolvedAuthorization.role,
        roles: resolvedAuthorization.roles,
        scopes: resolvedAuthorization.scopes,
        permissions: resolvedAuthorization.permissions as never,
      }
    : {
        ...context.authContext!.user!,
        role: undefined,
        roles: [],
        scopes: [],
        permissions: [],
      };
  const args = event.arguments ?? {};
  const runtime =
    (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env ?? {};
  const userPoolId = runtime.COGNITO_USER_POOL_ID?.trim();
  const academicsFunctionName =
    runtime.ACADEMICS_FUNCTION_NAME?.trim() ||
    (runtime.STAGE?.trim() ? `academics-service-graphql-${runtime.STAGE.trim()}` : undefined);
  const settingsFunctionName =
    runtime.SETTINGS_FUNCTION_NAME?.trim() ||
    (runtime.STAGE?.trim() ? `settings-service-graphql-${runtime.STAGE.trim()}` : undefined);
  const financeFunctionName =
    runtime.FINANCE_FUNCTION_NAME?.trim() ||
    (runtime.STAGE?.trim() ? `finance-service-graphql-${runtime.STAGE.trim()}` : undefined);
  const storageFunctionName =
    runtime.STORAGE_FUNCTION_NAME?.trim() ||
    (runtime.STAGE?.trim() ? `storage-service-files-${runtime.STAGE.trim()}` : undefined);
  const employeeDeps = userPoolId
    ? { identityGateway: new CognitoStaffIdentityGateway(userPoolId, runtime.AWS_REGION) }
    : {};
  const portalDeps =
    userPoolId && academicsFunctionName
      ? {
          identityGateway: new CognitoPortalIdentityGateway(userPoolId, runtime.AWS_REGION),
          academicsFunctionName,
          ...(financeFunctionName ? { financeFunctionName } : {}),
          ...(settingsFunctionName ? { settingsFunctionName } : {}),
          ...(storageFunctionName ? { storageFunctionName } : {}),
        }
      : null;
  switch (event.info.fieldName) {
    case "identityUsers":
      requirePermission(context.authContext, userPermissions.list);
      await bootstrapCurrentTenantAdmin(context);
      return listUsers(context.tenantContext);
    case "identityUserPage":
      requirePermission(context.authContext, userPermissions.list);
      await bootstrapCurrentTenantAdmin(context);
      return listUserPage(context.tenantContext, (args.filter ?? {}) as never);
    case "identityRoles":
      requirePermission(context.authContext, rolePermissions.list);
      return listRoles(context.tenantContext);
    case "identityRolePage":
      requirePermission(context.authContext, rolePermissions.list);
      return listRolePage(context.tenantContext, (args.filter ?? {}) as never);
    case "identityAccess":
      return getAccessSnapshot(context);
    case "identityAssignmentPage":
      return getAssignmentPage((args.filter ?? {}) as never, context);
    case "employees":
      return listEmployees(context, employeeDeps, args.filter as never);
    case "employeePage":
      return listEmployeePage(context, employeeDeps, args.filter as never);
    case "employee":
      return getEmployee(requiredId(args), context, employeeDeps);
    case "employeeInviteAttempts":
      return listEmployeeInviteAttempts(requiredId(args), context, employeeDeps);
    case "employeeInviteDeliveryEvents":
      return listEmployeeInviteDeliveryEvents(requiredId(args), context, employeeDeps);
    case "institutionAccessSettings":
      if (!portalDeps) throw new Error("portal account service is not configured");
      return getInstitutionAccessSettings(context, portalDeps);
    case "studentPortalAccess":
      if (!portalDeps) throw new Error("portal account service is not configured");
      return getStudentPortalAccess(requiredId(args), context, portalDeps);
    case "submitMyPractice":
      if (!portalDeps) throw new Error("portal account service is not configured");
      return submitMyPractice(input(args), context, portalDeps);
    case "myPortalContext":
      if (!portalDeps) throw new Error("portal account service is not configured");
      return getMyPortalContext(context, portalDeps);
    case "setMyPortalProfilePhoto": {
      if (!portalDeps) throw new Error("portal account service is not configured");
      const fileId = args.fileId;
      if (fileId !== null && fileId !== undefined && typeof fileId !== "string") {
        throw new ValidationError([
          { field: "fileId", message: "fileId must be a string or null" },
        ]);
      }
      return setMyPortalProfilePhoto(
        typeof fileId === "string" ? fileId : null,
        context,
        portalDeps,
      );
    }
    case "myPortalSemesterAttendance":
      if (!portalDeps) throw new Error("portal account service is not configured");
      return getMyPortalSemesterAttendance(
        requiredStringArgument(args, "studentId"),
        requiredStringArgument(args, "semesterId"),
        context,
        portalDeps,
      );
    case "myPortalFeeLedger":
      if (!portalDeps) throw new Error("portal account service is not configured");
      return getMyPortalFeeLedger(
        requiredStringArgument(args, "studentId"),
        context,
        portalDeps,
        typeof args.academicYearId === "string" ? args.academicYearId : undefined,
      );
    case "myPortalPaymentAvailability":
      if (!portalDeps) throw new Error("portal account service is not configured");
      return getMyPortalPaymentAvailability(context, portalDeps);
    case "myPortalReceiptPdf":
      if (!portalDeps) throw new Error("portal account service is not configured");
      return getMyPortalReceiptPdf(requiredStringArgument(args, "paymentId"), context, portalDeps);
    case "createMyPortalRazorpayOrder":
      if (!portalDeps) throw new Error("portal account service is not configured");
      return createMyPortalRazorpayOrder(input(args), context, portalDeps);
    case "verifyMyPortalRazorpayPayment":
      if (!portalDeps) throw new Error("portal account service is not configured");
      return verifyMyPortalRazorpayPayment(input(args), context, portalDeps);
    case "recordMyPortalRazorpayCheckoutOutcome":
      if (!portalDeps) throw new Error("portal account service is not configured");
      return recordMyPortalRazorpayCheckoutOutcome(input(args), context, portalDeps);
    case "createEmployee": {
      const payload = input(args);
      if (typeof payload.customFields === "string") {
        try {
          payload.customFields = JSON.parse(payload.customFields);
        } catch {
          throw new ValidationError([
            { field: "input.customFields", message: "customFields must be valid JSON" },
          ]);
        }
      }
      return createEmployee(payload, context, employeeDeps);
    }
    case "updateEmployee": {
      const payload = input(args);
      if (typeof payload.customFields === "string") {
        try {
          payload.customFields = JSON.parse(payload.customFields);
        } catch {
          throw new ValidationError([
            { field: "input.customFields", message: "customFields must be valid JSON" },
          ]);
        }
      }
      return updateEmployee(requiredId(args), payload, context, employeeDeps);
    }
    case "resendEmployeeInvite":
      return resendEmployeeInvite(requiredId(args), context, employeeDeps);
    case "deactivateEmployee":
      return deactivateEmployee(requiredId(args), context, employeeDeps);
    case "reactivateEmployee":
      return reactivateEmployee(requiredId(args), context, employeeDeps);
    case "configureInstitutionAccess":
      if (!portalDeps) throw new Error("portal account service is not configured");
      return configureInstitutionAccess(input(args), context, portalDeps);
    case "provisionPortalAccount":
      if (!portalDeps) throw new Error("portal account service is not configured");
      return provisionPortalAccount(input(args), context, portalDeps);
    case "resetPortalPassword":
      if (!portalDeps) throw new Error("portal account service is not configured");
      return resetPortalPassword(requiredId(args), context, portalDeps);
    case "createIdentityRole": {
      requirePermission(context.authContext, rolePermissions.create);
      const result = await createRole(context.tenantContext, input(args));
      if (!result) throw new NotFoundError("created role could not be loaded");
      await (
        await identityAuditRepository()
      ).append({
        id: `identity_audit_${crypto.randomUUID()}`,
        tenantId: context.tenantContext!.tenantId!,
        actorId: context.authContext!.user!.id,
        action: "ROLE_CREATED",
        entityType: "ROLE",
        entityId: result.id,
        details: { code: result.code, name: result.name },
        createdAt: new Date(),
      });
      return result;
    }
    case "updateIdentityRole": {
      requirePermission(context.authContext, rolePermissions.update);
      const result = await updateRole(context.tenantContext, requiredId(args), input(args));
      if (!result) throw new NotFoundError("role not found");
      await (
        await identityAuditRepository()
      ).append({
        id: `identity_audit_${crypto.randomUUID()}`,
        tenantId: context.tenantContext!.tenantId!,
        actorId: context.authContext!.user!.id,
        action: "ROLE_UPDATED",
        entityType: "ROLE",
        entityId: result.id,
        details: { name: result.name, isActive: result.isActive },
        createdAt: new Date(),
      });
      return result;
    }
    case "deactivateIdentityRole": {
      requirePermission(context.authContext, rolePermissions.deactivate);
      const result = await updateRole(context.tenantContext, requiredId(args), { isActive: false });
      if (!result) throw new NotFoundError("role not found");
      await (
        await identityAuditRepository()
      ).append({
        id: `identity_audit_${crypto.randomUUID()}`,
        tenantId: context.tenantContext!.tenantId!,
        actorId: context.authContext!.user!.id,
        action: "ROLE_DEACTIVATED",
        entityType: "ROLE",
        entityId: result.id,
        createdAt: new Date(),
      });
      return result;
    }
    case "assignIdentityUserRole":
      return assignUserRole(input(args), context);
    case "revokeIdentityUserRole": {
      const result = await revokeUserRole(requiredId(args), context);
      if (!result) throw new NotFoundError("role assignment not found");
      return result;
    }
    case "saveIdentityRolePermissions":
      return saveRolePermissions(input(args), context);
    default:
      throw new NotFoundError(`unsupported identity GraphQL field: ${event.info.fieldName}`);
  }
}

export async function handler(event: IdentityGraphqlEvent | unknown): Promise<unknown> {
  if (isIdentityHttpApiEvent(event)) {
    await hydrateIdentityRuntimeConfig();
    return handleIdentitySessionHttp(event);
  }
  const graphqlEvent = event as IdentityGraphqlEvent;
  try {
    await hydrateIdentityRuntimeConfig();
    if (graphqlEvent.source === "erp.internal") {
      const tenantId = graphqlEvent.payload?.tenantId;
      if (typeof tenantId !== "string" || !tenantId.trim()) {
        throw new ValidationError([{ field: "tenantId", message: "tenantId is required" }]);
      }
      if (graphqlEvent.operation === "TEACHING_BIRTHDAYS") {
        const campusId = graphqlEvent.payload?.campusId,
          day = graphqlEvent.payload?.day;
        if (typeof campusId !== "string" || typeof day !== "string" || !campusId)
          throw new Error("A campus and date are required");
        const { getCollection } = await import("@school-erp/mongodb");
        const rows = await (
          await getCollection<{
            tenantId: string;
            id: string;
            status: string;
            staffCategory: string;
            campusIds: string[];
            dateOfBirth?: Date;
            phone?: string;
            fullName: string;
          }>("identity_employees")
        )
          .find(
            { tenantId, status: "ACTIVE", staffCategory: "TEACHING", campusIds: campusId },
            { projection: { id: 1, fullName: 1, phone: 1, dateOfBirth: 1 } },
          )
          .toArray();
        return {
          result: rows
            .filter((r) => r.dateOfBirth?.toISOString().slice(5, 10) === day.slice(5))
            .map((r) => ({ id: r.id, name: r.fullName, phone: r.phone || "", staff: true })),
        };
      }
      if (graphqlEvent.operation === "STUDENT_PORTRAITS")
        return {
          result: await studentPortraits(tenantId.trim(), graphqlEvent.payload?.studentIds),
        };
      if (graphqlEvent.operation === "GET_EMPLOYEES") {
        const ids = graphqlEvent.payload?.employeeIds;
        if (
          !Array.isArray(ids) ||
          ids.length > 100 ||
          ids.some((id) => typeof id !== "string" || !id.trim())
        ) {
          throw new ValidationError([
            { field: "employeeIds", message: "up to 100 valid employee identifiers are required" },
          ]);
        }
        if (!employeeRepository.getMany) throw new Error("Employee batch lookup is unavailable");
        return {
          result: await employeeRepository.getMany(tenantId.trim(), [
            ...new Set(ids.map((id) => String(id).trim())),
          ]),
        };
      }
      if (graphqlEvent.operation === "LIST_ACTIVE_CAMPUS_EMPLOYEES") {
        const campusId = graphqlEvent.payload?.campusId;
        const search = graphqlEvent.payload?.search;
        const staffCategory = graphqlEvent.payload?.staffCategory;
        const page = Number(graphqlEvent.payload?.page ?? 1);
        const pageSize = Number(graphqlEvent.payload?.pageSize ?? 50);
        if (typeof campusId !== "string" || !campusId.trim()) {
          throw new ValidationError([{ field: "campusId", message: "campusId is required" }]);
        }
        if (
          !Number.isInteger(page) ||
          page < 1 ||
          !Number.isInteger(pageSize) ||
          pageSize < 1 ||
          pageSize > 100 ||
          (search !== undefined && typeof search !== "string") ||
          (staffCategory !== undefined &&
            staffCategory !== "TEACHING" &&
            staffCategory !== "NON_TEACHING")
        ) {
          throw new ValidationError([
            { field: "page", message: "employee page and search values are invalid" },
          ]);
        }
        const result = await employeeRepository.listPage(tenantId.trim(), {
          campusId: campusId.trim(),
          status: "ACTIVE",
          ...(staffCategory ? { staffCategory } : {}),
          ...(typeof search === "string" && search.trim() ? { search: search.trim() } : {}),
          page,
          pageSize,
          sortBy: "fullName",
          sortDirection: "ASC",
        });
        return {
          result: {
            items: result.items.map((employee) => ({
              id: employee.id,
              fullName: employee.fullName,
              employeeCode: employee.employeeCode,
              staffCategory: employee.staffCategory,
              staffType: employee.staffType,
              status: employee.status,
              campusIds: employee.campusIds,
            })),
            page: result.page,
            pageSize: result.pageSize,
            total: result.total,
            totalPages: result.totalPages,
          },
        };
      }
      if (graphqlEvent.operation === "GET_EMPLOYEE") {
        const employeeId = graphqlEvent.payload?.employeeId;
        if (typeof employeeId !== "string" || !employeeId.trim()) {
          throw new ValidationError([{ field: "employeeId", message: "employeeId is required" }]);
        }
        const employee = await employeeRepository.get(tenantId.trim(), employeeId.trim());
        if (!employee) throw new NotFoundError("employee was not found");
        return { result: employee };
      }
      if (graphqlEvent.operation === "GET_EMPLOYEE_BY_PRINCIPAL") {
        const principalId = graphqlEvent.payload?.principalId;
        if (typeof principalId !== "string" || !principalId.trim()) {
          throw new ValidationError([{ field: "principalId", message: "principalId is required" }]);
        }
        const employee = await resolveEmployeeByPrincipal(tenantId, principalId);
        return { result: employee };
      }
      if (graphqlEvent.operation === "GET_PRINCIPAL_DISPLAY_NAME") {
        const principalId = graphqlEvent.payload?.principalId;
        if (typeof principalId !== "string" || !principalId.trim()) {
          throw new ValidationError([{ field: "principalId", message: "principalId is required" }]);
        }
        return { result: await resolvePrincipalDisplayName(tenantId, principalId) };
      }
      if (graphqlEvent.operation === "GET_PRINCIPAL_DISPLAY_NAMES") {
        const principalIds = graphqlEvent.payload?.principalIds;
        if (
          !Array.isArray(principalIds) ||
          principalIds.length > 100 ||
          principalIds.some((id) => typeof id !== "string" || !id.trim())
        ) {
          throw new ValidationError([
            {
              field: "principalIds",
              message: "up to 100 valid principal identifiers are required",
            },
          ]);
        }
        const uniqueIds = [...new Set(principalIds.map((id) => String(id).trim()))];
        const names = await Promise.all(
          uniqueIds.map(
            async (principalId) =>
              [principalId, await resolvePrincipalDisplayName(tenantId, principalId)] as const,
          ),
        );
        return { result: Object.fromEntries(names) };
      }
      if (graphqlEvent.operation === "GET_ADMIN_DASHBOARD_SLICE") {
        const scope = graphqlEvent.payload?.scope;
        if (!scope || typeof scope !== "object" || Array.isArray(scope)) {
          throw new ValidationError([{ field: "scope", message: "scope is required" }]);
        }
        return {
          result: await readIdentityDashboardSlice(tenantId.trim(), scope as never),
        };
      }
      if (graphqlEvent.operation === "RESOLVE_AUTHORIZATION") {
        const principalId = graphqlEvent.payload?.principalId;
        if (typeof principalId !== "string" || !principalId.trim()) {
          throw new ValidationError([{ field: "principalId", message: "principalId is required" }]);
        }
        return {
          result: await resolvePrincipalAuthorization(tenantId.trim(), principalId.trim()),
        };
      }
      throw new NotFoundError(`unsupported internal identity operation: ${graphqlEvent.operation}`);
    }
    return await handleIdentityGraphql(graphqlEvent);
  } catch (error) {
    const traceId = graphqlEvent.request?.headers?.["x-amzn-trace-id"];
    logger.error("Identity GraphQL request failed", {
      requestId: traceId,
      operation: graphqlEvent.info?.fieldName ?? graphqlEvent.operation ?? "unknown",
      errorName: error instanceof Error ? error.name : "UnknownError",
      errorMessage: error instanceof Error ? error.message : String(error),
      ...(error instanceof Error && error.stack ? { errorStack: error.stack } : {}),
    });
    const graphqlError = toGraphqlError(error, traceId);
    const runtime =
      (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process
        ?.env ?? {};
    if (
      runtime.STAGE === "dev" &&
      graphqlError.name === "INTERNAL_SERVER_ERROR" &&
      error instanceof Error
    ) {
      graphqlError.message = error.message;
    }
    throw graphqlError;
  }
}
