import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryAccessRepository } from "../access.repository";
import { resolvePrincipalAuthorization } from "../authorization.service";
import type { RoleRepository } from "../../roles/roles.repository";
import type { UserRepository } from "../../users/users.repository";
import { InMemoryTenantCapabilityAccessRepository } from "../tenant-capability-access.repository";
import type { TenantCapabilityCode } from "@school-erp/types";

async function resolvePermissionsWithDisabledCapabilities(
  permissionCodes: string[],
  disabledCapabilities: TenantCapabilityCode[],
  roleCode = "TENANT_USER",
) {
  const access = new InMemoryAccessRepository();
  await access.assignRole("tenant-1", "user-1", "role-1", { scopeType: "TENANT" });
  await access.setRolePermissions("tenant-1", "role-1", permissionCodes);
  const now = new Date();
  const users = {
    getByAuthUserId: async () => ({
      id: "user-1",
      tenantId: "tenant-1",
      authUserId: "principal-1",
      email: "tenant-user@example.com",
      name: "Tenant user",
      status: "ACTIVE" as const,
      createdAt: now,
      updatedAt: now,
    }),
  } as unknown as UserRepository;
  const roles = {
    list: async () => [
      {
        id: "role-1",
        tenantId: "tenant-1",
        code: roleCode,
        name: roleCode,
        isSystemRole: false,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
  } as unknown as RoleRepository;
  const snapshot = await resolvePrincipalAuthorization("tenant-1", "principal-1", {
    accessRepository: access,
    userRepository: users,
    roleRepository: roles,
    capabilityRepository: new InMemoryTenantCapabilityAccessRepository(
      new Map([["tenant-1", disabledCapabilities]]),
    ),
  });
  return snapshot?.permissions ?? [];
}

test("authorization is resolved from active tenant role assignments", async () => {
  const access = new InMemoryAccessRepository();
  await access.assignRole("tenant-1", "user-1", "role-1", {
    scopeType: "CAMPUS",
    campusIds: ["campus-1"],
  });
  await access.setRolePermissions("tenant-1", "role-1", [
    "academics.student.read",
    "settings.academicYears.read",
  ]);
  const now = new Date();
  const users = {
    getByAuthUserId: async (tenantId: string, principalId: string) =>
      tenantId === "tenant-1" && principalId === "principal-1"
        ? {
            id: "user-1",
            tenantId,
            authUserId: principalId,
            email: "teacher@example.com",
            name: "Teacher",
            status: "ACTIVE" as const,
            createdAt: now,
            updatedAt: now,
          }
        : null,
  } as unknown as UserRepository;
  const roles = {
    list: async (tenantId: string) => [
      {
        id: "role-1",
        tenantId,
        code: "TEACHER",
        name: "Teacher",
        isSystemRole: true,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
  } as unknown as RoleRepository;

  const snapshot = await resolvePrincipalAuthorization("tenant-1", "principal-1", {
    accessRepository: access,
    userRepository: users,
    roleRepository: roles,
  });

  assert.equal(snapshot?.role, "TEACHER");
  assert.deepEqual(snapshot?.permissions, [
    "academics.student.read",
    "settings.academicyears.read",
  ]);
  assert.deepEqual(snapshot?.scopes[0]?.scope, {
    scopeType: "CAMPUS",
    campusIds: ["campus-1"],
  });
  assert.deepEqual(snapshot?.scopes[0]?.permissions, [
    "academics.student.read",
    "settings.academicyears.read",
  ]);
  assert.equal(
    await resolvePrincipalAuthorization("tenant-2", "principal-1", {
      accessRepository: access,
      userRepository: users,
      roleRepository: roles,
    }),
    null,
  );
});

test("resolved permission scope remains attached to the role that granted it", async () => {
  const access = new InMemoryAccessRepository();
  await access.assignRole("tenant-1", "user-1", "librarian-role", {
    scopeType: "CAMPUS",
    campusIds: ["campus-library"],
  });
  await access.assignRole("tenant-1", "user-1", "accountant-role", {
    scopeType: "CAMPUS",
    campusIds: ["campus-finance"],
  });
  await access.setRolePermissions("tenant-1", "librarian-role", ["academics.student.read"]);
  await access.setRolePermissions("tenant-1", "accountant-role", ["finance.payment.read"]);
  const now = new Date();
  const users = {
    getByAuthUserId: async () => ({
      id: "user-1",
      tenantId: "tenant-1",
      authUserId: "principal-1",
      email: "multi-role@example.com",
      name: "Multi Role User",
      status: "ACTIVE" as const,
      createdAt: now,
      updatedAt: now,
    }),
  } as unknown as UserRepository;
  const roles = {
    list: async () => [
      {
        id: "librarian-role",
        tenantId: "tenant-1",
        code: "LIBRARIAN",
        name: "Librarian",
        isSystemRole: true,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "accountant-role",
        tenantId: "tenant-1",
        code: "ACCOUNTANT",
        name: "Accountant",
        isSystemRole: true,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
  } as unknown as RoleRepository;

  const snapshot = await resolvePrincipalAuthorization("tenant-1", "principal-1", {
    accessRepository: access,
    userRepository: users,
    roleRepository: roles,
  });
  const librarianScope = snapshot?.scopes.find((assignment) => assignment.roleCode === "LIBRARIAN");
  const accountantScope = snapshot?.scopes.find(
    (assignment) => assignment.roleCode === "ACCOUNTANT",
  );

  assert.deepEqual(librarianScope?.permissions, ["academics.student.read"]);
  assert.deepEqual(accountantScope?.permissions, ["finance.payment.read"]);
  assert.deepEqual([...(snapshot?.permissions ?? [])].sort(), [
    "academics.student.read",
    "finance.payment.read",
  ]);
});

test("explicitly disabled tenant capabilities remove their service permissions", async () => {
  const access = new InMemoryAccessRepository();
  await access.assignRole("tenant-1", "user-1", "role-1", { scopeType: "TENANT" });
  await access.setRolePermissions("tenant-1", "role-1", [
    "finance.payment.read",
    "admissions.application.read",
    "settings.institution.read",
  ]);
  const now = new Date();
  const users = {
    getByAuthUserId: async () => ({
      id: "user-1",
      tenantId: "tenant-1",
      authUserId: "principal-1",
      email: "accountant@example.com",
      name: "Accountant",
      status: "ACTIVE" as const,
      createdAt: now,
      updatedAt: now,
    }),
  } as unknown as UserRepository;
  const roles = {
    list: async () => [
      {
        id: "role-1",
        tenantId: "tenant-1",
        code: "ACCOUNTANT",
        name: "Accountant",
        isSystemRole: true,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
  } as unknown as RoleRepository;
  const capabilityRepository = new InMemoryTenantCapabilityAccessRepository(
    new Map([["tenant-1", ["FINANCE"]]]),
  );

  const snapshot = await resolvePrincipalAuthorization("tenant-1", "principal-1", {
    accessRepository: access,
    userRepository: users,
    roleRepository: roles,
    capabilityRepository,
  });

  assert.deepEqual(snapshot?.permissions, [
    "admissions.application.read",
    "settings.institution.read",
  ]);
  assert.equal(snapshot?.capabilities.FINANCE, false);
  assert.equal(snapshot?.capabilities.ADMISSIONS, true);
});

test("each disabled tenant capability removes its permission families and leaves unrelated access", async () => {
  const cases: Array<{
    capability: TenantCapabilityCode;
    blocked: string[];
    retained: string[];
  }> = [
    {
      capability: "STAFF_MANAGEMENT",
      blocked: [
        "identity.employee.read",
        "identity.user.read",
        "identity.users.read",
        "identity.cognito-sync.read",
        "comms.invites.send",
        "academics.timetable.read",
        "academics.teaching-assignment.manage",
      ],
      retained: ["academics.curriculum.read"],
    },
    {
      capability: "ACADEMICS",
      blocked: [
        "academics.classes.read",
        "settings.academic-units.read",
        "admissions.application.read",
        "finance.payment.read",
      ],
      retained: ["identity.role.read"],
    },
    {
      capability: "STUDENT_MANAGEMENT",
      blocked: [
        "academics.student.read",
        "academics.attendance.read",
        "academics.mentoring.assign",
        "academics.student-subject-choice.manage",
        "admissions.application.read",
        "finance.payment.read",
        "identity.student-access.read",
      ],
      retained: ["academics.classes.read"],
    },
    {
      capability: "ADMISSIONS",
      blocked: ["admissions.application.read"],
      retained: ["finance.payment.read", "academics.classes.read"],
    },
    {
      capability: "FINANCE",
      blocked: ["finance.payment.read", "finance.dashboard.read"],
      retained: ["admissions.application.read", "academics.classes.read"],
    },
    {
      capability: "ATTENDANCE",
      blocked: ["academics.attendance.read", "academics.attendance.mark"],
      retained: ["academics.classes.read"],
    },
    {
      capability: "TIMETABLE",
      blocked: ["academics.timetable.read", "academics.faculty-planning.read"],
      retained: ["academics.classes.read", "academics.teacher-workload.read"],
    },
    {
      capability: "EXAMS_RESULTS",
      blocked: [
        "academics.assessment.read",
        "academics.examination.read",
        "academics.marks.record",
      ],
      retained: ["academics.attendance.read"],
    },
    {
      capability: "COMMUNICATIONS",
      blocked: ["academics.daily-update.publish", "settings.notifications.update"],
      retained: ["academics.classes.read", "comms.invites.send"],
    },
    {
      capability: "LEAVE",
      blocked: ["leave.request.read"],
      retained: ["academics.classes.read"],
    },
    {
      capability: "REPORTING",
      blocked: ["reporting.reports.read"],
      retained: ["academics.classes.read"],
    },
    {
      capability: "PARENT_STUDENT_PORTAL",
      blocked: ["identity.student-access.read"],
      retained: ["academics.student.read", "identity.role.read"],
    },
  ];

  for (const scenario of cases) {
    const permissions = await resolvePermissionsWithDisabledCapabilities(
      [...scenario.blocked, ...scenario.retained],
      [scenario.capability],
    );
    for (const permission of scenario.blocked) {
      assert.equal(
        permissions.includes(permission),
        false,
        `${scenario.capability} should remove ${permission}`,
      );
    }
    for (const permission of scenario.retained) {
      assert.equal(
        permissions.includes(permission),
        true,
        `${scenario.capability} should preserve ${permission}`,
      );
    }
  }
});

test("disabling the parent/student portal removes portal-role API permissions only", async () => {
  const portalPermissions = [
    "identity.student-access.read",
    "academics.student.read",
    "finance.fee-order.read",
  ];

  for (const roleCode of ["PARENT", "STUDENT"]) {
    const permissions = await resolvePermissionsWithDisabledCapabilities(
      portalPermissions,
      ["PARENT_STUDENT_PORTAL"],
      roleCode,
    );
    assert.deepEqual(permissions, [], `${roleCode} API access must be disabled with its portal`);
  }

  const staffPermissions = await resolvePermissionsWithDisabledCapabilities(
    portalPermissions,
    ["PARENT_STUDENT_PORTAL"],
    "TEACHER",
  );
  assert.deepEqual(staffPermissions, ["academics.student.read", "finance.fee-order.read"]);
});
