import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

function collectTestFiles(sourceRoot, compiledRoot) {
  const files = [];
  for (const entry of readdirSync(sourceRoot, { withFileTypes: true })) {
    const sourcePath = join(sourceRoot, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTestFiles(sourcePath, join(compiledRoot, entry.name)));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".test.ts")) {
      const compiledPath = join(compiledRoot, entry.name.replace(/\.ts$/, ".js"));
      if (statSync(compiledPath, { throwIfNoEntry: false })?.isFile()) {
        files.push(resolve(compiledPath));
      }
    }
  }
  return files;
}

const testRoot = resolve(".dist-tests");
const sourceRoot = resolve("src");
if (
  !statSync(testRoot, { throwIfNoEntry: false }) ||
  !statSync(sourceRoot, { throwIfNoEntry: false })
) {
  console.error(".dist-tests was not generated.");
  process.exit(1);
}

const files = collectTestFiles(sourceRoot, testRoot);
if (files.length === 0) {
  console.error("No compiled tenant tests were found.");
  process.exit(1);
}

const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
process.exit(result.status ?? 1);
