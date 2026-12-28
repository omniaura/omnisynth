// Build the Windows installer (NSIS, x64) in release/. Run `bun run build` first.
//   --dir      only the unpacked app in release/win-unpacked
//   --release  turn on update checks (CI releases only)
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { windowsConfig } from "./release-config.mjs";
import { stageSnapshot } from "./stage-snapshot.mjs";
import { withCleanup } from "./with-cleanup.mjs";

const { values } = parseArgs({ options: { dir: { type: "boolean" }, release: { type: "boolean" } } });
const config = windowsConfig();
process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
mkdirSync(".tmp", { recursive: true });
const snapshot = mkdtempSync(resolve(".tmp/omnisynth-package-"));
await withCleanup(async () => {
  await stageSnapshot(snapshot, { updatesEnabled: Boolean(values.release) });
  config.directories = { app: snapshot, output: resolve("release"), buildResources: resolve("build") };
  config.extraResources = [
    { from: join(snapshot, "license-resources"), to: "licensing" },
    { from: resolve("build/win/omnisynth"), to: "bin/omnisynth" },
    { from: resolve("build/win/omnisynth.cmd"), to: "bin/omnisynth.cmd" },
    { from: resolve("build/win/cli-path.ps1"), to: "cli-path.ps1" },
  ];
  const { build, Platform, Arch } = await import("electron-builder");
  await build({ config, targets: Platform.WINDOWS.createTarget([values.dir ? "dir" : "nsis"], Arch.x64), publish: "never" });
}, [() => rmSync(snapshot, { recursive: true, force: true })]);
