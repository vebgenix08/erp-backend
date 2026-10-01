import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const sourceRoots = [
  fileURLToPath(new URL("../../apps/", import.meta.url)),
  fileURLToPath(new URL("../../packages/numbering/src/", import.meta.url)),
];
const violations = [];
const ignoredDirectories = new Set([
  "build",
  "coverage",
  "dist",
  "dist-tests",
  ".dist-tests",
  "node_modules",
]);

const rules = [
  {
    name: "service-specific MongoDB environment variables",
    pattern: /\b[A-Z][A-Z_]+_MONGODB_DB_NAME\b/g,
  },
  {
    name: "cross-service database name",
    pattern:
      /\b(?:platform|identity|settings|admissions|academics|finance|comms|results|storage)-service_(?:dev|prod|test)\b/g,
  },
];

async function sourceFiles(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  const files = [];
  for (const entry of entries) {
    if (entry.isDirectory() && (entry.name.startsWith(".") || ignoredDirectories.has(entry.name))) {
      continue;
    }
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await sourceFiles(path)));
    else if ([".ts", ".tsx", ".mjs"].includes(extname(entry.name))) files.push(path);
  }
  return files;
}

for (const sourceRoot of sourceRoots) {
  for (const file of await sourceFiles(sourceRoot)) {
    const content = await readFile(file, "utf8");
    for (const rule of rules) {
      for (const match of content.matchAll(rule.pattern)) {
        violations.push(`${relative(root, file)}: ${rule.name}: ${match[0]}`);
      }
    }
    if (file.includes(`${join("packages", "numbering", "src")}`)) {
      if (/mongodb|@school-erp\/mongodb|getCollection|getDb\(/i.test(content)) {
        violations.push(`${relative(root, file)}: numbering contract must not access MongoDB`);
      }
    }
    if (
      file.includes(`${join("apps", "identity-service", "src")}`) &&
      content.includes("comms_email_delivery_events")
    ) {
      violations.push(
        `${relative(root, file)}: identity-service must not read Comms-owned delivery events`,
      );
    }
  }
}

if (violations.length) {
  console.error(
    "Service boundary violations:\n" + violations.map((item) => `- ${item}`).join("\n"),
  );
  process.exitCode = 1;
} else {
  console.log("Service boundary checks passed.");
}
