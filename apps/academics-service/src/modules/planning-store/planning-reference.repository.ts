import { internalServiceInvoker, type InternalServiceInvoker } from "@school-erp/service-client";
import type { PlanningDocument } from "./planning-store.repository";

export interface PlanningReferenceReader {
  getEmployee(tenantId: string, employeeId: string): Promise<PlanningDocument>;
  getEmployees?(tenantId: string, employeeIds: string[]): Promise<PlanningDocument[]>;
  listActiveCampusEmployees?(
    tenantId: string,
    campusId: string,
    input: {
      search?: string;
      staffCategory?: "TEACHING" | "NON_TEACHING";
      page: number;
      pageSize: number;
    },
  ): Promise<{
    items: PlanningDocument[];
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  }>;
  getEmployeeByPrincipal(tenantId: string, principalId: string): Promise<PlanningDocument | null>;
  getProgramUnit?(
    tenantId: string,
    academicUnitId: string,
  ): Promise<{ type: string; status: string; campusId: string }>;
  getAcademicYear(tenantId: string, academicYearId: string): Promise<PlanningDocument>;
  listAcademicYears(tenantId: string): Promise<PlanningDocument[]>;
  listCampuses(tenantId: string): Promise<PlanningDocument[]>;
}

export class InternalPlanningReferenceReader implements PlanningReferenceReader {
  constructor(
    private readonly identityFunctionName: string,
    private readonly settingsFunctionName: string,
    private readonly invoker: InternalServiceInvoker = internalServiceInvoker(),
  ) {}

  getEmployee(tenantId: string, employeeId: string) {
    return this.invoker.invoke<{ tenantId: string; employeeId: string }, PlanningDocument>(
      this.identityFunctionName,
      {
        operation: "GET_EMPLOYEE",
        payload: { tenantId, employeeId },
      },
    );
  }

  async getEmployees(tenantId: string, employeeIds: string[]) {
    const ids = [...new Set(employeeIds)];
    const records: PlanningDocument[] = [];
    for (let offset = 0; offset < ids.length; offset += 100) {
      records.push(
        ...(await this.invoker.invoke<
          { tenantId: string; employeeIds: string[] },
          PlanningDocument[]
        >(this.identityFunctionName, {
          operation: "GET_EMPLOYEES",
          payload: { tenantId, employeeIds: ids.slice(offset, offset + 100) },
        })),
      );
    }
    return records;
  }

  listActiveCampusEmployees(
    tenantId: string,
    campusId: string,
    input: {
      search?: string;
      staffCategory?: "TEACHING" | "NON_TEACHING";
      page: number;
      pageSize: number;
    },
  ) {
    return this.invoker.invoke<
      {
        tenantId: string;
        campusId: string;
        search?: string;
        staffCategory?: "TEACHING" | "NON_TEACHING";
        page: number;
        pageSize: number;
      },
      {
        items: PlanningDocument[];
        page: number;
        pageSize: number;
        total: number;
        totalPages: number;
      }
    >(this.identityFunctionName, {
      operation: "LIST_ACTIVE_CAMPUS_EMPLOYEES",
      payload: { tenantId, campusId, ...input },
    });
  }

  getEmployeeByPrincipal(tenantId: string, principalId: string) {
    return this.invoker.invoke<{ tenantId: string; principalId: string }, PlanningDocument | null>(
      this.identityFunctionName,
      {
        operation: "GET_EMPLOYEE_BY_PRINCIPAL",
        payload: { tenantId, principalId },
      },
    );
  }

  getAcademicYear(tenantId: string, academicYearId: string) {
    return this.invoker.invoke<{ tenantId: string; academicYearId: string }, PlanningDocument>(
      this.settingsFunctionName,
      {
        operation: "GET_ACADEMIC_YEAR",
        payload: { tenantId, academicYearId },
      },
    );
  }

  getProgramUnit(tenantId: string, academicUnitId: string) {
    return this.invoker.invoke<
      { tenantId: string; academicUnitId: string },
      { type: string; status: string; campusId: string }
    >(this.settingsFunctionName, {
      operation: "GET_PROGRAM_UNIT",
      payload: { tenantId, academicUnitId },
    });
  }
  listAcademicYears(tenantId: string) {
    return this.invoker.invoke<{ tenantId: string }, PlanningDocument[]>(
      this.settingsFunctionName,
      { operation: "LIST_ACADEMIC_YEARS", payload: { tenantId } },
    );
  }

  listCampuses(tenantId: string) {
    return this.invoker.invoke<{ tenantId: string }, PlanningDocument[]>(
      this.settingsFunctionName,
      { operation: "LIST_CAMPUSES", payload: { tenantId } },
    );
  }
}

function runtimeEnv() {
  return (
    (
      globalThis as unknown as {
        process?: { env?: Record<string, string | undefined> };
      }
    ).process?.env ?? {}
  );
}

let singleton: PlanningReferenceReader | undefined;

export function planningReferenceReader() {
  if (singleton) return singleton;
  const env = runtimeEnv();
  const identityFunction = env.IDENTITY_FUNCTION_NAME?.trim();
  const settingsFunction = env.SETTINGS_FUNCTION_NAME?.trim();
  if (!identityFunction || !settingsFunction) {
    throw new Error("IDENTITY_FUNCTION_NAME and SETTINGS_FUNCTION_NAME are required");
  }
  return (singleton = new InternalPlanningReferenceReader(identityFunction, settingsFunction));
}
