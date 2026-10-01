const environment = (process.argv[2] || "dev").trim();
if (!["dev", "prod"].includes(environment)) throw new Error("Invalid environment");
const baseUrl = (
  environment === "prod" ? process.env.PROD_API_BASE_URL : process.env.DEV_API_BASE_URL
)?.trim();
if (!baseUrl) {
  console.error(`${environment === "prod" ? "PROD" : "DEV"}_API_BASE_URL is required.`);
  process.exit(1);
}

const services = [
  "platform-service",
  "identity-service",
  "settings-service",
  "admissions-service",
  "academics-service",
  "finance-service",
  "comms-service",
  "results-service",
  "storage-service",
];
const root = baseUrl.replace(/\/+$/, "");
const results = await Promise.all(
  services.map(async (service) => {
    const url = `${root}/health/${service}`;
    const response = await fetch(url, { method: "GET" });
    const body = await response.json().catch(() => null);
    return {
      url,
      status: response.status,
      ok:
        response.ok &&
        Boolean(body && typeof body === "object" && body.ok === true && body.service === service),
    };
  }),
);
const failures = results.filter((result) => !result.ok);
if (failures.length) {
  for (const failure of failures) {
    console.error(`Production backend smoke test failed: ${failure.url} -> ${failure.status}`);
  }
  process.exit(1);
}
console.log(`${environment} backend smoke tests passed: ${results.length} health endpoints`);
