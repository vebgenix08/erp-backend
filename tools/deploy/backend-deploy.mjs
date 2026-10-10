import { spawnSync } from "node:child_process";
import path from "node:path";

const environment = (process.argv[2] || "dev").trim();
if (environment !== "dev" && environment !== "prod") {
  console.error(`Invalid environment: ${environment}`);
  process.exit(1);
}

const root = process.cwd();
const changed = (process.env.CHANGED_FILES || "")
  .split(/\r?\n/)
  .map((item) => item.trim())
  .filter(Boolean)
  .map((item) => item.replaceAll("\\", "/"));

const stacks = new Set();
const stack = (name) => `${name}-${environment}`;

const pushAllInfraStacks = () => {
  stacks.add(stack("cognito"));
  stacks.add(stack("storage"));
  stacks.add(stack("events"));
  stacks.add(stack("secrets"));
  stacks.add(stack("lambda-services"));
  stacks.add(stack("appsync"));
  stacks.add(stack("http-api"));
  stacks.add(stack("rest-api"));
  stacks.add(stack("email-events"));
  stacks.add(stack("frontend-hosting"));
};

if (process.env.FORCE_DEPLOY_ALL === "true") {
  pushAllInfraStacks();
}

if (
  changed.some((file) =>
    [
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "turbo.json",
      "tsconfig.base.json",
    ].includes(file),
  )
) {
  pushAllInfraStacks();
}

const infrastructureStackByPath = new Map([
  ["cognito-stack.ts", "cognito"],
  ["storage-stack.ts", "storage"],
  ["eventbridge-stack.ts", "events"],
  ["secrets-stack.ts", "secrets"],
  ["lambda-services-stack.ts", "lambda-services"],
  ["appsync-stack.ts", "appsync"],
  ["api-gateway-http-stack.ts", "http-api"],
  ["api-gateway-rest-stack.ts", "rest-api"],
  ["email-events-stack.ts", "email-events"],
  ["frontend-hosting-stack.ts", "frontend-hosting"],
]);

for (const file of changed.filter((value) => value.startsWith("aws-infrastructure/"))) {
  if (
    file.endsWith("/lib/constructs/github-oidc-role.ts") ||
    file.endsWith("/lib/stacks/github-oidc-role-stack.ts")
  ) {
    stacks.add(stack("github-oidc-role"));
    continue;
  }
  if (file.endsWith("/lib/stacks/github-oidc-provider-stack.ts")) {
    stacks.add("github-oidc-provider");
    continue;
  }

  const fileName = file.split("/").at(-1);
  const stackName = fileName ? infrastructureStackByPath.get(fileName) : undefined;
  if (stackName) {
    stacks.add(stackName === "github-oidc-provider" ? stackName : stack(stackName));
  } else if (
    file.includes("/lib/config/") ||
    file.includes("/lib/constructs/") ||
    file.endsWith("/bin/app.ts") ||
    file.endsWith("/cdk.json") ||
    file.endsWith("/package.json")
  ) {
    pushAllInfraStacks();
  }
}

if (
  changed.some(
    (file) =>
      file.startsWith("packages/") || file.startsWith("apps/") || file.startsWith("workers/"),
  )
) {
  stacks.add(stack("lambda-services"));
}

if (changed.some((file) => file.startsWith("graphql-api/"))) {
  stacks.add(stack("appsync"));
}

if (
  changed.some(
    (file) =>
      file.startsWith("apps/storage-service/") ||
      file.includes("receipt-pdf") ||
      file.includes("student-document-pdf"),
  )
) {
  stacks.add(stack("http-api"));
}

if (stacks.size === 0) {
  console.log("No backend/AWS deployment required for the provided changes.");
  process.exit(0);
}

const stackList = Array.from(stacks);
const cdkDir = path.join(root, "aws-infrastructure");
const buildWorkspaceDependencies = spawnSync(
  "pnpm",
  ["--filter", "@school-erp/service-client...", "build"],
  {
    stdio: "inherit",
    env: process.env,
    shell: process.platform === "win32",
  },
);

if ((buildWorkspaceDependencies.status ?? 1) !== 0) {
  process.exit(buildWorkspaceDependencies.status ?? 1);
}

const result = spawnSync(
  "pnpm",
  [
    "--dir",
    cdkDir,
    "cdk",
    "deploy",
    "--require-approval",
    "never",
    "--concurrency",
    "1",
    "--context",
    `environment=${environment}`,
    ...stackList,
  ],
  {
    stdio: "inherit",
    env: process.env,
    shell: process.platform === "win32",
  },
);

process.exit(result.status ?? 1);
