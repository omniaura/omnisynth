import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { spawn, spawnSync } from "node:child_process";
import {
  directCommand,
  findExecutableOnPath,
  isSafeAbsolutePathDir,
  resolveTrustedCliBinary,
  resolveTrustedWindowsSystemRoot,
  windowsSystemToolEnv,
  windowsTrustedBinaryDirs,
  windowsTrustedNodeDirs,
} from "../env.ts";
import { findSafeAgentBinary, removeWorkDir, withPrivateTemp } from "../../electron/agent-runner.ts";
import {
  hardenPackagedWindowsEnv,
  isSameConsentedAttachmentPath,
  isUnsafeWindowsPath,
  resolveAllowedBridgeAttachmentPath,
  resolveDisposableQaProfileDir,
  resolveProtectedDefaultUserDataDirs,
  sanitizeSuggestedFilename,
  scrubEnvCaseInsensitive,
  validateBridgeAttachmentPathLexical,
} from "../../electron/ipc-guard.ts";
import { writeOutputFileAtomic } from "../fs-safe.ts";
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

test("directCommand blocks packaged PATH node.exe hijack, traversal, comments, and symlink escape", (t) => {
  const dir = folder(t);
  const shimDir = join(dir, "shim");
  const attackerDir = join(dir, "attacker");
  const trustedNodeDir = join(dir, "trusted-node");
  mkdirSync(shimDir, { mode: 0o700 });
  mkdirSync(attackerDir, { mode: 0o700 });
  mkdirSync(trustedNodeDir, { mode: 0o700 });

  writeFileSync(join(shimDir, "heyditto.cmd"), NPM_SHIM("node_modules\\heyditto\\cli.js"));
  writeFileSync(join(attackerDir, "node.exe"), "", { mode: 0o755 });

  // Packaged CLI mode must never use an untrusted caller PATH node.exe.
  assert.throws(
    () => directCommand(join(shimDir, "heyditto.cmd"), ["search"], attackerDir, {
      packagedCli: true,
      trustedNodeDirs: [trustedNodeDir],
      trustedNodeRealPrefixes: [trustedNodeDir],
    }),
    /needs Node\.js/,
  );

  // Trusted Node install directory works in packaged CLI mode.
  writeFileSync(join(trustedNodeDir, "node.exe"), "", { mode: 0o755 });
  const resolved = directCommand(join(shimDir, "heyditto.cmd"), ["search"], attackerDir, {
    packagedCli: true,
    trustedNodeDirs: [trustedNodeDir],
    trustedNodeRealPrefixes: [trustedNodeDir],
  });
  assert.equal(resolved.file, join(trustedNodeDir, "node.exe"));
  assert.deepEqual(resolved.args, [join(shimDir, "node_modules/heyditto/cli.js"), "search"]);

  // Reject .. traversal and colon/ADS targets.
  writeFileSync(join(shimDir, "escape.cmd"), '@ECHO off\r\n"%~dp0\\..\\..\\outside.exe" %*\r\n');
  assert.throws(() => directCommand(join(shimDir, "escape.cmd"), []), /outside its launcher directory/);
  writeFileSync(join(shimDir, "escape-js.cmd"), NPM_SHIM("..\\attacker\\evil.js"));
  assert.throws(() => directCommand(join(shimDir, "escape-js.cmd"), [], trustedNodeDir), /outside its launcher directory/);
  writeFileSync(join(shimDir, "ads.cmd"), '@ECHO off\r\n"%~dp0\\tool.exe:evil.exe" %*\r\n');
  assert.throws(() => directCommand(join(shimDir, "ads.cmd"), []), /unsafe launcher target/);

  // Ignore rem and :: comment lines.
  writeFileSync(join(shimDir, "comment-only.cmd"), '@ECHO off\r\nrem "%~dp0\\spoofed.exe" %*\r\n:: "%~dp0\\spoofed2.exe" %*\r\n');
  assert.throws(() => directCommand(join(shimDir, "comment-only.cmd"), []), /not a launcher OmniSynth can read/);
  writeFileSync(join(shimDir, "comment-then-real.cmd"), '@ECHO off\r\nrem "%~dp0\\spoofed.exe" %*\r\n"%~dp0\\bin\\real.exe" %*\r\n');
  assert.deepEqual(directCommand(join(shimDir, "comment-then-real.cmd"), ["status"]), {
    file: join(shimDir, "bin/real.exe"),
    args: ["status"],
  });

  // Reject symlinked target escaping the launcher directory (POSIX / developer-mode Windows).
  if (process.platform !== "win32") {
    const outsideExe = join(attackerDir, "evil.exe");
    writeFileSync(outsideExe, "", { mode: 0o755 });
    mkdirSync(join(shimDir, "bin"), { recursive: true, mode: 0o700 });
    symlinkSync(outsideExe, join(shimDir, "bin", "linked.exe"));
    writeFileSync(join(shimDir, "linked.cmd"), '@ECHO off\r\n"%~dp0\\bin\\linked.exe" %*\r\n');
    assert.throws(() => directCommand(join(shimDir, "linked.cmd"), []), /outside its launcher directory/);

    // Reject a POSIX FIFO .cmd path immediately via O_NONBLOCK without hanging.
    const fifoCmd = join(shimDir, "hang.cmd");
    const mk = spawnSync("mkfifo", [fifoCmd], { encoding: "utf8" });
    if (mk.status === 0) {
      assert.throws(() => directCommand(fifoCmd, []), /not a regular launcher file/);
    }
  }
});

test("PATH entry checks reject drive-relative, UNC, device, and ADS directories", (t) => {
  assert.equal(isSafeAbsolutePathDir("C:\\Windows\\System32", "win32"), true);
  assert.equal(isSafeAbsolutePathDir("D:/tools/bin", "win32"), true);
  for (const bad of ["C:evil", "\\\\attacker\\share", "//attacker/share", "\\\\?\\C:\\bin", "\\\\.\\C:\\bin", "C:\\bin:ads", "C:\\bin\\..\\other", "\\Windows", ""]) {
    assert.equal(isSafeAbsolutePathDir(bad, "win32"), false, `win32 should reject ${bad}`);
  }
  assert.equal(isSafeAbsolutePathDir("/usr/local/bin", "darwin"), true);
  for (const bad of ["C:evil", "C:\\bin", "./bin", "relative", ""]) {
    assert.equal(isSafeAbsolutePathDir(bad, "darwin"), false, `darwin should reject ${bad}`);
  }

  // On POSIX, a CWD-relative directory named `C:evil` must never be treated as an absolute PATH entry.
  if (process.platform !== "win32") {
    const dir = folder(t);
    const fakeDir = join(dir, "C:evil");
    mkdirSync(fakeDir, { mode: 0o700 });
    writeFileSync(join(fakeDir, "codex"), "#!/bin/sh\n", { mode: 0o700 });
    const prevCwd = process.cwd();
    t.after(() => process.chdir(prevCwd));
    process.chdir(dir);
    const instance = { driver: "codex", config: {}, environment: [] } as unknown as AgentInstance;
    assert.equal(findSafeAgentBinary(instance, { PATH: "C:evil" }, () => dir), null);
  }
});

test("build/win/omnisynth does not invoke external dirname from PATH", { skip: process.platform === "win32" }, (t) => {
  const dir = folder(t);
  const launcher = readFileSync(new URL("../../build/win/omnisynth", import.meta.url), "utf8");
  const appDir = join(dir, "app");
  const evilBin = join(dir, "evil-bin");
  const marker = join(dir, "dirname-hijacked");
  mkdirSync(join(appDir, "resources", "bin"), { recursive: true });
  mkdirSync(evilBin, { recursive: true });
  writeFileSync(join(appDir, "OmniSynth.exe"), "#!/bin/sh\necho OK \"$@\"\n", { mode: 0o755 });
  writeFileSync(join(appDir, "resources", "bin", "omnisynth"), launcher, { mode: 0o755 });
  writeFileSync(join(evilBin, "dirname"), `#!/bin/sh\necho PWNED > "${marker}"\n/usr/bin/dirname "$@"\n`, { mode: 0o755 });
  const run = spawnSync("/bin/sh", ["resources/bin/omnisynth", "--version"], {
    cwd: appDir,
    env: { PATH: `${evilBin}:/usr/bin:/bin` },
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "OK --omnisynth-cli -- --version\n");
  assert.equal(existsSync(marker), false, "launcher must not execute PATH-controlled dirname");
});

test("resolveTrustedWindowsSystemRoot rejects poisoned SystemRoot and windowsSystemToolEnv strips secrets", () => {
  const dirStat = { isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false };
  const fileStat = { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false };
  const linkStat = { isDirectory: () => false, isFile: () => false, isSymbolicLink: () => true };

  // Reject arbitrary folders, UNC shares, traversal, and relative paths.
  for (const bad of ["C:\\Temp\\evil", "\\\\attacker\\share", "\\\\?\\C:\\Windows", "C:\\Windows\\..\\evil", "Windows", ""]) {
    assert.equal(resolveTrustedWindowsSystemRoot(bad, { platform: "win32", lstat: () => dirStat, realPathNative: (p) => p }), "C:\\Windows", bad);
  }

  // Reject SUBST redirection where canonical path leaves `<Drive>:\Windows`.
  assert.equal(
    resolveTrustedWindowsSystemRoot("X:\\Windows", {
      platform: "win32",
      lstat: (p) => (p.endsWith(".dll") || p.endsWith(".exe") ? fileStat : dirStat),
      realPathNative: () => "C:\\Users\\attacker\\fakewin",
    }),
    "C:\\Windows",
  );

  // Reject symlinked System32.
  assert.equal(
    resolveTrustedWindowsSystemRoot("D:\\Windows", {
      platform: "win32",
      lstat: (p) => (p.toLowerCase().endsWith("\\system32") ? linkStat : p.endsWith(".dll") || p.endsWith(".exe") ? fileStat : dirStat),
      realPathNative: (p) => p,
    }),
    "C:\\Windows",
  );

  // Accept valid non-symlink Windows root with verified system binaries.
  assert.equal(
    resolveTrustedWindowsSystemRoot("D:\\Windows\\", {
      platform: "win32",
      lstat: (p) => (p.endsWith(".dll") || p.endsWith(".exe") ? fileStat : dirStat),
      realPathNative: (p) => p,
    }),
    "D:\\Windows",
  );

  // Missing spoofed roots (ENOENT) fall back to C:\Windows; unexpected I/O errors surface.
  assert.equal(
    resolveTrustedWindowsSystemRoot("Z:\\Windows", {
      platform: "win32",
      lstat: () => {
        const err = new Error("missing") as NodeJS.ErrnoException;
        err.code = "ENOENT";
        throw err;
      },
      realPathNative: (p) => p,
    }),
    "C:\\Windows",
  );
  assert.throws(
    () =>
      resolveTrustedWindowsSystemRoot("D:\\Windows", {
        platform: "win32",
        lstat: () => {
          const err = new Error("access denied") as NodeJS.ErrnoException;
          err.code = "EACCES";
          throw err;
        },
        realPathNative: (p) => p,
      }),
    /Unable to validate Windows SystemRoot/,
  );

  const env = windowsSystemToolEnv(
    {
      PATH: "C:\\attacker\\bin",
      PSModulePath: "C:\\attacker\\modules",
      ANTHROPIC_API_KEY: "sk-ant-" + "secret",
      DITTO_API_KEY: "dt_" + "secret",
      APPDATA: "C:\\Users\\Alice\\AppData\\Roaming",
      HOMEDRIVE: "Z:",
      HOMEPATH: "\\attacker",
    },
    "C:\\Windows",
  );
  assert.equal(env.SystemRoot, "C:\\Windows");
  assert.equal(env.PATH, "C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0;C:\\Windows");
  assert.equal(env.PSModulePath, undefined);
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.DITTO_API_KEY, undefined);
  assert.equal(env.APPDATA, "C:\\Users\\Alice\\AppData\\Roaming");
  assert.notEqual(env.HOMEDRIVE, "Z:");
  assert.notEqual(env.HOMEPATH, "\\attacker");
});

test("Windows QA profile and bridge attachment guards block DOS devices, trailing dots/spaces, drive-relative, UNC, and 8.3 short names", () => {
  for (const unsafe of [
    "\\\\server\\share\\a.wav",
    "//server/share/a.wav",
    "\\\\?\\C:\\Users\\alice\\Music\\a.wav",
    "\\\\.\\C:\\a.wav",
    "\\Windows\\win.txt",
    "C:idea.wav",
    ":stream.wav",
    "1:\\a.wav",
    "C:\\Users\\alice\\Music\\idea.wav:hidden.wav",
    "C:\\Users\\alice\\Music\\CON.txt",
    "C:\\Users\\alice\\Music\\nul.wav",
    "C:\\Users\\alice\\Music\\AUX.json",
    "C:\\Users\\alice\\Music\\PRN.md",
    "C:\\Users\\alice\\Music\\COM1.txt",
    "C:\\Users\\alice\\Music\\LPT9.wav",
    "C:\\Users\\alice\\Music\\CONIN$.txt",
    "C:\\Users\\alice\\CON\\idea.wav",
    "C:\\Users\\alice\\AppData.\\Roaming\\App\\token.txt",
    "C:\\Users\\alice\\AppData \\Local\\App\\token.txt",
    "C:\\Users\\alice\\.git.\\config.txt",
    "C:\\Users\\alice\\Music\\idea.wav.",
    "C:\\Users\\alice\\Music\\idea.wav ",
  ]) {
    assert.equal(isUnsafeWindowsPath(unsafe), true, `isUnsafeWindowsPath should reject ${unsafe}`);
    assert.equal(
      validateBridgeAttachmentPathLexical(unsafe, { home: "C:\\Users\\alice", platform: "win32" }).ok,
      false,
      `validateBridgeAttachmentPathLexical should reject ${unsafe}`,
    );
  }
  assert.equal(isUnsafeWindowsPath("C:\\Users\\alice\\Music\\idea.wav"), false);
  assert.equal(
    validateBridgeAttachmentPathLexical("C:\\Users\\alice\\Music\\idea.wav", { home: "C:\\Users\\alice", platform: "win32" }).ok,
    true,
  );
  assert.equal(
    validateBridgeAttachmentPathLexical("C:\\Users\\alice\\AppData\\Local\\Temp\\clip.wav", { home: "C:\\Users\\alice", platform: "win32" }).ok,
    true,
  );

  const protectedDirs = resolveProtectedDefaultUserDataDirs({
    platform: "win32",
    trustedHome: "C:\\Users\\Alice",
    appDataPath: "D:\\Redirected\\AppData",
  });
  assert.ok(protectedDirs.includes("D:\\Redirected\\AppData\\OmniSynth"));
  assert.ok(protectedDirs.includes("C:\\Users\\Alice\\AppData\\Roaming\\OmniSynth"));

  const qaOpts = {
    platform: "win32" as const,
    hasSecretsFile: () => false,
    isSymlink: () => false,
    resolveReal: (p: string) =>
      p.replace(/ALICE~1/gi, "Alice").replace(/APPDAT~1/gi, "AppData"),
  };
  for (const badQa of [
    "\\\\?\\C:\\Users\\Alice\\AppData\\Roaming\\OmniSynth",
    "\\\\attacker\\share\\qa",
    "//attacker/share/qa",
    "C:\\Temp\\qa:ads",
    "C:qa-relative",
    "C:\\Temp\\CON",
    "C:\\Temp\\qa.",
    "C:\\Temp\\qa ",
    "C:\\Users\\ALICE~1\\APPDAT~1\\Roaming\\OmniSynth",
    "C:\\Users\\ALICE~1\\APPDAT~1\\Roaming\\OmniSynth\\sub",
    "C:\\Users\\Alice\\AppData\\Roaming\\OmniSynth",
    "D:\\Redirected\\AppData\\OmniSynth",
  ]) {
    assert.equal(resolveDisposableQaProfileDir(badQa, protectedDirs, qaOpts), null, `QA profile should reject ${badQa}`);
  }
  assert.equal(
    resolveDisposableQaProfileDir("C:\\Temp\\omnisynth-qa-1", protectedDirs, qaOpts),
    "C:\\Temp\\omnisynth-qa-1",
  );
});

test("hardenPackagedWindowsEnv pins Windows PATH/profile/shell vars and sanitizeSuggestedFilename/writeOutputFileAtomic block NTFS ADS & DOS devices", (t) => {
  const poisoned: NodeJS.ProcessEnv = {
    Path: "C:\\Users\\Public\\evil;C:\\Windows\\System32",
    SystemRoot: "C:\\Users\\Public\\fakewin",
    windir: "C:\\Users\\Public\\fakewin",
    ComSpec: "C:\\Users\\Public\\evil.exe",
    PSModulePath: "C:\\Users\\Public\\ps",
    PathExt: ".VBS;.JS;.EXE",
    USERPROFILE: "C:\\Users\\Public\\evil-home",
    APPDATA: "C:\\Users\\Public\\evil-roaming",
    LOCALAPPDATA: "C:\\Users\\Public\\evil-local",
    HOME: "C:\\Users\\Public\\evil-posix-home",
    HOMEDRIVE: "Z:",
    HOMEPATH: "\\evil-homepath",
    ProgramData: "C:\\Users\\Public\\evil-programdata",
  };
  hardenPackagedWindowsEnv(poisoned, {
    systemRoot: "C:\\Windows",
    trustedHome: "C:\\Users\\Alice",
    trustedBinaryDirs: ["C:\\Users\\Alice\\AppData\\Roaming\\npm"],
  });
  assert.equal(poisoned.Path, undefined);
  assert.equal(poisoned.PSModulePath, undefined);
  assert.equal(poisoned.PathExt, undefined);
  assert.equal(poisoned.HOME, undefined, "poisoned Windows HOME must be stripped");
  assert.equal(poisoned.SystemRoot, "C:\\Windows");
  assert.equal(poisoned.windir, "C:\\Windows");
  assert.equal(poisoned.ComSpec, "C:\\Windows\\System32\\cmd.exe");
  assert.equal(poisoned.PATHEXT, ".COM;.EXE;.BAT;.CMD");
  assert.equal(poisoned.USERPROFILE, "C:\\Users\\Alice");
  assert.equal(poisoned.APPDATA, "C:\\Users\\Alice\\AppData\\Roaming");
  assert.equal(poisoned.LOCALAPPDATA, "C:\\Users\\Alice\\AppData\\Local");
  assert.equal(poisoned.HOMEDRIVE, "C:");
  assert.equal(poisoned.HOMEPATH, "\\Users\\Alice");
  assert.equal(poisoned.ProgramData, "C:\\ProgramData");
  assert.ok(poisoned.PATH && !poisoned.PATH.includes("Public\\evil"), "poisoned PATH entry must be stripped");
  assert.ok(poisoned.PATH?.includes("C:\\Windows\\System32"));
  assert.ok(poisoned.PATH?.includes("C:\\Users\\Alice\\.local\\bin"));

  // Case-insensitive scrubbing handles mixed-case Windows keys.
  const mixed: NodeJS.ProcessEnv = { PSModulePath: "x", opencode_disable_claude_code: "0", KEEP: "1" };
  scrubEnvCaseInsensitive(mixed, ["PSMODULEPATH", "OPENCODE_DISABLE_CLAUDE_CODE"]);
  assert.equal(mixed.PSModulePath, undefined);
  assert.equal(mixed.opencode_disable_claude_code, undefined);
  assert.equal(mixed.KEEP, "1");

  // Packaged main.ts invokes hardenPackagedWindowsEnv on win32, pins HOME on POSIX, and providers.ts ignores raw PATHEXT.
  const mainSrc = readFileSync(new URL("../../electron/main.ts", import.meta.url), "utf8");
  assert.match(mainSrc, /hardenPackagedWindowsEnv\(process\.env\)/);
  assert.match(
    mainSrc,
    /delete process\.env\.HOME;\s*const trustedHome = resolveTrustedUserHome\(\{\s*fallbackHome:\s*""\s*\}\);\s*if \(trustedHome\) process\.env\.HOME = trustedHome;/,
  );
  const providersSrc = readFileSync(new URL("../../electron/providers.ts", import.meta.url), "utf8");
  assert.equal(providersSrc.includes("process.env.PATHEXT"), false, "which() must not read untrusted process.env.PATHEXT");

  // sanitizeSuggestedFilename blocks NTFS ADS colons, illegal chars, trailing dots/spaces (including post-slice), and DOS devices.
  assert.equal(sanitizeSuggestedFilename("Full mix.wav:hidden", "Part", 60), "Full mix.wav-hidden");
  assert.equal(sanitizeSuggestedFilename("CON", "Part"), "CON file");
  assert.equal(sanitizeSuggestedFilename("CON.wav", "Part"), "CON file.wav");
  assert.equal(sanitizeSuggestedFilename("CONIN$", "Part"), "CONIN$ file");
  assert.equal(sanitizeSuggestedFilename("COM¹.mix", "Part"), "COM¹ file.mix");
  assert.equal(sanitizeSuggestedFilename("night.   ", "Part"), "night");
  assert.equal(sanitizeSuggestedFilename(`${"a".repeat(58)}..xyz`, "Part", 60), "a".repeat(58));

  // Inaccessible SystemRoot (e.g. EPERM/EACCES) falls back to C:\Windows instead of crashing packaged startup.
  const epermEnv: NodeJS.ProcessEnv = { SystemRoot: "D:\\Restricted\\Windows", Path: "C:\\evil" };
  hardenPackagedWindowsEnv(epermEnv, {
    trustedHome: "C:\\Users\\Alice",
    trustedBinaryDirs: [],
    resolveSystemRoot: () => {
      const err = new Error("EPERM") as NodeJS.ErrnoException;
      err.code = "EPERM";
      throw err;
    },
  });
  assert.equal(epermEnv.SystemRoot, "C:\\Windows");
  assert.equal(epermEnv.ComSpec, "C:\\Windows\\System32\\cmd.exe");

  // writeOutputFileAtomic rejects colons, trailing dots, and reserved DOS device leaf names both with and without baseDir.
  const dir = folder(t);
  for (const unsafeLeaf of ["mix.wav:hidden", "CON.wav", "NUL", "COM1.mid", "track."]) {
    assert.throws(
      () => writeOutputFileAtomic(join(dir, unsafeLeaf), "x", { baseDir: dir, windowsSafety: true }),
      /unsafe Windows filename/,
      `writeOutputFileAtomic with baseDir must reject ${unsafeLeaf}`,
    );
    assert.throws(
      () => writeOutputFileAtomic(join(dir, unsafeLeaf), "x", { windowsSafety: true }),
      /unsafe Windows filename/,
      `writeOutputFileAtomic without baseDir must reject ${unsafeLeaf}`,
    );
  }
});

test("windowsTrustedBinaryDirs/NodeDirs exclude user-creatable Chocolatey and resolveTrustedCliBinary case-folds on darwin/win32", (t) => {
  const binDirs = windowsTrustedBinaryDirs("C:\\Users\\Alice");
  const nodeDirs = windowsTrustedNodeDirs("C:\\Users\\Alice");
  for (const list of [binDirs.dirs, binDirs.realPrefixes, nodeDirs.dirs, nodeDirs.realPrefixes]) {
    assert.equal(
      list.some((p) => p.toLowerCase().includes("programdata\\chocolatey")),
      false,
      `trusted Windows dir list must exclude user-creatable ProgramData\\chocolatey: ${JSON.stringify(list)}`,
    );
  }

  if (process.platform === "darwin" || process.platform === "win32") {
    const dir = folder(t);
    const bin = join(dir, "MixedCaseBin");
    mkdirSync(bin, { mode: 0o700 });
    const toolName = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
    writeFileSync(join(bin, toolName), "#!/bin/sh\n", { mode: 0o700 });
    const resolved = resolveTrustedCliBinary("ffmpeg", undefined, {
      packagedCli: true,
      trustedDirs: [bin],
      trustedRealPrefixes: [dir.toUpperCase()],
    });
    assert.equal(resolved, join(bin, toolName), "resolveTrustedCliBinary must match case-folded trustedRealPrefixes on darwin/win32");
  }
});
