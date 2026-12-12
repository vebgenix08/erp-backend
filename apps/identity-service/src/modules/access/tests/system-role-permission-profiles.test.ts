import assert from "node:assert/strict";
import test from "node:test";
import { PERMISSION_CATALOG } from "../access.model";
import {
  recommendedSystemRolePermissions,
  SYSTEM_ROLE_PERMISSION_PROFILES,
} from "../system-role-permission-profiles";

const SYSTEM_ROLE_CODES = [
  "TENANT_ADMIN",
  "ADMIN",
  "PRINCIPAL",
  "VICE_PRINCIPAL",
  "DEAN",
  "HOD",
  "ACADEMIC_COORDINATOR",
  "ACCOUNTANT",
  "ADMISSION_OFFICER",
  "TEACHER",
  "CLASS_TEACHER",
  "LIBRARIAN",
  "TRANSPORT_MANAGER",
  "HOSTEL_WARDEN",
  "EXAM_COORDINATOR",
  "HR_MANAGER",
  "STUDENT",
  "PARENT",
] as const;

test("every system role has an explicit profile and portal roles stay outside the role matrix", () => {
  const catalog = PERMISSION_CATALOG.map((permission) => permission.code);
  const profiles = recommendedSystemRolePermissions(catalog);

  assert.deepEqual(
    profiles.map((profile) => profile.roleCode).sort(),
    [...SYSTEM_ROLE_CODES].sort(),
  );
  profiles.forEach((profile) => {
    if (profile.roleCode === "STUDENT" || profile.roleCode === "PARENT") {
      assert.deepEqual(profile.permissions, [], `${profile.roleCode} uses linked portal access`);
    } else {
      assert.ok(profile.permissions.length > 0, profile.roleCode);
    }
  });
});

test("recommended permission profiles only contain unique catalog permissions", () => {
  const catalog = new Set(PERMISSION_CATALOG.map((permission) => permission.code));

  Object.entries(SYSTEM_ROLE_PERMISSION_PROFILES).forEach(([roleCode, permissions]) => {
    assert.equal(new Set(permissions).size, permissions.length, `${roleCode} contains duplicates`);
    permissions.forEach((permission) =>
      assert.ok(catalog.has(permission), `${roleCode} contains unknown permission ${permission}`),
    );
  });
});

test("service role recommendations expose only their scoped read areas", () => {
  assert.equal(
    PERMISSION_CATALOG.find((permission) => permission.code === "academics.student.directory.read")
      ?.action,
    "Read",
    "the limited student directory permission must be categorized as routine view access",
  );

  for (const roleCode of ["LIBRARIAN", "TRANSPORT_MANAGER", "HOSTEL_WARDEN"]) {
    const permissions = SYSTEM_ROLE_PERMISSION_PROFILES[roleCode] ?? [];
    assert.ok(permissions.includes("academics.student.directory.read"), roleCode);
    assert.ok(!permissions.includes("academics.student.read"), roleCode);
    assert.ok(!permissions.includes("academics.structure.read"), roleCode);
    assert.ok(
      !permissions.some((permission) => /\.(create|update|delete|manage)$/.test(permission)),
    );
    assert.ok(!permissions.some((permission) => permission.startsWith("finance.")));
    assert.ok(!permissions.some((permission) => permission.startsWith("admissions.")));
  }
});

test("HR Manager recommendation is limited to staff records, not account or role administration", () => {
  const hrManager = SYSTEM_ROLE_PERMISSION_PROFILES.HR_MANAGER ?? [];

  assert.ok(hrManager.includes("identity.employee.read"));
  assert.ok(hrManager.includes("identity.employee.create"));
  assert.ok(hrManager.includes("identity.employee.update"));
  assert.ok(hrManager.includes("identity.role.read"));
  assert.ok(!hrManager.includes("identity.employee.invite"));
  assert.ok(!hrManager.includes("identity.employee.disableLogin"));
  assert.ok(!hrManager.includes("identity.role.assign"));
  assert.ok(!hrManager.some((permission) => permission.startsWith("identity.user.")));
});

test("accountant recommendation supports assigned finance, admissions, and read-only student access", () => {
  const accountant = SYSTEM_ROLE_PERMISSION_PROFILES.ACCOUNTANT ?? [];

  assert.ok(accountant.includes("identity.student-access.read"));
  assert.ok(!accountant.includes("identity.student-access.manage"));
  assert.ok(!accountant.includes("identity.student-access.reset-password"));
  assert.ok(accountant.includes("finance.payment.collect"));
  assert.ok(accountant.includes("finance.reconciliation.manage"));
  assert.ok(accountant.includes("settings.templates.read"));
  assert.ok(accountant.includes("admissions.enquiry.create"));
  assert.ok(accountant.includes("admissions.application.read"));
  assert.ok(accountant.includes("admissions.application.create"));
  assert.ok(accountant.includes("admissions.application.approve"));
  assert.ok(accountant.includes("admissions.admission.confirm"));
  assert.ok(accountant.includes("academics.student.create"));
  assert.ok(!accountant.includes("academics.student.update"));
  assert.ok(!accountant.includes("academics.enrollment.create"));
  assert.ok(!accountant.includes("identity.permissions.assign"));
  assert.ok(!accountant.includes("finance.payment-gateway.manage"));
  assert.ok(!accountant.includes("finance.setup.manage"));
});

test("institution examinations are configured only by administrative exam roles", () => {
  const admin = SYSTEM_ROLE_PERMISSION_PROFILES.ADMIN ?? [];
  const examCoordinator = SYSTEM_ROLE_PERMISSION_PROFILES.EXAM_COORDINATOR ?? [];
  const hod = SYSTEM_ROLE_PERMISSION_PROFILES.HOD ?? [];
  const teacher = SYSTEM_ROLE_PERMISSION_PROFILES.TEACHER ?? [];

  assert.ok(admin.includes("academics.assessment.manage"));
  assert.ok(admin.includes("academics.examination.manage"));
  assert.ok(examCoordinator.includes("academics.assessment.manage"));
  assert.ok(examCoordinator.includes("academics.examination.manage"));
  assert.ok(!hod.includes("academics.assessment.manage"));
  assert.ok(!teacher.includes("academics.assessment.manage"));
  assert.ok(!hod.includes("academics.examination.manage"));
  assert.ok(!teacher.includes("academics.examination.manage"));
  assert.ok(hod.includes("academics.assessment.read"));
  assert.ok(hod.includes("academics.examination.read"));
  assert.ok(teacher.includes("academics.assessment.read"));
  assert.ok(teacher.includes("academics.examination.read"));
  assert.ok(teacher.includes("academics.examination.conduct"));
  assert.ok(teacher.includes("academics.examination.evaluate"));
  assert.ok(!teacher.includes("academics.examination.manage"));
  assert.ok(teacher.includes("academics.teacher-content.manage"));
  assert.ok(admin.includes("academics.examination.conduct"));
  assert.ok(!admin.includes("academics.examination.evaluate"));
  assert.ok(
    !(SYSTEM_ROLE_PERMISSION_PROFILES.PRINCIPAL ?? []).includes("academics.examination.evaluate"),
  );
  assert.ok(
    !(SYSTEM_ROLE_PERMISSION_PROFILES.VICE_PRINCIPAL ?? []).includes(
      "academics.examination.evaluate",
    ),
  );
  assert.ok(
    !(SYSTEM_ROLE_PERMISSION_PROFILES.EXAM_COORDINATOR ?? []).includes(
      "academics.examination.evaluate",
    ),
  );
  assert.ok(
    !(SYSTEM_ROLE_PERMISSION_PROFILES.EXAM_COORDINATOR ?? []).includes("academics.marks.record"),
  );
});
