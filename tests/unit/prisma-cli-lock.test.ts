import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));

// The Docker image migrates with its own Prisma CLI, pinned in docker/prisma-cli.
// To update: set both versions there, then `npm install --package-lock-only` in that directory.
it.each(["prisma", "dotenv"])("the Docker image uses the installed %s version", (name) => {
  const installed = read(`node_modules/${name}/package.json`).version;
  expect(read("docker/prisma-cli/package.json").dependencies[name]).toBe(installed);
  expect(read("docker/prisma-cli/package-lock.json").packages[`node_modules/${name}`].version).toBe(installed);
});
