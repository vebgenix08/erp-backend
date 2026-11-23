import { spawnSync } from "node:child_process";

const base = process.env.CHECK_FORMAT_BASE;
const changed = new Set();

function collectGitFiles(args) {
  const diff = spawnSync("git", args, { encoding: "utf8" });
  if (diff.status !== 0) {
    process.stderr.write(
      diff.stderr || "Unable to determine changed files for formatting check.\n",
    );
    process.exit(diff.status ?? 1);
  }
  for (const file of diff.stdout.split(/\r?\n/).filter(Boolean)) changed.add(file);
}

let files;
if (base && !/^0+$/.test(base)) {
  collectGitFiles(["diff", "--name-only", "--diff-filter=ACMR", `${base}..HEAD`]);
  collectGitFiles(["diff", "--name-only", "--diff-filter=ACMR", "HEAD"]);
  collectGitFiles(["ls-files", "--others", "--exclude-standard"]);
  files = [...changed]
    .filter((file) => file.startsWith("backend/"))
    .map((file) => file.slice("backend/".length));
} else {
  files = ["."];
}

const supported = /\.(?:[cm]?[jt]sx?|json|md|mdx|ya?ml|graphql|html|css|scss)$/i;
const targets = files.filter((file) => file === "." || supported.test(file));
if (targets.length === 0) {
  console.log("No changed Prettier-supported files; formatting check skipped.");
  process.exit(0);
}
const result = spawnSync("pnpm", ["exec", "prettier", "--check", ...targets], {
  stdio: "inherit",
  shell: process.platform === "win32",
});
process.exit(result.status ?? 1);
