import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { directCommand, findExecutableOnPath, resolveTrustedCliBinary } from "../env.ts";
import { findSafeAgentBinary, removeWorkDir, withPrivateTemp } from "../../electron/agent-runner.ts";
import { isSameConsentedAttachmentPath, resolveAllowedBridgeAttachmentPath, validateBridgeAttachmentPathLexical } from "../../electron/ipc-guard.ts";
import type { AgentInstance } from "../../shared/agents.ts";

const windowsOnly = { skip: process.platform !== "win32" };

function folder(t: TestContext): string {
  // Hosted Windows runners set TEMP to a short name (RUNNER~1); compare canonical paths.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "omnisynth-windows-")));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

const NPM_SHIM = (target: string) => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`;

test("npm launchers run their script directly, with arguments no shell can reinterpret", (t) => {
  const dir = folder(t);
  writeFileSync(join(dir, "codex.cmd"), NPM_SHIM("node_modules\\@openai\\codex\\bin\\codex.js"));
  assert.throws(() => directCommand(join(dir, "codex.cmd"), [], ""), /needs Node\.js/);
  writeFileSync(join(dir, "node.exe"), "", { mode: 0o755 });
  const args = ['say "hi" & calc.exe', "%PATH%"];
  assert.deepEqual(directCommand(join(dir, "codex.cmd"), args, ""), {
    file: join(dir, "node.exe"), args: [join(dir, "node_modules/@openai/codex/bin/codex.js"), ...args],
  });
  writeFileSync(join(dir, "opencode.cmd"), '@ECHO off\r\n"%~dp0\\node_modules\\opencode-ai\\bin\\opencode.exe"   %*\r\n');
  assert.deepEqual(directCommand(join(dir, "opencode.cmd"), ["acp"]), { file: join(dir, "node_modules/opencode-ai/bin/opencode.exe"), args: ["acp"] });
  writeFileSync(join(dir, "other.cmd"), "@powershell -Command evil %*\r\n");
  assert.throws(() => directCommand(join(dir, "other.cmd"), []), /not a launcher OmniSynth can read/);
  writeFileSync(join(dir, "padded.cmd"), `${"rem\r\n".repeat(4000)}"%~dp0\\late.exe" %*\r\n`);
  assert.throws(() => directCommand(join(dir, "padded.cmd"), []), /not a launcher/, "only the start of the file is read");
  assert.deepEqual(directCommand("/usr/bin/claude", ["-p"]), { file: "/usr/bin/claude", args: ["-p"] });
});

test("both Windows launchers clear every setting the macOS launcher clears", () => {
  const read = (file: string) => readFileSync(new URL(`../../build/${file}`, import.meta.url), "utf8");
  const unset = [...read("bin/omnisynth").matchAll(/^unset (.+)$/gm)].flatMap((match) => match[1].trim().split(" "))
    .filter((name) => /^[A-Z]/.test(name) && name !== "CDPATH" && name !== "PATH");
  assert.ok(unset.length > 30);
  const cmd = read("win/omnisynth.cmd"), sh = read("win/omnisynth");
  for (const name of unset) {
    assert.match(cmd, new RegExp(`for %%v in \\([^)]*\\b${name}\\b`), `omnisynth.cmd must clear ${name}`);
    assert.match(sh, new RegExp(`^unset .*\\b${name}\\b`, "m"), `omnisynth must clear ${name}`);
  }
  // Without the terminator Chromium would read CLI arguments as browser switches.
  assert.match(cmd, /"%OMNISYNTH_APP%" --omnisynth-cli -- %\*/);
  assert.match(sh, /exec "\$app" --omnisynth-cli -- "\$@"/);
});

test("CDPATH cannot divert the Git Bash launcher", { skip: process.platform === "win32" }, (t) => {
  const dir = folder(t);
  const launcher = readFileSync(new URL("../../build/win/omnisynth", import.meta.url), "utf8");
  for (const [name, says] of [["real", "REAL"], ["decoy", "DECOY"]]) {
    mkdirSync(join(dir, name, "resources/bin"), { recursive: true });
    writeFileSync(join(dir, name, "OmniSynth.exe"), `#!/bin/sh\necho ${says} "$@"\n`, { mode: 0o755 });
    writeFileSync(join(dir, name, "resources/bin/omnisynth"), launcher, { mode: 0o755 });
  }
  const run = spawnSync("/bin/sh", ["resources/bin/omnisynth", "--version"], { cwd: join(dir, "real"), env: { PATH: "/usr/bin:/bin", CDPATH: join(dir, "decoy") }, encoding: "utf8" });
  assert.equal(run.stdout, "REAL --omnisynth-cli -- --version\n", run.stderr);
});

test("finds agents and helpers in the places Windows installs them", windowsOnly, (t) => {
  const dir = folder(t);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "codex.cmd"), NPM_SHIM("node_modules\\@openai\\codex\\bin\\codex.js"));
  const instance = { driver: "codex", config: {}, environment: [] } as unknown as AgentInstance;
  assert.equal(findSafeAgentBinary(instance, { PATH: bin }, homedir), join(bin, "codex.cmd"));
  writeFileSync(join(bin, "codex.exe"), "");
  assert.equal(findSafeAgentBinary(instance, { PATH: bin }, homedir), join(bin, "codex.exe"), "a real program wins over its launcher");
  const local = join(dir, ".local", "bin");
  mkdirSync(local, { recursive: true });
  writeFileSync(join(local, "codex.exe"), "");
  assert.equal(findSafeAgentBinary(instance, { PATH: "", USERPROFILE: dir }, () => dir), join(local, "codex.exe"));

  writeFileSync(join(bin, "ffmpeg.exe"), "");
  writeFileSync(join(local, "ffmpeg.bat"), "@echo off\r\n");
  assert.equal(findExecutableOnPath("ffmpeg", `${local};${bin}`), join(bin, "ffmpeg.exe"), "an unrelated .bat must not hide a real program");
  assert.equal(resolveTrustedCliBinary("ffmpeg", undefined, { packagedCli: true, trustedDirs: [bin], trustedRealPrefixes: [dir] }), join(bin, "ffmpeg.exe"));
  assert.equal(resolveTrustedCliBinary("ffmpeg", undefined, { packagedCli: true, trustedDirs: [bin], trustedRealPrefixes: [local] }), null);
});

test("a stopped agent's private folder is removed after it lets go", windowsOnly, async (t) => {
  const dir = join(folder(t), "run");
  mkdirSync(dir);
  assert.equal(withPrivateTemp({}, dir).TEMP, dir);
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: dir });
  await new Promise((resolve) => child.once("spawn", resolve));
  setTimeout(() => child.kill(), 300);
  await removeWorkDir(dir, child);
  assert.equal(existsSync(dir), false);
});

test("bridge attachments cannot reach Windows app data, system folders, shares or streams", windowsOnly, (t) => {
  const dir = folder(t);
  const home = join(dir, "person");
  const make = (rel: string) => {
    const file = join(home, rel);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "x");
    return file;
  };
  const opts = { home };
  const song = make("Music/idea.wav");
  const allowed = resolveAllowedBridgeAttachmentPath(song, opts);
  assert.ok(allowed.ok, JSON.stringify(allowed));
  assert.equal(allowed.realPath, song);
  assert.ok(resolveAllowedBridgeAttachmentPath(make("AppData/Local/Temp/idea.wav"), opts).ok, "temporary files stay usable");
  for (const rel of ["AppData/Roaming/App/token.txt", "AppData/Local/App/token.txt", "AppData/LocalLow/token.txt", ".ssh/notes.txt"]) {
    assert.equal(resolveAllowedBridgeAttachmentPath(make(rel), opts).ok, false, rel);
  }
  const upper = song.toUpperCase();
  const typed = resolveAllowedBridgeAttachmentPath(upper, opts);
  assert.ok(typed.ok && isSameConsentedAttachmentPath(upper, typed.realPath), "Windows paths ignore case");
  for (const path of ["\\\\server\\share\\a.wav", "//server/share/a.wav", `\\\\?\\${song}`, "\\\\.\\C:\\a.wav", `${song}:hidden.wav`, "C:\\Windows\\win.txt", "C:\\ProgramData\\x.txt"]) {
    assert.equal(validateBridgeAttachmentPathLexical(path, opts).ok, false, path);
  }
});
