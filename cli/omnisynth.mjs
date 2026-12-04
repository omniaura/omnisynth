#!/usr/bin/env node
// Entry point for the `omnisynth` bin. The CLI is TypeScript (cli/main.ts):
// Bun and Node >= 22.18 run it directly (type stripping); older Node 22 is
// re-executed with --experimental-strip-types.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const isBun = typeof globalThis.Bun !== "undefined";
if (isBun || process.features?.typescript) {
  const { main } = await import("./main.ts");
  // Exit explicitly: a crashed render page must never leave the process waiting on sockets.
  process.exit(await main(process.argv.slice(2)));
} else {
  const entry = fileURLToPath(new URL("./main-entry.ts", import.meta.url));
  const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", entry, ...process.argv.slice(2)], { stdio: "inherit" });
  process.exitCode = r.status ?? 1;
}
