import type { TenantRepository } from "../tenants/tenants.repository";
import { createTenantRepository } from "../tenants/tenants.repository";
import type { FeatureFlagRepository } from "../feature-flags/feature-flags.repository";
import { createFeatureFlagRepository } from "../feature-flags/feature-flags.repository";
import type { AuditLogRepository } from "../audit-logs/audit-logs.repository";
import { createAuditLogRepository } from "../audit-logs/audit-logs.repository";
import type { FirstAdminBootstrapRepository } from "../bootstrap/bootstrap.repository";
import { createFirstAdminBootstrapRepository } from "../bootstrap/bootstrap.repository";
import type { PlatformDashboardSummary } from "./dashboard.model";

type RepositoryFactory<T> = () => T | Promise<T>;

export interface DashboardRepositoryDeps {
  tenants?: TenantRepository | Promise<TenantRepository>;
  featureFlags?: FeatureFlagRepository | Promise<FeatureFlagRepository>;
  auditLogs?: AuditLogRepository | Promise<AuditLogRepository>;
  bootstraps?: FirstAdminBootstrapRepository | Promise<FirstAdminBootstrapRepository>;
  createFeatureFlags?: RepositoryFactory<FeatureFlagRepository>;
  createAuditLogs?: RepositoryFactory<AuditLogRepository>;
  createBootstraps?: RepositoryFactory<FirstAdminBootstrapRepository>;
}

export class DashboardRepository {
  constructor(private readonly deps: DashboardRepositoryDeps = {}) {}

  async getSummary(): Promise<PlatformDashboardSummary> {
    const tenants = await (this.deps.tenants ?? createTenantRepository());
    // Resolve Mongo-backed repositories after the Lambda handler hydrates its runtime secret.
    // Module-level repository promises are evaluated during cold start, before hydration.
    const featureFlags = await (this.deps.featureFlags ??
      (this.deps.createFeatureFlags ?? createFeatureFlagRepository)());
    const auditLogs = await (this.deps.auditLogs ??
      (this.deps.createAuditLogs ?? createAuditLogRepository)());
    const bootstraps = await (this.deps.bootstraps ??
      (this.deps.createBootstraps ?? createFirstAdminBootstrapRepository)());
    const tenantRecords = (await tenants.list()).filter((record) => !record.deletedAt);
    const featureFlagRecords = await featureFlags.list();
    const auditLogRecords = await auditLogs.list();
    const bootstrapRecords = await bootstraps.list();
    return {
      tenantCount: tenantRecords.length,
      activeTenantCount: tenantRecords.filter((record) => record.status === "ACTIVE").length,
      suspendedTenantCount: tenantRecords.filter((record) => record.status === "SUSPENDED").length,
      bootstrapCount: bootstrapRecords.length,
      activeFeatureFlagCount: featureFlagRecords.filter((record) => record.isEnabled).length,
      auditLogCount: auditLogRecords.length,
      onboardingTenantCount: tenantRecords.filter((record) => record.status === "ONBOARDING")
        .length,
      deletionPendingTenantCount: tenantRecords.filter(
        (record) => Boolean(record.deletionRequestedAt) && !record.deletedAt,
      ).length,
      failedBootstrapCount: bootstrapRecords.filter((record) => record.status === "FAILED").length,
      pendingBootstrapCount: bootstrapRecords.filter(
        (record) => record.status === "PENDING" || record.status === "INVITED",
      ).length,
    };
  }
}

export const dashboardRepository = new DashboardRepository();
