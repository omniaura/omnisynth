import { feed } from "./semantic-release.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { findFreePort } from "./qa-launch.mjs";
import { withCleanup } from "./with-cleanup.mjs";

if (process.platform !== "darwin") throw new Error("macOS artifact verification requires a Mac.");
const signed = !process.argv.includes("--unsigned");
const run = (command, args) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const digest = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** Read an ASAR archive's header JSON and extract an integrity-covered entry by path. */
function readAsarArchive(asarPath) {
  const buf = readFileSync(asarPath);
  const headerSize = buf.readUInt32LE(4);
  const jsonLen = buf.readUInt32LE(12);
  const header = JSON.parse(buf.subarray(16, 16 + jsonLen).toString("utf8"));
  const dataOffset = 8 + headerSize;
  const lookup = (relPath) => {
    let node = header;
    for (const part of relPath.split("/")) {
      if (!node?.files || !Object.hasOwn(node.files, part)) return null;
      node = node.files[part];
    }
    return node;
  };
  const readEntry = (relPath) => {
    const entry = lookup(relPath);
    if (!entry || entry.unpacked || entry.offset === undefined || entry.size === undefined) return null;
    const start = dataOffset + Number(entry.offset);
    return buf.subarray(start, start + entry.size);
  };
  return { lookup, readEntry };
}
const selectedIconSha256 = "9d94363ab870b79a8f972fcab737a2d4fa846769df058666e96109fc97ff77fc";
assert.equal(digest("build/icon.icns"), selectedIconSha256, "Source icon differs from the owner-selected Light loom icon");
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const sourceSha = run("git", ["rev-parse", "HEAD"]).trim();
const dmg = resolve(`release/OmniSynth-${pkg.version}-mac-arm64.dmg`);
const zip = resolve(`release/OmniSynth-${pkg.version}-mac-arm64.zip`);
assert.ok(existsSync(dmg) && existsSync(zip), "Both DMG and ZIP must exist");
run("/usr/bin/hdiutil", ["verify", dmg]);
if (signed) {
  run("/usr/bin/codesign", ["--verify", "--strict", "--verbose=2", dmg]);
  run("/usr/bin/xcrun", ["stapler", "validate", dmg]);
}
mkdirSync(".tmp", { recursive: true });
const root = mkdtempSync(resolve(".tmp/artifact-qa-"));
const mount = join(root, "mount");
const zipDir = join(root, "zip");
const unpacked = resolve("release/mac-arm64/OmniSynth.app");
let mountedDisk = false;
await withCleanup(async () => {
  mkdirSync(mount);
  run("/usr/bin/ditto", ["-x", "-k", zip, zipDir]);
  run("/usr/bin/hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", mount, dmg]);
  mountedDisk = true;
  const mounted = join(mount, "OmniSynth.app");
  for (const app of [unpacked, mounted, join(zipDir, "OmniSynth.app")]) {
    const plist = (key) => run("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, join(app, "Contents/Info.plist")]).trim();
    assert.equal(plist("CFBundleIdentifier"), "com.omniaura.omnisynth");
    assert.equal(plist("CFBundleExecutable"), "OmniSynth");
    assert.equal(plist("CFBundleURLTypes:0:CFBundleURLSchemes:0"), "omnisynth");
    assert.equal(plist("ElectronAsarIntegrity:Resources/app.asar:algorithm"), "SHA256");
    assert.match(plist("ElectronAsarIntegrity:Resources/app.asar:hash"), /^[0-9a-f]{64}$/i, "Missing SHA-256 ElectronAsarIntegrity hash in Info.plist");
    const iconName = plist("CFBundleIconFile");
    const iconFile = iconName.endsWith(".icns") ? iconName : `${iconName}.icns`;
    assert.equal(digest(join(app, "Contents/Resources", iconFile)), selectedIconSha256, "Packaged app icon differs from the selected Light loom icon");
    for (const file of ["Contents/MacOS/OmniSynth", "Contents/Resources/app.asar",
      "Contents/Resources/licensing/LICENSE", "Contents/Resources/licensing/THIRD_PARTY_NOTICES.txt",
      "Contents/Resources/licensing/source/electron/bridge.ts", "Contents/Resources/licensing/source/bun.lock"]) {
      assert.equal(digest(join(app, file)), digest(join(unpacked, file)), "DMG/ZIP payload mismatch");
    }
    const licensing = join(app, "Contents/Resources/licensing");
    assert.equal(readFileSync(join(licensing, "BUILD_SHA"), "utf8").trim(), sourceSha, "Packaged build does not match this checkout commit");
    assert.equal(digest(join(licensing, "LICENSE")), digest("LICENSE"), "Packaged application license mismatch");
    assert.equal(digest(join(licensing, "source/electron/bridge.ts")), digest("electron/bridge.ts"), "Corresponding source mismatch");
    assert.equal(digest(join(licensing, "source/cli/main.ts")), digest("cli/main.ts"), "Bundled CLI corresponding source mismatch");
    const inventory = JSON.parse(readFileSync(join(licensing, "source/dependency-inventory.json"), "utf8"));
    assert.ok(inventory.some((p) => p.name === "hydra-synth"), "Hydra source/notices missing");
    assert.ok(inventory.some((p) => p.name === "tone"), "Tone source/notices missing");
    assert.ok(inventory.some((p) => p.name === "@strudel/web"), "Strudel source/notices missing");
    const upstream = JSON.parse(readFileSync("third-party/strudel-source.json", "utf8"));
    assert.equal(digest(join(licensing, "upstream/strudel-source.tar.gz")), upstream.sha256, "Preferred-form Strudel source missing or mismatched");
    // The bundled `omnisynth` CLI: launcher + integrity-sealed JS and render page inside app.asar.
    const launcher = join(app, "Contents/Resources/bin/omnisynth");
    assert.equal(digest(launcher), digest(join(unpacked, "Contents/Resources/bin/omnisynth")), "Bundled CLI launcher mismatch");
    assert.equal(existsSync(join(app, "Contents/Resources/omnisynth-cli")), false, "Bundled CLI must be sealed inside app.asar, not shipped as loose Resources/omnisynth-cli");
    const asar = readAsarArchive(join(app, "Contents/Resources/app.asar"));
    for (const entryPath of ["omnisynth-cli/cli/omnisynth.mjs", "omnisynth-cli/dist-cli/render-page/index.html", "omnisynth-cli/LICENSE"]) {
      const entry = asar.lookup(entryPath);
      assert.ok(entry && !entry.unpacked, `Expected ${entryPath} sealed inside app.asar`);
    }
    const bundledCliSource = asar.readEntry("omnisynth-cli/cli/omnisynth.mjs");
    assert.ok(bundledCliSource, "Bundled CLI entry missing from app.asar");
    assert.ok(statSync(launcher).mode & 0o111, "Bundled omnisynth launcher is not executable");
    assert.ok(!bundledCliSource.toString("utf8").includes("/Users/"), "Bundled CLI embeds a local path");
    const cliVersion = execFileSync(launcher, ["--version"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp" }, timeout: 60000 }).trim();
    assert.equal(cliVersion, pkg.version, "Bundled omnisynth --version mismatch");
    // Electron fuses: ELECTRON_RUN_AS_NODE and NODE_OPTIONS must never execute arbitrary JS inside the signed binary.
    const appBinary = join(app, "Contents/MacOS/OmniSynth");
    const runAsNodeProbe = spawnSync(appBinary, ["--omnisynth-cli", "--version"], {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp", ELECTRON_RUN_AS_NODE: "1" },
      timeout: 30000,
    });
    assert.equal(runAsNodeProbe.status, 0, `With runAsNode=false, ELECTRON_RUN_AS_NODE=1 must be ignored (stderr: ${runAsNodeProbe.stderr})`);
    assert.equal(runAsNodeProbe.stdout.trim(), pkg.version, "ELECTRON_RUN_AS_NODE=1 must not divert OmniSynth into plain Node");
    const nodeOptDir = mkdtempSync(join(root, "node-opt-"));
    const nodeOptPayload = join(nodeOptDir, "probe.cjs");
    writeFileSync(nodeOptPayload, 'process.stderr.write("NODE_OPTIONS_BYPASS\\n");\n');
    const nodeOptProbe = spawnSync(appBinary, ["--omnisynth-cli", "--version"], {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp", NODE_OPTIONS: `--require=${nodeOptPayload}` },
      timeout: 30000,
    });
    assert.equal((nodeOptProbe.stderr || "").includes("NODE_OPTIONS_BYPASS"), false, "NODE_OPTIONS must not inject code into packaged OmniSynth");
    assert.equal(nodeOptProbe.stdout.trim(), pkg.version);
    // Electron fuse: enableNodeCliInspectArguments=false must prevent --inspect / --inspect-brk from opening V8 Inspector.
    for (const inspectFlag of ["--inspect=0", "--inspect-brk=0"]) {
      const inspectProbe = spawnSync(appBinary, [inspectFlag, "--omnisynth-cli", "--version"], {
        encoding: "utf8",
        env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp" },
        timeout: 30000,
      });
      assert.equal(inspectProbe.status, 0, `With enableNodeCliInspectArguments=false, ${inspectFlag} must be ignored (stderr: ${inspectProbe.stderr})`);
      assert.equal((inspectProbe.stderr || "").includes("Debugger listening on"), false, `${inspectFlag} must not start a V8 Inspector in packaged OmniSynth`);
      assert.equal(inspectProbe.stdout.trim(), pkg.version, `${inspectFlag} must not divert or pause packaged OmniSynth`);
    }
    // Disallowed child-process / sandbox-bypass / keylog Chromium switches must fail closed immediately.
    const appProbeDir = mkdtempSync(join(root, "app-probe-"));
    const launcherMarker = join(appProbeDir, "chromium-cmd-prefix-probe.txt");
    const keylogMarker = join(appProbeDir, "ssl-keylog-probe.txt");
    for (const badSwitch of [
      `--utility-cmd-prefix=/usr/bin/touch ${launcherMarker}`,
      "--disable-web-security",
      "--no-sandbox",
      "--single-process",
      "--host-rules=MAP * 127.0.0.1",
      "--disable-site-isolation-for-policy",
      "--disable-features=SitePerProcess,NetworkServiceSandbox",
      "--use-mock-keychain",
      "--password-store=basic",
      "--allow-insecure-localhost",
      "--enable-blink-features=MojoJS",
      "--enable-blink-test-features",
      "--enable-gpu-benchmarking",
      "--origin-trial-public-key=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "--no-zygote-sandbox",
      "--auth-server-allowlist=*",
      "--explicitly-allowed-ports=22",
      `--enable-tracing-output=${keylogMarker}`,
      "--trace-shutdown",
      `--trace-shutdown-file=${keylogMarker}`,
      "--trace-upload-url=https://127.0.0.1/trace",
      `--ssl-key-log-file=${keylogMarker}`,
      `--log-file=${keylogMarker}`,
    ]) {
      const badProbe = spawnSync(appBinary, [badSwitch, "--omnisynth-cli", "--version"], {
        encoding: "utf8",
        env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp" },
        timeout: 30000,
      });
      assert.notEqual(badProbe.status, 0, `Packaged OmniSynth must reject disallowed switch ${badSwitch}`);
      assert.match(badProbe.stderr || "", /refusing disallowed Chromium switch/, `Expected disallowed-switch rejection for ${badSwitch}`);
      assert.equal(existsSync(launcherMarker), false, `Disallowed switch ${badSwitch} must not execute child launcher commands`);
      assert.equal(existsSync(keylogMarker), false, `Disallowed switch ${badSwitch} must not create keylog files`);
    }
    // Disallowed TLS-downgrade / env-proxy / keylog / Node diagnostic environment variables must fail closed on direct
    // binary launches and be stripped cleanly (without creating side-effect paths) by the bundled CLI launcher.
    for (const [envName, envVal, checkLauncherNoCreate] of [
      ["NODE_TLS_REJECT_UNAUTHORIZED", "0", false],
      ["SSL_CERT_FILE", " ", false],
      ["NODE_USE_ENV_PROXY", "1", false],
      ["SSLKEYLOGFILE", join(appProbeDir, "env-sslkeylog"), true],
      ["CHROME_LOG_FILE", join(appProbeDir, "env-chromelog"), true],
      ["ELECTRON_ENABLE_LOGGING", "0", false],
      ["ELECTRON_DISABLE_SANDBOX", "", false],
      ["SSL_CERT_FILE", join(appProbeDir, "env-sslcert"), false],
      ["NODE_REDIRECT_WARNINGS", join(appProbeDir, "env-warnings"), true],
      ["NODE_COMPILE_CACHE", join(appProbeDir, "env-compile-cache"), true],
      ["NODE_V8_COVERAGE", join(appProbeDir, "env-v8-coverage"), true],
      ["NODE_REPL_EXTERNAL_MODULE", join(appProbeDir, "env-repl-module"), false],
    ]) {
      const badEnvProbe = spawnSync(appBinary, ["--omnisynth-cli", "--version"], {
        encoding: "utf8",
        env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp", [envName]: envVal },
        timeout: 30000,
      });
      assert.notEqual(badEnvProbe.status, 0, `Packaged OmniSynth must reject ${envName}`);
      assert.match(
        badEnvProbe.stderr || "",
        /refusing disallowed TLS\/proxy environment variable|can't be used with kDisableNodeOptionsEnv/,
        `Expected env rejection for ${envName}`,
      );
      const launcherVal = checkLauncherNoCreate ? `${envVal}-launcher` : envVal;
      const launcherClean = spawnSync(launcher, ["--version"], {
        encoding: "utf8",
        env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp", [envName]: launcherVal },
        timeout: 30000,
      });
      assert.equal(launcherClean.status, 0, `Bundled launcher must scrub ${envName} (stderr: ${launcherClean.stderr})`);
      assert.equal(launcherClean.stdout.trim(), pkg.version);
      if (checkLauncherNoCreate) {
        assert.equal(existsSync(launcherVal), false, `Bundled launcher must scrub ${envName} before Node/Electron creates ${launcherVal}`);
      }
    }
    if (signed) {
      run("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
      const details = spawnSync("/usr/bin/codesign", ["-dv", "--verbose=4", app], { encoding: "utf8" });
      assert.equal(details.status, 0);
      assert.match(details.stderr, /TeamIdentifier=HS4W876DT9(?:\n|$)/);
      assert.match(details.stderr, /Authority=Developer ID Application: Omni Aura LLC/);
      assert.match(details.stderr, /flags=.*runtime/);
      run("/usr/sbin/spctl", ["--assess", "--type", "execute", "--verbose=2", app]);
      run("/usr/bin/xcrun", ["stapler", "validate", app]);
    }
  }
  // Verify direct-argv --remote-debugging-port is stripped on packaged launches (non-disposable profile with secrets.json).
  const blockedCdpPort = await findFreePort();
  const cdpProbeHome = mkdtempSync(join(root, "cdp-probe-home-"));
  const cdpProbeProfile = join(cdpProbeHome, "non-disposable-profile");
  mkdirSync(cdpProbeProfile, { recursive: true });
  writeFileSync(join(cdpProbeProfile, "secrets.json"), "{}");
  const cdpChild = spawn(join(mount, "OmniSynth.app/Contents/MacOS/OmniSynth"), [`--remote-debugging-port=${blockedCdpPort}`], {
    env: { PATH: "/usr/bin:/bin", HOME: cdpProbeHome, SHELL: "/bin/sh", OMNISYNTH_QA_USER_DATA_DIR: cdpProbeProfile },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    let cdpOpened = false;
    const probePortFiles = [
      join(cdpProbeProfile, "DevToolsActivePort"),
      join(cdpProbeHome, "Library", "Application Support", "OmniSynth", "DevToolsActivePort"),
    ];
    const probeDeadline = Date.now() + 3000;
    while (Date.now() < probeDeadline && cdpChild.exitCode === null) {
      if (probePortFiles.some((f) => existsSync(f))) {
        cdpOpened = true;
        break;
      }
      try {
        const res = await fetch(`http://127.0.0.1:${blockedCdpPort}/json/version`, { signal: AbortSignal.timeout(400) });
        if (res.ok) {
          const meta = await res.json().catch(() => null);
          if (meta && typeof meta.Browser === "string" && /OmniSynth|Electron/i.test(meta.Browser)) {
            cdpOpened = true;
            break;
          }
        }
      } catch { /* expected: port stays closed */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(cdpChild.exitCode, null, `Packaged OmniSynth exited before the CDP probe completed (code ${cdpChild.exitCode})`);
    assert.equal(cdpOpened, false, "Packaged OmniSynth must strip direct-argv --remote-debugging-port");
  } finally {
    if (cdpChild.exitCode === null) {
      try { cdpChild.kill("SIGTERM"); } catch {}
      await Promise.race([
        new Promise((r) => cdpChild.once("exit", r)),
        new Promise((r) => setTimeout(r, 4000)),
      ]);
      if (cdpChild.exitCode === null) { try { cdpChild.kill("SIGKILL"); } catch {} }
    }
  }
  execFileSync(process.execPath, ["scripts/package-smoke.mjs", join(mount, "OmniSynth.app/Contents/MacOS/OmniSynth")], { stdio: "inherit" });
}, [
  () => { if (mountedDisk) { try { run("/usr/bin/hdiutil", ["detach", mount]); } catch { run("/usr/bin/hdiutil", ["detach", "-force", mount]); } mountedDisk = false; } },
  () => rmSync(zipDir, { recursive: true, force: true }),
  () => { if (!mountedDisk) rmSync(root, { recursive: true, force: true }); },
]);
const files = [dmg, zip];
writeFileSync("release/SHA256SUMS.txt", files.map((path) => `${digest(path)}  ${path.slice(path.lastIndexOf("/") + 1)}\n`).join(""));
writeFileSync("release/provenance.json", JSON.stringify({ repository: "omniaura/omnisynth", sourceSha, workflowSha: process.env.GITHUB_SHA || null, runId: process.env.GITHUB_RUN_ID || null, version: pkg.version, architecture: "arm64", iconSha256: digest("build/icon.icns"), signed, notarizationVerified: signed, published: false, updaterEnabled: signed }, null, 2));
if (signed) {
  const manifest = feed(pkg.version, digest(zip), statSync(zip).size, new Date().toISOString());
  writeFileSync("release/mac-arm64.json", JSON.stringify(manifest));
}
console.log(`Verified DMG and ZIP; signing/notarization checked=${signed}. Publication is a separate step.`);
