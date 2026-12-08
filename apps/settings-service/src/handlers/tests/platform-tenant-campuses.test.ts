import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryCampusRepository } from "../../modules/campuses/campuses.repository";
import { handleSettingsGraphql, type SettingsGraphqlEvent } from "../graphql";

function event(
  fieldName: string,
  args: Record<string, unknown>,
  groups: string[] = ["SUPER_ADMIN"],
): SettingsGraphqlEvent {
  return {
    info: { fieldName },
    arguments: args,
    identity: { sub: "platform-admin-1", claims: { "cognito:groups": groups } },
    request: { headers: {} },
  };
}

test("platform tenant campus operations require the verified super-admin group", async () => {
  const repository = new InMemoryCampusRepository();
  let error: unknown;
  try {
    await handleSettingsGraphql(
      event("platformTenantCampuses", { tenantId: "tenant-one" }, ["TENANT_ADMIN"]),
      { campusRepository: repository },
    );
  } catch (value) {
    error = value;
  }
  assert.equal((error as Error | undefined)?.name, "ForbiddenError");
  assert.equal((await repository.list("tenant-one")).length, 0);
});

test("super-admin can create, list, view through the list, update, deactivate, and restore campuses", async () => {
  const repository = new InMemoryCampusRepository();
  const dependencies = { campusRepository: repository };
  const first = await handleSettingsGraphql(
    event("platformCreateTenantCampus", {
      tenantId: "tenant-one",
      input: { name: "Main Campus", address: "Bengaluru" },
    }),
    dependencies,
  );
  assert.equal((first as { code: string }).code, "CAMP-001");

  const second = (await handleSettingsGraphql(
    event("platformCreateTenantCampus", {
      tenantId: "tenant-one",
      input: { name: "North Campus", contactEmail: "north@example.edu" },
    }),
    dependencies,
  )) as { id: string; code: string; name: string; status: string };
  assert.equal(second.code, "CAMP-002");

  const list = (await handleSettingsGraphql(
    event("platformTenantCampuses", { tenantId: "tenant-one" }),
    dependencies,
  )) as Array<{ id: string; name: string }>;
  assert.equal(list.length, 2);
  assert.equal(list.find((campus) => campus.id === second.id)?.name, "North Campus");

  const updated = (await handleSettingsGraphql(
    event("platformUpdateTenantCampus", {
      tenantId: "tenant-one",
      id: second.id,
      input: { name: "North Learning Campus", address: "Mysuru" },
    }),
    dependencies,
  )) as { name: string; address: string };
  assert.equal(updated.name, "North Learning Campus");
  assert.equal(updated.address, "Mysuru");

  const inactive = (await handleSettingsGraphql(
    event("platformDeactivateTenantCampus", { tenantId: "tenant-one", id: second.id }),
    dependencies,
  )) as { status: string };
  assert.equal(inactive.status, "INACTIVE");

  const active = (await handleSettingsGraphql(
    event("platformReactivateTenantCampus", { tenantId: "tenant-one", id: second.id }),
    dependencies,
  )) as { status: string };
  assert.equal(active.status, "ACTIVE");
  assert.equal((await repository.list("tenant-two")).length, 0);
});
