import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const appsRoot = join(root, "apps");
const catalogPath = join(
  appsRoot,
  "identity-service",
  "src",
  "modules",
  "access",
  "access.model.ts",
);
const tenantDomains = new Set([
  "academics",
  "admissions",
  "comms",
  "finance",
  "identity",
  "results",
  "settings",
  "storage",
]);
const ignoredDirectories = new Set([
  ".dist-tests",
  "build",
  "coverage",
  "dist",
  "dist-tests",
  "node_modules",
  "tests",
]);

async function sourceFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && ignoredDirectories.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await sourceFiles(path)));
    else if (extname(entry.name) === ".ts") files.push(path);
  }
  return files;
}

function permissionStrings(content) {
  return [...content.matchAll(/["'`]([a-z][a-z0-9-]*(?:\.[a-zA-Z0-9-]+){2})["'`]/g)].map(
    (match) => match[1],
  );
}

const catalogContent = await readFile(catalogPath, "utf8");
const catalog = new Map(
  permissionStrings(catalogContent)
    .filter((permission) => tenantDomains.has(permission.split(".")[0]))
    .map((permission) => [permission.toLowerCase(), permission]),
);
const used = new Map();

for (const file of await sourceFiles(appsRoot)) {
  const content = await readFile(file, "utf8");
  for (const permission of permissionStrings(content)) {
    if (!tenantDomains.has(permission.split(".")[0])) continue;
    const normalized = permission.toLowerCase();
    const entry = used.get(normalized) ?? { code: permission, locations: [] };
    entry.locations.push(relative(root, file));
    used.set(normalized, entry);
  }
}

const missing = [...used.entries()].filter(([permission]) => !catalog.has(permission));
if (missing.length) {
  console.error(
    `Tenant permission catalog is missing ${missing.length} permission(s):\n` +
      missing.map(([, entry]) => `- ${entry.code} (${entry.locations[0]})`).join("\n"),
  );
  process.exitCode = 1;
} else {
  console.log(`Tenant permission catalog covers all ${used.size} referenced permissions.`);
}
