import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { parsePackageArgs, releaseConfig, packagingEnv, validateStagedSnapshot, windowsConfig } from "./release-config.mjs";

test("signed release fails closed for every absent credential", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-config-"));
  try {
    const key = join(dir, "not-a-real-key.p8");
    writeFileSync(key, "synthetic fixture");
    const env = { CSC_LINK: "synthetic certificate", APPLE_API_KEY: key, APPLE_API_KEY_ID: "fixture", APPLE_API_ISSUER: "fixture" };
    assert.equal(releaseConfig(env).forceCodeSigning, true);
    assert.equal(releaseConfig(env).mac.notarize, true);
    assert.equal(releaseConfig(env).dmg.sign, true);
    for (const name of Object.keys(env)) {
      const missing = { ...env };
      delete missing[name];
      assert.throws(() => releaseConfig(missing), /requires|signing/);
    }
    assert.throws(() => releaseConfig({ ...env, APPLE_API_KEY: join(dir, "missing") }), /readable/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("unsigned is explicit, ignores auto discovery and cannot publish", () => {
  const config = releaseConfig({}, { unsigned: true });
  assert.equal(config.mac.identity, null);
  assert.equal(config.mac.notarize, false);
  assert.equal(config.dmg.sign, false);
  assert.equal(config.publish, null);
  assert.equal(packagingEnv({ PATH: "/malicious/bin" }, true).CSC_IDENTITY_AUTO_DISCOVERY, "false");
});

test("local notarization can use an existing keychain profile without a key export", () => {
  const env = { CSC_NAME: "fixture Developer ID", APPLE_KEYCHAIN_PROFILE: "fixture-profile" };
  const config = releaseConfig(env);
  assert.equal(config.forceCodeSigning, true);
  assert.equal(config.mac.notarize, true);
  assert.throws(() => releaseConfig({ ...env, APPLE_API_KEY_ID: "ambiguous" }), /only one/);
  assert.throws(() => releaseConfig({ ...env, APPLE_ID: "ambient@example.test" }), /ambient/);
  assert.throws(() => releaseConfig({ APPLE_KEYCHAIN_PROFILE: "fixture-profile" }), /signing/);
});

test("OmniSynth's bundle, protocol and artifact identity cannot overwrite Ditto", () => {
  const config = releaseConfig({}, { unsigned: true });
  assert.equal(config.appId, "com.omniaura.omnisynth");
  assert.equal(config.productName, "OmniSynth");
  assert.equal(config.executableName, "OmniSynth");
  assert.deepEqual(config.protocols.flatMap((p) => p.schemes), ["omnisynth"]);
  assert.equal(config.artifactName, "${productName}-${version}-${os}-${arch}.${ext}");
  assert.equal(config.mac.hardenedRuntime, true);
  assert.equal(config.electronFuses.runAsNode, false);
  assert.equal(config.electronFuses.enableNodeOptionsEnvironmentVariable, false);
  assert.equal(config.electronFuses.enableNodeCliInspectArguments, false);
  assert.equal(config.electronFuses.enableEmbeddedAsarIntegrityValidation, true);
  assert.equal(config.electronFuses.onlyLoadAppFromAsar, true);
  assert.equal(config.electronFuses.resetAdHocDarwinSignature, true);
  assert.ok(config.files.includes("omnisynth-cli/**"), "Bundled CLI must be packed inside app.asar for ASAR integrity validation");
  const entitlements = readFileSync(new URL("../build/entitlements.mac.plist", import.meta.url), "utf8");
  assert.equal(entitlements.includes("com.apple.security.device.audio-input"), true);
  assert.match(config.mac.extendInfo.NSMicrophoneUsageDescription, /Record/);
  assert.equal(packagingEnv({ PATH: "/heyditto/bin:/usr/bin" }, false).PATH.split(":")[0], "/usr/bin");
});

test("the packaging subprocess uses Apple's ditto despite an ambient CLI shadow", { skip: process.platform !== "darwin" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-ditto-"));
  try {
    writeFileSync(join(dir, "ditto"), "#!/bin/sh\nexit 99\n", { mode: 0o700 });
    const caller = { ...process.env, PATH: `${dir}:/usr/bin:/bin` };
    assert.equal(execFileSync("/usr/bin/which", ["ditto"], { env: caller, encoding: "utf8" }).trim(), join(dir, "ditto"));
    assert.equal(execFileSync("/usr/bin/which", ["ditto"], { env: packagingEnv(caller, false), encoding: "utf8" }).trim(), "/usr/bin/ditto");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("packaging stage/staged argument parsing, snapshot validation, and release workflow credential separation", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-stage-test-"));
  try {
    const repo = join(dir, "repo");
    const outside = join(dir, "stage-out");
    mkdirSync(repo, { recursive: true });
    assert.equal(parsePackageArgs(["--stage", outside], repo).stageDir, outside);
    assert.equal(parsePackageArgs(["--unsigned", "--staged", outside], repo).unsigned, true);
    assert.throws(() => parsePackageArgs(["--stage", outside, "--staged", outside], repo), /not both/);
    assert.throws(() => parsePackageArgs(["--stage"], repo), /requires a directory/);
    assert.throws(() => parsePackageArgs(["--stage", "."], repo), /repository root/);
    assert.throws(() => parsePackageArgs(["--stage", ".."], repo), /repository root/);
    assert.throws(() => parsePackageArgs(["--stage", "src"], repo), /\.tmp\//);
    assert.throws(() => parsePackageArgs(["--stage", ".TMP/escape"], repo), /\.tmp\//);
    const repoAlias = join(dir, "repo-link");
    symlinkSync(repo, repoAlias);
    assert.throws(() => parsePackageArgs(["--stage", repoAlias], repo), /repository root/);
    assert.throws(() => parsePackageArgs(["--stage", join(repoAlias, "src")], repo), /\.tmp\//);
    if (process.platform === "darwin") {
      // On case-insensitive macOS volumes, realpathSync.native resolves existing REPO -> repo.
        if (existsSync(join(dir, "REPO"))) {
          assert.throws(() => parsePackageArgs(["--stage", join(dir, "REPO")], repo), /repository root/);
        }
    }
    assert.throws(() => parsePackageArgs(["--unknown"], repo), /Unknown packaging option/);
    assert.equal(parsePackageArgs(["--stage", ".tmp/stage-ok"], repo).stageDir, join(repo, ".tmp", "stage-ok"));

    // Snapshot validation fails closed on missing files, SHA mismatch, version mismatch, or updatesEnabled mismatch.
    const stage = join(dir, "staged");
    const write = (rel, content) => {
      mkdirSync(join(stage, rel, ".."), { recursive: true });
      writeFileSync(join(stage, rel), content);
    };
    write("package.json", JSON.stringify({ version: "0.3.10", updatesEnabled: true }));
    write("dist/index.html", "<html></html>");
    write("dist-electron/main.js", "");
    write("omnisynth-cli/cli/omnisynth.mjs", "");
    write("omnisynth-cli/dist-cli/render-page/index.html", "");
    write("license-resources/BUILD_SHA", "deadbeef\n");
    write("license-resources/LICENSE", "AGPL");
    assert.equal(validateStagedSnapshot(stage, { expectedSha: "deadbeef", expectedVersion: "0.3.10", unsigned: false }).version, "0.3.10");
    assert.throws(() => validateStagedSnapshot(stage, { expectedSha: "cafebabe", expectedVersion: "0.3.10", unsigned: false }), /BUILD_SHA/);
    assert.throws(() => validateStagedSnapshot(stage, { expectedSha: "deadbeef", expectedVersion: "0.3.11", unsigned: false }), /version/);
    assert.throws(() => validateStagedSnapshot(stage, { expectedSha: "deadbeef", expectedVersion: "0.3.10", unsigned: true }), /updatesEnabled/);
    rmSync(join(stage, "omnisynth-cli/cli/omnisynth.mjs"));
    assert.throws(() => validateStagedSnapshot(stage, { expectedSha: "deadbeef", expectedVersion: "0.3.10", unsigned: false }), /missing required file/);

    // Release workflow must stage build/CLI/source inputs BEFORE Apple signing secrets enter the environment.
    const releaseYml = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
    const stageStepIdx = releaseYml.indexOf('node scripts/package-macos.mjs --stage "$RUNNER_TEMP/omnisynth-stage"');
    const signStepIdx = releaseYml.indexOf("- name: Package, sign and notarize");
    const stagedCmdIdx = releaseYml.indexOf('node scripts/package-macos.mjs --staged "$RUNNER_TEMP/omnisynth-stage"');
    assert.ok(stageStepIdx > 0 && signStepIdx > stageStepIdx && stagedCmdIdx > signStepIdx, "release.yml must run --stage before Package, sign and notarize and --staged inside it");
    const buildStepBlock = releaseYml.slice(releaseYml.indexOf("- name: Build the app"), signStepIdx);
    assert.equal(buildStepBlock.includes("CSC_LINK"), false, "build/stage step must not expose CSC_LINK");
    assert.equal(buildStepBlock.includes("APPLE_API_KEY"), false, "build/stage step must not expose APPLE_API_KEY");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publish the verified Apple silicon DMG under the permanent website download name", () => {
  const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
  const publish = workflow.slice(workflow.indexOf("cd release"), workflow.indexOf("# Bind the tag"));
  const alias = "OmniSynth-mac-arm64.dmg";
  assert.ok(publish.includes(`ln "OmniSynth-$VERSION-mac-arm64.dmg" ${alias}`));
  assert.ok(publish.split("\n").some(line => line.includes("shasum -a 256 ") && line.includes(alias) && line.includes(">> SHA256SUMS.txt")));
  assert.ok(publish.slice(publish.indexOf("gh release create")).includes(alias));
});

test("the Windows installer is per-user, hardened like the Mac app and published only with the full release", () => {
  const config = windowsConfig();
  assert.deepEqual(config.win.target, [{ target: "nsis", arch: ["x64"] }]);
  assert.equal(config.nsis.perMachine, false);
  assert.equal(config.nsis.deleteAppDataOnUninstall, false);
  assert.equal(config.electronFuses.onlyLoadAppFromAsar, true);
  assert.ok(existsSync(config.win.icon) && existsSync(config.nsis.include));
  const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
  const job = (name) => workflow.slice(workflow.indexOf(`\n  ${name}:\n`)).split(/\n  (?=[a-z-]+:\n)/)[1];
  assert.doesNotMatch(job("package-windows"), /secrets\.|environment:/, "the Windows job must not see signing credentials");
  assert.doesNotMatch(job("package-windows"), /contents:\s*write/, "the Windows job must not hold release write permissions");
  assert.doesNotMatch(job("package-windows"), /gh release/, "the Windows job must not mutate the draft release directly");
  assert.match(job("package-windows"), /permissions:\s*\n\s*contents:\s*read/);
  assert.match(job("package-windows"), /win_sums_sha256/);
  assert.match(job("package"), /jq '\.published = true' provenance\.json[\s\S]*shasum -a 256 [^\n]*provenance\.json >> SHA256SUMS\.txt[\s\S]*mac_sums_sha256/);
  assert.doesNotMatch(job("package"), /--draft=false/);
  assert.match(job("publish"), /needs: \[plan, package, package-windows\]/);
  assert.match(job("publish"), /MAC_SUMS_SHA256: \$\{\{ needs\.package\.outputs\.mac_sums_sha256 \}\}/);
  assert.match(job("publish"), /WIN_SUMS_SHA256: \$\{\{ needs\.package-windows\.outputs\.win_sums_sha256 \}\}/);
  assert.match(job("publish"), /sha256sum release\/SHA256SUMS\.txt[^\n]*MAC_SUMS_SHA256/);
  assert.match(job("publish"), /sha256sum release-windows\/SHA256SUMS-windows\.txt[^\n]*WIN_SUMS_SHA256/);
  assert.match(job("publish"), /sha256sum -c SHA256SUMS\.txt[\s\S]*sha256sum -c SHA256SUMS-windows\.txt[\s\S]*gh release upload[\s\S]*--draft=false/);
  assert.match(job("notify-homebrew"), /needs: publish/);
});
