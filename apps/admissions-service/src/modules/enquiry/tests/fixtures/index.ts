import { resolveAuthFromRequest } from "@school-erp/auth";
import { resolveTenantFromRequest } from "@school-erp/tenancy";

export function createEnquiryServiceContext(
  overrides: {
    tenantId?: string;
    userId?: string;
    permissions?: string[] | string;
    requestId?: string;
  } = {},
) {
  const request = {
    requestId: overrides.requestId ?? "req_test_1",
    headers: {
      "x-user-id": overrides.userId ?? "user_test_1",
      "x-user-permissions":
        overrides.permissions ??
        "admissions.enquiry.read admissions.enquiry.create admissions.enquiry.update admissions.enquiry.close",
      "x-tenant-id": overrides.tenantId ?? "tenant_test_1",
    },
  };

  const authContext = resolveAuthFromRequest(request);
  if (authContext.user) {
    authContext.user.scopes = [
      {
        assignmentId: "assignment_tenant_test",
        roleId: "role_tenant_test",
        roleCode: "TENANT_ADMIN",
        scope: { scopeType: "TENANT" },
        permissions: [...authContext.user.permissions],
      },
    ];
  }
  return {
    tenantContext: resolveTenantFromRequest(request),
    authContext,
    requestId: request.requestId,
  };
}

export function createScopedEnquiryServiceContext(campusId: string) {
  const context = createEnquiryServiceContext();
  if (context.authContext.user) {
    context.authContext.user.scopes = [
      {
        assignmentId: "assignment_campus_test",
        roleId: "role_admission_officer_test",
        roleCode: "ADMISSION_OFFICER",
        scope: { scopeType: "CAMPUS", campusIds: [campusId] },
        permissions: [...context.authContext.user.permissions],
      },
    ];
  }
  return context;
}

export function createEnquiryInput(overrides: Record<string, unknown> = {}) {
  return {
    studentName: "Alice Example",
    parentName: "Parent Example",
    phone: "+1 555 0100",
    source: "Walk-in",
    ...overrides,
  };
}
