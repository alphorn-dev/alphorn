// Adds the files worker.mjs and sse-server.mjs need at runtime to .next/standalone, the same way
// `output: "standalone"` does for server.js. Lets the Docker image ship only
// traced node_modules instead of the full production install.
import nft from "next/dist/compiled/@vercel/nft/index.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = process.cwd();
const out = path.join(root, ".next/standalone");

// otel.mjs registers this ESM hook by specifier string, which nft can't follow.
const otelHook = path.relative(
  root,
  fileURLToPath(import.meta.resolve("@opentelemetry/instrumentation/hook.mjs")),
);

// An import Node cannot resolve would only show when the container starts (MODE=worker, MODE=sse).
for (const bundle of ["worker.mjs", "sse-server.mjs", "otel.mjs"]) {
  for (const [, name] of fs.readFileSync(bundle, "utf8").matchAll(/^(?:import|export) (?:[^"\n]* from )?"([^"]+)";$/gm)) {
    const url = import.meta.resolve(name);
    if (url.startsWith("file:") && !fs.existsSync(fileURLToPath(url))) throw new Error(`${bundle} imports ${name}, which Node cannot load`);
  }
}

const { fileList } = await nft.nodeFileTrace(["worker.mjs", "sse-server.mjs", "otel.mjs", otelHook], { base: root });

for (const rel of fileList) {
  const src = path.join(root, rel);
  const dest = path.join(out, rel);
  if (fs.existsSync(dest)) continue;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  // pnpm layout: keep symlinks as symlinks so resolution matches node_modules.
  if (fs.lstatSync(src).isSymbolicLink()) {
    fs.symlinkSync(fs.readlinkSync(src), dest);
  } else {
    fs.copyFileSync(src, dest);
  }
}

console.log(`trace-worker: ${fileList.size} files`);
