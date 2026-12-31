// Install the built Windows installer on this machine, exercise it, uninstall it,
// then write release/SHA256SUMS-windows.txt, provenance-windows.json and
// windows-x64.json. Meant for a disposable CI runner.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import { WINDOWS_INSTALLER } from "../electron/updates.ts";
import { readAsarArchive } from "./asar.mjs";
import { withCleanup } from "./with-cleanup.mjs";

if (process.platform !== "win32") throw new Error("Windows artifact verification requires Windows.");
const digest = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const sourceSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const installer = resolve(`release/OmniSynth-${pkg.version}-windows-x64.exe`);
const home = join(process.env.LOCALAPPDATA, "Programs", "omnisynth");
const app = join(home, "OmniSynth.exe");
const resources = join(home, "resources");
const cmdLauncher = join(resources, "bin", "omnisynth.cmd");
const uninstaller = join(home, "Uninstall OmniSynth.exe");
const profile = join(process.env.APPDATA, "OmniSynth");
if (existsSync(home) || existsSync(profile)) throw new Error("OmniSynth is already on this computer. Run this check on a clean machine.");

const powershell = (command, env = {}) => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8", env: { ...process.env, ...env } }).trim();
/** Run a command line exactly as a person types it in cmd. */
const cmd = (line, env = {}) => spawnSync("cmd.exe", ["/d", "/s", "/c", `"${line}"`], { encoding: "utf8", windowsVerbatimArguments: true, env: { ...process.env, PATH: `${process.env.SystemRoot}\\System32`, ...env }, timeout: 180_000 });
const ok = (result, label) => { assert.equal(result.status, 0, `${label} exited ${result.status}\n${result.stdout}\n${result.stderr}`); return result.stdout.trim(); };
const userPath = () => powershell("[string](Get-Item HKCU:\\Environment).GetValue('Path', '', 'DoNotExpandEnvironmentNames')");
const step = (label) => console.log(`- ${label}`);
async function until(check, what, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) if (check()) return;
  throw new Error(`Timed out: ${what}`);
}

mkdirSync(".tmp", { recursive: true });
const root = mkdtempSync(resolve(".tmp/windows qa & co-"));
const pathBefore = userPath();
await withCleanup(async () => {
  step("silent per-user install");
  assert.equal(spawnSync(installer, ["/S"], { timeout: 300_000 }).status, 0, "Installer failed");
  await until(() => existsSync(app) && existsSync(uninstaller), "installed files");

  step("payload, licensing and sealed CLI");
  const licensing = join(resources, "licensing");
  assert.equal(readFileSync(join(licensing, "BUILD_SHA"), "utf8").trim(), sourceSha, "Installed build does not match this checkout");
  assert.equal(digest(join(licensing, "LICENSE")), digest("LICENSE"));
  for (const file of ["electron/bridge.ts", "cli/main.ts", "bun.lock"]) assert.equal(digest(join(licensing, "source", file)), digest(file), `${file} source mismatch`);
  const inventory = JSON.parse(readFileSync(join(licensing, "source/dependency-inventory.json"), "utf8"));
  for (const name of ["hydra-synth", "tone", "@strudel/web"]) assert.ok(inventory.some((p) => p.name === name), `${name} source missing`);
  assert.equal(digest(join(licensing, "upstream/strudel-source.tar.gz")), JSON.parse(readFileSync("third-party/strudel-source.json", "utf8")).sha256);
  const asar = readAsarArchive(join(resources, "app.asar"));
  for (const path of ["omnisynth-cli/cli/omnisynth.mjs", "omnisynth-cli/dist-cli/render-page/index.html"]) assert.ok(asar.lookup(path), `${path} is not sealed in app.asar`);
  const info = JSON.parse(powershell("(Get-Item -LiteralPath $env:QA_FILE).VersionInfo | Select-Object ProductName, ProductVersion | ConvertTo-Json", { QA_FILE: app }));
  assert.equal(info.ProductName, "OmniSynth");
  assert.ok(info.ProductVersion.startsWith(pkg.version), info.ProductVersion);

  step("omnisynth in cmd, PowerShell, Git Bash and a real console");
  assert.equal(ok(cmd(`"${cmdLauncher}" --version`), "cmd"), pkg.version);
  assert.match(ok(cmd(`"${cmdLauncher}" doctor`), "doctor"), /status:\s+ready/);
  assert.equal(cmd(`"${cmdLauncher}" no-such-command`).status !== 0, true, "Failures must reach the shell");
  assert.equal(powershell("& $env:QA_FILE --version", { QA_FILE: cmdLauncher }), pkg.version);
  const bash = join(process.env.ProgramFiles, "Git", "bin", "bash.exe");
  assert.equal(ok(spawnSync(bash, ["-c", '"$(cygpath "$QA_FILE")" --version'], { encoding: "utf8", env: { ...process.env, QA_FILE: join(resources, "bin", "omnisynth") }, timeout: 60_000 }), "Git Bash"), pkg.version);
  // Pipes hide console problems, so read what a new console window really shows.
  const screen = join(root, "screen.txt"), probe = join(root, "console.ps1");
  writeFileSync(probe, `& $env:QA_FILE --version
$raw = $Host.UI.RawUI
$area = New-Object System.Management.Automation.Host.Rectangle 0, 0, ($raw.BufferSize.Width - 1), 20
$cells = $raw.GetBufferContents($area)
$text = for ($y = 0; $y -le 20; $y++) { -join (0..($raw.BufferSize.Width - 1) | ForEach-Object { $cells[$y, $_].Character }) }
$text | Set-Content -LiteralPath $env:QA_SCREEN -Encoding UTF8
`);
  powershell("Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\conhost.exe') -ArgumentList ('powershell.exe -NoProfile -ExecutionPolicy Bypass -File \"' + $env:QA_PROBE + '\"') -Wait", { QA_FILE: cmdLauncher, QA_PROBE: probe, QA_SCREEN: screen });
  await until(() => existsSync(screen), "console output", 30_000);
  assert.ok(readFileSync(screen, "utf8").includes(pkg.version), `The console showed no version:\n${readFileSync(screen, "utf8").trim()}`);

  step("render and analyze with awkward file names");
  const wav = join(root, "100% beat & bass.wav");
  ok(cmd(`"${cmdLauncher}" render "${resolve("cli/examples/dusty-86.strudel")}" --seconds 4 --out "${wav}"`), "render");
  const analysis = JSON.parse(ok(cmd(`"${cmdLauncher}" analyze "${wav}" --json`), "analyze"));
  assert.equal(analysis.silent, false, "Rendered audio is silent");

  step("inherited settings and browser switches cannot weaken the app");
  const direct = (args, env = {}) => spawnSync(app, args, { encoding: "utf8", env: { ...process.env, ...env }, timeout: 60_000 });
  assert.equal(ok(direct(["--omnisynth-cli", "--", "--version"], { ELECTRON_RUN_AS_NODE: "1" }), "runAsNode fuse"), pkg.version);
  const payload = join(root, "probe.cjs");
  writeFileSync(payload, 'process.stderr.write("NODE_OPTIONS_BYPASS\\n");\n');
  assert.equal(direct(["--omnisynth-cli", "--", "--version"], { NODE_OPTIONS: `--require=${payload.replaceAll("\\", "/")}` }).stderr.includes("NODE_OPTIONS_BYPASS"), false);
  for (const bad of ["--no-sandbox", "--disable-web-security", "--single-process"]) {
    const result = direct([bad, "--omnisynth-cli", "--", "--version"]);
    assert.notEqual(result.status, 0, bad);
    assert.match(result.stderr, /refusing disallowed Chromium switch/, bad);
  }
  for (const [name, value] of [["NODE_TLS_REJECT_UNAUTHORIZED", "0"], ["SSLKEYLOGFILE", join(root, "keys.log")], ["ELECTRON_ENABLE_LOGGING", "0"]]) {
    assert.match(direct(["--omnisynth-cli", "--", "--version"], { [name]: value }).stderr, /refusing disallowed TLS\/proxy environment variable/, name);
    assert.equal(ok(cmd(`"${cmdLauncher}" --version`, { [name]: value }), name), pkg.version, `The launcher must clear ${name}`);
  }
  assert.equal(
    ok(
      spawnSync(
        bash,
        ["-c", 'omnisynth_cli_argc=1 omnisynth_cli_arg_0=no-such-command sslkeylogfile="$QA_KEYLOG" node_tls_reject_unauthorized=0 "$(cygpath "$QA_FILE")" --version'],
        { encoding: "utf8", env: { ...process.env, QA_FILE: join(resources, "bin", "omnisynth"), QA_KEYLOG: join(root, "keys.log") }, timeout: 60_000 },
      ),
      "Git Bash case-insensitive env scrub",
    ),
    pkg.version,
  );
  assert.equal(existsSync(join(root, "keys.log")), false);

  step("a modified app.asar does not start");
  const copy = join(root, "tampered");
  cpSync(home, copy, { recursive: true, filter: (path) => !path.includes(join("resources", "licensing")) });
  const archive = join(copy, "resources", "app.asar"), bytes = readFileSync(archive);
  // Same length, still valid JSON: only the integrity check can notice.
  const at = bytes.indexOf('"dist-electron"');
  assert.ok(at > 0 && at < 8 + bytes.readUInt32LE(4));
  const fd = openSync(archive, "r+");
  try { writeSync(fd, Buffer.from('"dist-electroX"'), 0, 15, at); } finally { closeSync(fd); }
  const tampered = spawnSync(join(copy, "OmniSynth.exe"), ["--omnisynth-cli", "--", "--version"], { encoding: "utf8", timeout: 60_000 });
  assert.notEqual(tampered.status, 0, "Tampered app started");
  assert.match(tampered.stderr, /integrity/i, tampered.stderr);

  step("studio window, editing, playback and saved profile");
  execFileSync(process.execPath, ["scripts/package-smoke.mjs", app], { stdio: "inherit" });

  step("PATH entry is added once and keeps other entries");
  const pathScript = (action) => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(resources, "cli-path.ps1"), action, join(resources, "bin")], { encoding: "utf8" }).trim();
  assert.equal(pathScript("add"), "done");
  assert.equal(pathScript("add"), "present");
  const added = userPath().split(";");
  assert.equal(added.filter((entry) => entry === join(resources, "bin")).length, 1);
  for (const entry of pathBefore.split(";").filter(Boolean)) assert.ok(added.includes(entry), `PATH lost ${entry}`);

  step("reinstall over the top keeps PATH; uninstall removes it and keeps songs");
  mkdirSync(profile, { recursive: true });
  const song = join(profile, "qa-keep.txt");
  writeFileSync(song, "keep");
  assert.equal(spawnSync(installer, ["/S"], { timeout: 300_000 }).status, 0, "Reinstall failed");
  assert.equal(ok(cmd(`"${cmdLauncher}" --version`), "after reinstall"), pkg.version);
  assert.ok(userPath().split(";").includes(join(resources, "bin")), "An update must keep the PATH entry");
  spawnSync(uninstaller, ["/S"], { timeout: 300_000 });
  await until(() => !existsSync(app), "uninstall");
  await until(() => !userPath().split(";").includes(join(resources, "bin")), "PATH cleanup", 15_000);
  assert.equal(readFileSync(song, "utf8"), "keep");
}, [
  () => { if (existsSync(uninstaller)) spawnSync(uninstaller, ["/S"], { timeout: 300_000 }); },
  () => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
]);

// The website and the app's update notice use the name without a version.
const latest = resolve("release", WINDOWS_INSTALLER);
rmSync(latest, { force: true });
linkSync(installer, latest);
const sha256 = digest(installer);
writeFileSync("release/windows-x64.json", JSON.stringify({ version: pkg.version, url: `https://github.com/omniaura/omnisynth/releases/download/v${pkg.version}/OmniSynth-${pkg.version}-windows-x64.exe`, sha256, size: statSync(installer).size }));
writeFileSync("release/provenance-windows.json", JSON.stringify({ repository: "omniaura/omnisynth", sourceSha, workflowSha: process.env.GITHUB_SHA || null, runId: process.env.GITHUB_RUN_ID || null, version: pkg.version, architecture: "x64", signed: false }, null, 2));
writeFileSync("release/SHA256SUMS-windows.txt", [installer, latest, resolve("release/windows-x64.json"), resolve("release/provenance-windows.json")].map((path) => `${digest(path)}  ${path.slice(path.lastIndexOf("\\") + 1)}\n`).join(""));
console.log("Verified the Windows installer (unsigned). Publication is a separate step.");
