import assert from "node:assert/strict";
import test from "node:test";
import type { InternalServiceInvoker } from "@school-erp/service-client";
import { InternalPlanningReferenceReader } from "../planning-reference.repository";

test("faculty references use bounded tenant-scoped Identity batches", async () => {
  const requests: Array<{ tenantId: string; employeeIds: string[] }> = [];
  const invoker: InternalServiceInvoker = {
    async invoke<T, R>(_name: string, request: { operation: string; payload: T }): Promise<R> {
      assert.equal(request.operation, "GET_EMPLOYEES");
      const payload = request.payload as { tenantId: string; employeeIds: string[] };
      requests.push(payload);
      return payload.employeeIds.map((id) => ({ id, tenantId: payload.tenantId })) as R;
    },
  };
  const reader = new InternalPlanningReferenceReader("identity", "settings", invoker);
  const ids = Array.from({ length: 135 }, (_, index) => `employee-${index}`);
  const employees = await reader.getEmployees("tenant-one", [...ids, ids[0]!]);
  assert.equal(employees.length, 135);
  assert.deepEqual(
    requests.map((item) => item.employeeIds.length),
    [100, 35],
  );
  assert.ok(requests.every((item) => item.tenantId === "tenant-one"));
  assert.deepEqual(await reader.getEmployees("tenant-one", []), []);
  assert.equal(requests.length, 2);
});

test("exam staff options use scoped, server-paginated Identity records", async () => {
  let captured: Record<string, unknown> | undefined;
  const invoker: InternalServiceInvoker = {
    async invoke<T, R>(_name: string, request: { operation: string; payload: T }): Promise<R> {
      assert.equal(request.operation, "LIST_ACTIVE_CAMPUS_EMPLOYEES");
      captured = request.payload as Record<string, unknown>;
      return {
        items: [{ id: "employee-1", fullName: "Ananya Rao", campusIds: ["campus-one"] }],
        page: 2,
        pageSize: 25,
        total: 34,
        totalPages: 2,
      } as R;
    },
  };
  const reader = new InternalPlanningReferenceReader("identity", "settings", invoker);
  const result = await reader.listActiveCampusEmployees("tenant-one", "campus-one", {
    search: "Ananya",
    staffCategory: "TEACHING",
    page: 2,
    pageSize: 25,
  });
  assert.deepEqual(captured, {
    tenantId: "tenant-one",
    campusId: "campus-one",
    search: "Ananya",
    staffCategory: "TEACHING",
    page: 2,
    pageSize: 25,
  });
  assert.equal(result.items[0]?.fullName, "Ananya Rao");
  assert.equal(result.total, 34);
});
