import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const workspaceParentRoots = ["apps", "packages", "workers"];

async function removeBuildOutputs(workspaceRoot) {
  const absoluteWorkspaceRoot = path.join(repositoryRoot, workspaceRoot);
  const entries = await readdir(absoluteWorkspaceRoot, { withFileTypes: true });

  await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const packageRoot = path.resolve(absoluteWorkspaceRoot, entry.name);
        const outputPath = path.resolve(packageRoot, "dist");
        const expectedPrefix = `${packageRoot}${path.sep}`;

        if (path.basename(outputPath) !== "dist" || !outputPath.startsWith(expectedPrefix)) {
          throw new Error(`Refusing to remove unsafe build output path: ${outputPath}`);
        }

        await rm(outputPath, { recursive: true, force: true });
      }),
  );
}

await Promise.all(workspaceParentRoots.map(removeBuildOutputs));

const infrastructureRoot = path.resolve(repositoryRoot, "aws-infrastructure");
const infrastructureOutput = path.resolve(infrastructureRoot, "dist");
if (!infrastructureOutput.startsWith(`${infrastructureRoot}${path.sep}`)) {
  throw new Error(`Refusing to remove unsafe build output path: ${infrastructureOutput}`);
}
await rm(infrastructureOutput, { recursive: true, force: true });
