#!/usr/bin/env node
// Entry point for the `omnisynth` bin. The CLI is TypeScript (cli/main.ts):
// Bun and Node >= 22.18 run it directly (type stripping); older Node 22 is
// re-executed with --experimental-strip-types.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const isBun = typeof globalThis.Bun !== "undefined";
if (isBun || process.features?.typescript) {
  const { runAndExit } = await import("./main.ts");
  await runAndExit();
} else {
  const entry = fileURLToPath(new URL("./main-entry.ts", import.meta.url));
  const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", entry, ...process.argv.slice(2)], { stdio: "inherit", env: process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: "1" } : process.env });
  if (r.error) process.stderr.write(`omnisynth: could not start ${process.execPath}: ${r.error.message}\n`);
  process.exitCode = r.status ?? 1;
}
