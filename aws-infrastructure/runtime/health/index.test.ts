import assert from "node:assert/strict";
import { test } from "node:test";
import { handler } from "./index";

test("health handler accepts configured services and rejects unknown services", async () => {
  const previousEnvironment = {
    HEALTH_SERVICE_NAMES: process.env.HEALTH_SERVICE_NAMES,
    SERVICE_NAME: process.env.SERVICE_NAME,
    STAGE: process.env.STAGE,
    DEPLOY_REGION: process.env.DEPLOY_REGION,
  };

  process.env.HEALTH_SERVICE_NAMES = "academics-service,finance-service";
  process.env.STAGE = "dev";
  process.env.DEPLOY_REGION = "ap-south-1";

  try {
    const healthy = await handler({
      pathParameters: { service: "finance-service" },
      requestContext: { requestId: "request-123" },
    });
    assert.equal(healthy.statusCode, 200);
    assert.deepEqual(JSON.parse(healthy.body), {
      ok: true,
      service: "finance-service",
      environment: "dev",
      region: "ap-south-1",
      requestId: "request-123",
    });

    const unknown = await handler({ pathParameters: { service: "results-service" } });
    assert.equal(unknown.statusCode, 404);
    assert.deepEqual(JSON.parse(unknown.body), {
      ok: false,
      message: "unknown service",
    });

    delete process.env.HEALTH_SERVICE_NAMES;
    process.env.SERVICE_NAME = "platform-service";
    const legacy = await handler();
    assert.equal(legacy.statusCode, 200);
    assert.equal(JSON.parse(legacy.body).service, "platform-service");
  } finally {
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
