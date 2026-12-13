import { internalServiceInvoker, type InternalServiceInvoker } from "@school-erp/service-client";
import type { MongoEnvLike } from "@school-erp/mongodb";
import type { TenantCapabilityCode } from "@school-erp/types";

export const TENANT_CAPABILITY_CODES: readonly TenantCapabilityCode[] = [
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
];

export interface TenantCapabilityAccessRepository {
  listDisabled(tenantId: string): Promise<TenantCapabilityCode[]>;
}

export class InMemoryTenantCapabilityAccessRepository implements TenantCapabilityAccessRepository {
  constructor(
    private readonly disabledByTenant: ReadonlyMap<
      string,
      readonly TenantCapabilityCode[]
    > = new Map(),
  ) {}

  async listDisabled(tenantId: string) {
    return [...(this.disabledByTenant.get(tenantId) ?? [])];
  }
}

export class PlatformServiceTenantCapabilityAccessRepository
  implements TenantCapabilityAccessRepository
{
  private readonly validCodes = new Set<string>(TENANT_CAPABILITY_CODES);

  constructor(
    private readonly platformFunctionName: string,
    private readonly invoker: InternalServiceInvoker = internalServiceInvoker(),
  ) {
    if (!platformFunctionName.trim()) throw new Error("PLATFORM_FUNCTION_NAME is required");
  }

  async listDisabled(tenantId: string) {
    if (!tenantId.trim()) throw new Error("tenantId is required for entitlement lookup");
    const codes = await this.invoker.invoke<{ tenantId: string }, unknown>(
      this.platformFunctionName,
      {
        operation: "LIST_DISABLED_TENANT_CAPABILITIES",
        payload: { tenantId: tenantId.trim() },
      },
    );
    if (!Array.isArray(codes) || codes.some((code) => typeof code !== "string")) {
      throw new Error("platform service returned an invalid tenant capability response");
    }
    return [
      ...new Set(codes.filter((code): code is TenantCapabilityCode => this.validCodes.has(code))),
    ];
  }
}

function runtimeEnv(): MongoEnvLike {
  return (globalThis as unknown as { process?: { env?: MongoEnvLike } }).process?.env ?? {};
}

async function createRepository(
  env: MongoEnvLike = runtimeEnv(),
): Promise<TenantCapabilityAccessRepository> {
  if (!env.MONGODB_URI && !env.MONGODB_URI_DEV && !env.MONGODB_URI_PROD) {
    return new InMemoryTenantCapabilityAccessRepository();
  }
  const platformFunctionName = env.PLATFORM_FUNCTION_NAME?.trim();
  if (!platformFunctionName) {
    throw new Error("PLATFORM_FUNCTION_NAME is required to resolve tenant capabilities");
  }
  return new PlatformServiceTenantCapabilityAccessRepository(platformFunctionName);
}

let singleton: Promise<TenantCapabilityAccessRepository> | undefined;
export const tenantCapabilityAccessRepository: TenantCapabilityAccessRepository = {
  listDisabled: async (tenantId) =>
    (await (singleton ??= createRepository())).listDisabled(tenantId),
};
