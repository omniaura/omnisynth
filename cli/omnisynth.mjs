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
    const [major, minor] = process.versions.node.split(".").map(Number);
    const supportsStripTypesFlag = major >= 24 || (major === 23 && minor >= 6) || (major === 22 && minor >= 6);
    if (!supportsStripTypesFlag) {
      console.error("omnisynth requires Node.js >=22.6.0 (or >=23.6.0); use a supported Node.js version.");
      process.exitCode = 1;
    } else {
      const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", entry, ...process.argv.slice(2)], { stdio: "inherit" });
      process.exitCode = r.status ?? 1;
    }
}
