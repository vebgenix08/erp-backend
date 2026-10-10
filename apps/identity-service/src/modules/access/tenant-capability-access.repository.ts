import {
  createPlatformMongoCollectionAdapter,
  getCollection,
  type MongoEnvLike,
  type PlatformCollectionAdapter,
} from "@school-erp/mongodb";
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

interface TenantEntitlementDocument {
  _id: string;
  tenantId: string;
  featureCode: TenantCapabilityCode;
  status: "ENABLED" | "DISABLED";
}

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

class MongoTenantCapabilityAccessRepository implements TenantCapabilityAccessRepository {
  constructor(private readonly collection: PlatformCollectionAdapter<TenantEntitlementDocument>) {}

  async listDisabled(tenantId: string) {
    const records = await this.collection.findMany({ tenantId, status: "DISABLED" });
    return records.map((record) => record.featureCode);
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
  const collection = await getCollection<TenantEntitlementDocument>(
    "platform_tenant_entitlements",
    env,
  );
  return new MongoTenantCapabilityAccessRepository(
    createPlatformMongoCollectionAdapter(collection),
  );
}

let singleton: Promise<TenantCapabilityAccessRepository> | undefined;
export const tenantCapabilityAccessRepository: TenantCapabilityAccessRepository = {
  listDisabled: async (tenantId) =>
    (await (singleton ??= createRepository())).listDisabled(tenantId),
};
