type HealthEvent = {
  pathParameters?: {
    service?: string;
  };
  requestContext?: {
    requestId?: string;
  };
};

export async function handler(event: HealthEvent = {}) {
  const service = event.pathParameters?.service?.trim() ?? "";
  const supportedServices = new Set(
    (process.env.HEALTH_SERVICE_NAMES ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
  if (!supportedServices.has(service)) {
    return {
      statusCode: 404,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: false, message: "unknown service" }),
    };
  }
  return {
    statusCode: 200,
    headers: {
      "content-type": "application/json",
    },
    body: JSON.stringify({
      ok: true,
      service,
      environment: process.env.STAGE || "unknown",
      region: process.env.DEPLOY_REGION || "unknown",
      requestId: event.requestContext?.requestId || null,
    }),
  };
}
