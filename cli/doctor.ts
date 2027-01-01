/**
 * `omnisynth doctor`: which runtime runs the CLI, which Chromium renders,
 * and whether everything a render needs is in place. `omnisynth setup`
 * installs the one piece a Node install may lack (Playwright's Chromium).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { PAGE_OUT, ROOT, inElectronMain, playwrightChromium } from "./browser.ts";
import { resolveSafeChromiumPath, resolveTrustedCliBinary } from "./env.ts";
import { cacheDir } from "./samples.ts";

export interface DoctorReport {
  ok: boolean;
  version: string;
  install: string;
  runtime: { name: "electron" | "bun" | "node"; version: string; executable: string; node: string };
  root: string;
  renderPage: { path: string; built: boolean; source: boolean };
  renderer:
    | { kind: "electron"; chromium: string; ready: true }
    | { kind: "playwright"; playwright: string | null; revision: string | null; path: string | null; ready: boolean; hint?: string }
    | { kind: "custom"; path: string; ready: boolean };
  sampleCache: string;
  ffmpeg: string | null;
  problems: string[];
}

function locateFfmpeg(): string | null {
  return resolveTrustedCliBinary("ffmpeg", "OMNISYNTH_FFMPEG", { requireAbsolute: true });
}

export function doctorReport(version: string): DoctorReport {
  const problems: string[] = [];
  const bun = (globalThis as { Bun?: { version: string } }).Bun;
  const electron = inElectronMain();
  const runtime = {
    name: electron ? ("electron" as const) : bun ? ("bun" as const) : ("node" as const),
    version: electron ? process.versions.electron! : bun ? bun.version : process.versions.node,
    executable: process.execPath,
    node: process.versions.node,
  };
  const built = existsSync(join(PAGE_OUT, "index.html"));
  const source = existsSync(join(ROOT, "cli", "render-page"));
  if (!built && !source) problems.push(`render page missing at ${PAGE_OUT}`);
  let renderer: DoctorReport["renderer"];
  const rawCustom = process.env.OMNISYNTH_CHROMIUM;
  const custom = resolveSafeChromiumPath(rawCustom);
  if (rawCustom && !custom) {
    renderer = { kind: "custom", path: rawCustom, ready: false };
    problems.push("OMNISYNTH_CHROMIUM must be an absolute local path without traversal");
  } else if (custom) {
    renderer = { kind: "custom", path: custom, ready: existsSync(custom) };
    if (!renderer.ready) problems.push(`OMNISYNTH_CHROMIUM points at a missing file: ${custom}`);
  } else if (electron) {
    renderer = { kind: "electron", chromium: process.versions.chrome ?? "unknown", ready: true };
  } else {
    const pw = playwrightChromium();
    renderer = { kind: "playwright", playwright: pw.version, revision: pw.revision, path: pw.dir, ready: pw.installed };
    if (!pw.version) problems.push("playwright-core is not installed next to the CLI");
    else if (!pw.installed) renderer.hint = "run `omnisynth setup` (or just render: the first render downloads it)";
  }
  return {
    ok: problems.length === 0,
    version,
    install: process.env.OMNISYNTH_INSTALL || (source ? "source" : "package"),
    runtime,
    root: ROOT,
    renderPage: { path: PAGE_OUT, built, source },
    renderer,
    sampleCache: cacheDir(),
    ffmpeg: locateFfmpeg(),
    problems,
  };
}

export function formatDoctor(r: DoctorReport): string {
  const rd = r.renderer;
  const renderer =
    rd.kind === "electron"
      ? `OmniSynth app's built-in Chromium ${rd.chromium} (hidden window)`
      : rd.kind === "custom"
        ? `OMNISYNTH_CHROMIUM ${rd.path}${rd.ready ? "" : " (missing)"}`
        : `Playwright ${rd.playwright ?? "(missing)"} headless Chromium r${rd.revision ?? "?"}: ${rd.ready ? `installed at ${rd.path}` : `not downloaded yet — ${rd.hint ?? "reinstall omnisynth"}`}`;
  return [
    `omnisynth ${r.version} (${r.install})`,
    `runtime:      ${r.runtime.name} ${r.runtime.version}${r.runtime.name === "node" ? "" : ` (node ${r.runtime.node})`} · ${r.runtime.executable}`,
    `renderer:     ${renderer}`,
    `render page:  ${r.renderPage.built ? "built" : r.renderPage.source ? "builds on first render" : "MISSING"} · ${r.renderPage.path}`,
    `sample cache: ${r.sampleCache}`,
    `ffmpeg:       ${r.ffmpeg ?? `not found (analyze reads WAV only; ${process.platform === "win32" ? "winget install Gyan.FFmpeg" : "brew install ffmpeg"} for other formats)`}`,
    r.problems.length ? `problems:\n${r.problems.map((p) => `  - ${p}`).join("\n")}` : "status:       ready",
  ].join("\n");
}
