import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { prepareSource } from "./prepare-source.mjs";
import { buildCli } from "./build-cli.mjs";

/** Collect the compiled app, bundled CLI and licensing into a folder with no workspace files or credentials. */
export async function stageSnapshot(snapshot, { updatesEnabled }) {
  const sourceSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" });
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  mkdirSync(snapshot, { recursive: true });
  const resources = join(snapshot, "license-resources");
  prepareSource(resources);
  writeFileSync(join(resources, "BUILD_SHA"), sourceSha);
  // The `omnisynth` CLI ships inside app.asar (covered by ElectronAsarIntegrity):
  // precompiled JS plus the render page, run by the app's own Electron through
  // the launcher in Resources/bin (macOS) or resources\\bin (Windows).
  const cli = join(snapshot, "omnisynth-cli");
  await buildCli({ out: cli });
  for (const dir of ["dist", "dist-electron"]) cpSync(dir, join(snapshot, dir), { recursive: true });
  const metadata = Object.fromEntries(["name", "productName", "version", "description", "type", "main", "license"].map((key) => [key, pkg[key]]));
  writeFileSync(join(snapshot, "package.json"), JSON.stringify({ ...metadata, updatesEnabled, private: true, dependencies: {} }, null, 2));
}
