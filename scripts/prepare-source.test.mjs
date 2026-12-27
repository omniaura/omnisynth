import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareSource } from "./prepare-source.mjs";
import { collectCliNotices, copyVendorTreeSafe } from "./build-cli.mjs";

test("source bundle includes transitive production source and notices, excludes local state", () => {
  const root = mkdtempSync(join(tmpdir(), "omnisynth-source-"));
  const write = (path, value) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), value); };
  try {
    write("LICENSE", "Application AGPL fixture");
    write("package.json", JSON.stringify({ dependencies: { synth: "1" }, devDependencies: { builder: "1" } }));
    write("src/main.ts", "original application source");
    write("hydra/main.ts", "original visualizer source");
    write("vite.hydra.config.ts", "original visualizer build config");
    write("src/.env.production", "PRIVATE FIXTURE DO NOT PACKAGE");
    write(".env", "PRIVATE FIXTURE DO NOT PACKAGE");
    write("build/AuthKey_TEST1234.p8", "PRIVATE SIGNING KEY FIXTURE");
    write("build/cert.p12", "PRIVATE CERT FIXTURE");
    write("scripts/signing.pem", "PRIVATE PEM FIXTURE");
    write("scripts/secret.key", "PRIVATE KEY FIXTURE");
    write("third-party/midi-gen-MIT.txt", "Original MIT fixture");
    write("third-party/t3code-MIT.txt", "T3 Code MIT fixture");
    write("outside-secret.txt", "SECRET OUTSIDE PACKAGE DIR");
    write("node_modules/synth/package.json", JSON.stringify({ name: "synth", version: "1", license: "AGPL-3.0-only", dependencies: { oscillator: "2" } }));
    write("node_modules/synth/index.js", "synth source");
    write("node_modules/synth/LICENSE", "upstream AGPL fixture");
    write("node_modules/synth/NOTICE.key", "PRIVATE NOTICE KEY FIXTURE");
    symlinkSync(join(root, "outside-secret.txt"), join(root, "node_modules/synth/NOTICE-escape"));
    mkdirSync(join(root, "node_modules/synth/LICENSE-dir"), { recursive: true });
    write("node_modules/synth/.npmrc", "PRIVATE FIXTURE DO NOT PACKAGE");
    write("node_modules/oscillator/package.json", JSON.stringify({ name: "oscillator", version: "2", license: "MIT" }));
    write("node_modules/oscillator/index.js", "oscillator source");
    write("node_modules/builder/package.json", JSON.stringify({ name: "builder", version: "1" }));
    const out = join(root, ".tmp", "bundle");
    const inventory = prepareSource(out, root);
    assert.deepEqual(inventory.map((p) => p.name), ["oscillator", "synth"]);
    assert.equal(readFileSync(join(out, "source/dependencies/oscillator@2/index.js"), "utf8"), "oscillator source");
    assert.equal(readFileSync(join(out, "source/hydra/main.ts"), "utf8"), "original visualizer source");
    assert.equal(readFileSync(join(out, "source/vite.hydra.config.ts"), "utf8"), "original visualizer build config");
    assert.equal(existsSync(join(out, "source/src/.env.production")), false);
    assert.equal(existsSync(join(out, "source/.env")), false);
    assert.equal(existsSync(join(out, "source/build/AuthKey_TEST1234.p8")), false);
    assert.equal(existsSync(join(out, "source/build/cert.p12")), false);
    assert.equal(existsSync(join(out, "source/scripts/signing.pem")), false);
    assert.equal(existsSync(join(out, "source/scripts/secret.key")), false);
    assert.equal(existsSync(join(out, "source/dependencies/synth@1/.npmrc")), false);
    assert.equal(existsSync(join(out, "source/dependencies/builder@1")), false);
    const notices = readFileSync(join(out, "THIRD_PARTY_NOTICES.txt"), "utf8");
    assert.match(notices, /upstream AGPL fixture/);
    assert.match(notices, /Original MIT fixture/);
    assert.equal(notices.includes("SECRET OUTSIDE PACKAGE DIR"), false);
    assert.equal(notices.includes("PRIVATE NOTICE KEY FIXTURE"), false);
    rmSync(join(root, "node_modules/oscillator"), { recursive: true });
    assert.throws(() => prepareSource(join(root, ".tmp", "incomplete"), root), /Missing production dependency: oscillator/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Pass 39: prepareSource blocks symlinks into excluded ancestor directories and rejects dot-segment dependency traversal", () => {
  const root = mkdtempSync(join(tmpdir(), "omnisynth-source-p39-"));
  const write = (path, value) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), value); };
  try {
    write("LICENSE", "Application AGPL fixture");
    write("third-party/midi-gen-MIT.txt", "Original MIT fixture");
    write("third-party/t3code-MIT.txt", "T3 Code MIT fixture");
    write("package.json", JSON.stringify({ dependencies: { synth: "1" } }));
    write("src/main.ts", "ok");
    write(".git/config", "PRIVATE GIT REMOTE CREDENTIAL FIXTURE");
    write(".tmp/local-artifact.json", "PRIVATE TMP ARTIFACT FIXTURE");
    // Symlink inside included `src/` pointing to an innocent filename nested under excluded `.git/` and `.tmp/`.
    symlinkSync(join(root, ".git/config"), join(root, "src/innocent-git.txt"));
    symlinkSync(join(root, ".tmp/local-artifact.json"), join(root, "src/innocent-tmp.json"));
    write("node_modules/synth/package.json", JSON.stringify({ name: "synth", version: "1", license: "MIT" }));
    write("node_modules/synth/index.js", "ok");
    const out = join(root, ".tmp", "bundle");
    prepareSource(out, root);
    assert.equal(existsSync(join(out, "source/src/main.ts")), true);
    assert.equal(existsSync(join(out, "source/src/innocent-git.txt")), false, "symlink into .git/ must be excluded");
    assert.equal(existsSync(join(out, "source/src/innocent-tmp.json")), false, "symlink into .tmp/ must be excluded");

    // Dot-segment dependency names (`..`, `.`, `@scope/..`, `@../pkg`) must be rejected before resolving node_modules.
    for (const badDep of ["..", ".", "@scope/..", "@../pkg"]) {
      write("node_modules/synth/package.json", JSON.stringify({ name: "synth", version: "1", dependencies: { [badDep]: "1" } }));
      assert.throws(
        () => prepareSource(join(root, ".tmp", "bad-" + encodeURIComponent(badDep)), root),
        /Invalid package name in dependency closure/,
        `dependency name "${badDep}" must be rejected`,
      );
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Pass 57: prepareSource excludes uppercase and mixed-case secret/config filenames on case-insensitive hosts", () => {
  const root = mkdtempSync(join(tmpdir(), "omnisynth-source-p57-"));
  const write = (path, value) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), value); };
  try {
    write("LICENSE", "Application AGPL fixture");
    write("third-party/midi-gen-MIT.txt", "Original MIT fixture");
    write("third-party/t3code-MIT.txt", "T3 Code MIT fixture");
    write("package.json", JSON.stringify({ dependencies: { synth: "1" } }));
    write("src/main.ts", "ok");
    write("src/.ENV", "UPPERCASE_SECRET=1");
    write("src/.Env.local", "MIXED_SECRET=1");
    write("src/.NETRC", "machine example login a password b");
    write("node_modules/synth/package.json", JSON.stringify({ name: "synth", version: "1", license: "MIT" }));
    write("node_modules/synth/index.js", "ok");
    write("node_modules/synth/.NPMRC", "//registry.npmjs.org/:_authToken=FAKE_TOKEN");
    const out = join(root, ".tmp", "bundle");
    prepareSource(out, root);
    assert.equal(existsSync(join(out, "source/src/main.ts")), true);
    assert.equal(existsSync(join(out, "source/src/.ENV")), false);
    assert.equal(existsSync(join(out, "source/src/.Env.local")), false);
    assert.equal(existsSync(join(out, "source/src/.NETRC")), false);
    assert.equal(existsSync(join(out, "source/dependencies/synth@1/.NPMRC")), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Pass 60: prepareSource notices, copyVendorTreeSafe, and collectCliNotices block symlink escapes and excluded ancestor segments", () => {
  const root = mkdtempSync(join(tmpdir(), "omnisynth-source-p60-"));
  const outside = join(root, "outside-secret.txt");
  const write = (path, value) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), value); };
  try {
    writeFileSync(outside, "OUTSIDE_SECRET_DO_NOT_SHIP");
    write("LICENSE", "Application AGPL fixture");
    write("third-party/midi-gen-MIT.txt", "Original MIT fixture");
    write("third-party/t3code-MIT.txt", "T3 Code MIT fixture");
    write("package.json", JSON.stringify({ dependencies: { synth: "1" } }));
    write("src/main.ts", "ok");
    write("node_modules/synth/package.json", JSON.stringify({ name: "synth", version: "1", license: "MIT" }));
    write("node_modules/synth/LICENSE", "Synth MIT notice");
    write("node_modules/synth/.git/config", "GIT_CREDENTIAL_SECRET");
    write("node_modules/synth/.env/secrets.txt", "ENV_DIR_SECRET");
    symlinkSync(join(root, "node_modules/synth/.git/config"), join(root, "node_modules/synth/LICENSE_GIT"));
    symlinkSync(join(root, "node_modules/synth/.env/secrets.txt"), join(root, "node_modules/synth/NOTICE_ENV"));

    // 1. prepareSource() THIRD_PARTY_NOTICES.txt must exclude symlinks into .git/ and .env/ subdirectories.
    const out = join(root, ".tmp", "bundle");
    prepareSource(out, root);
    const noticesTxt = readFileSync(join(out, "THIRD_PARTY_NOTICES.txt"), "utf8");
    assert.match(noticesTxt, /Synth MIT notice/);
    assert.doesNotMatch(noticesTxt, /GIT_CREDENTIAL_SECRET/);
    assert.doesNotMatch(noticesTxt, /ENV_DIR_SECRET/);

    // 2. copyVendorTreeSafe() must exclude outside symlinks, dotfiles, .git, and key files when staging playwright-core.
    const vendorSrc = join(root, "vendor-pkg");
    mkdirSync(join(vendorSrc, ".git"), { recursive: true });
    writeFileSync(join(vendorSrc, "package.json"), JSON.stringify({ name: "playwright-core", version: "1.0.0", license: "Apache-2.0" }));
    writeFileSync(join(vendorSrc, "index.js"), "export const ok = true;");
    writeFileSync(join(vendorSrc, ".env"), "VENDOR_ENV_SECRET=1");
    writeFileSync(join(vendorSrc, "cert.pem"), "PRIVATE_KEY_DATA");
    writeFileSync(join(vendorSrc, ".git", "config"), "VENDOR_GIT_SECRET");
    symlinkSync(outside, join(vendorSrc, "leak.txt"));
    const vendorDest = join(root, "vendor-staged");
    copyVendorTreeSafe(vendorSrc, vendorDest);
    assert.equal(existsSync(join(vendorDest, "index.js")), true);
    assert.equal(existsSync(join(vendorDest, "leak.txt")), false, "outside symlink must be excluded from staged vendor tree");
    assert.equal(existsSync(join(vendorDest, ".env")), false, ".env must be excluded from staged vendor tree");
    assert.equal(existsSync(join(vendorDest, "cert.pem")), false, "*.pem must be excluded from staged vendor tree");
    assert.equal(existsSync(join(vendorDest, ".git")), false, ".git must be excluded from staged vendor tree");

    // Dangling symlink / uninspectable vendor entry must fail the build rather than silently omitting files.
    symlinkSync(join(root, "does-not-exist-target"), join(vendorSrc, "broken-link.js"));
    assert.throws(
      () => copyVendorTreeSafe(vendorSrc, join(root, "vendor-staged-broken")),
      /copyVendorTreeSafe: cannot inspect/,
      "copyVendorTreeSafe must fail closed when a vendor entry cannot be inspected",
    );
    rmSync(join(vendorSrc, "broken-link.js"));

    // 3. collectCliNotices() must reject symlinks to .env or .git/config.
    const badNoticeDir = join(root, "bad-notice-pkg");
    mkdirSync(join(badNoticeDir, ".git"), { recursive: true });
    writeFileSync(join(badNoticeDir, "package.json"), JSON.stringify({ name: "bad-pkg", version: "1.0.0", license: "MIT" }));
    writeFileSync(join(badNoticeDir, ".env"), "CLI_ENV_SECRET=1");
    symlinkSync(join(badNoticeDir, ".env"), join(badNoticeDir, "NOTICE_ENV"));
    assert.throws(
      () => collectCliNotices(new Map([["bad-pkg", badNoticeDir]])),
      /Cannot include notice entry/,
      "collectCliNotices must reject symlink to .env",
    );
    rmSync(join(badNoticeDir, "NOTICE_ENV"));
    writeFileSync(join(badNoticeDir, ".git", "config"), "CLI_GIT_SECRET");
    symlinkSync(join(badNoticeDir, ".git", "config"), join(badNoticeDir, "LICENSE_GIT"));
    assert.throws(
      () => collectCliNotices(new Map([["bad-pkg", badNoticeDir]])),
      /Cannot include notice entry/,
      "collectCliNotices must reject symlink into .git/",
    );
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Pass 61: prepareSource stops package resolution at repo root and rejects out-of-tree dependency symlinks", () => {
  const outer = mkdtempSync(join(tmpdir(), "omnisynth-source-pass61-"));
  try {
    // Place an unrelated package in outer/node_modules (above repo root).
    const ancestorPkg = join(outer, "node_modules", "opt-ancestor-pkg");
    mkdirSync(ancestorPkg, { recursive: true });
    writeFileSync(join(ancestorPkg, "package.json"), JSON.stringify({ name: "opt-ancestor-pkg", version: "1.0.0", license: "MIT" }));
    writeFileSync(join(ancestorPkg, "LICENSE"), "ANCESTOR_SECRET_LEAK\n");

    const repo = join(outer, "repo");
    const dest = join(outer, "out");
    mkdirSync(join(repo, "node_modules", "real-dep"), { recursive: true });
    mkdirSync(join(repo, "third-party"), { recursive: true });
    writeFileSync(join(repo, "third-party", "midi-gen-MIT.txt"), "MIT\n");
    writeFileSync(join(repo, "third-party", "t3code-MIT.txt"), "MIT\n");
    writeFileSync(join(repo, "LICENSE"), "AGPL\n");
    writeFileSync(join(repo, "package.json"), JSON.stringify({
      name: "fixture",
      dependencies: { "real-dep": "1.0.0" },
      optionalDependencies: { "opt-ancestor-pkg": "1.0.0" },
    }));
    writeFileSync(join(repo, "node_modules", "real-dep", "package.json"), JSON.stringify({
      name: "real-dep",
      version: "1.0.0",
      license: "MIT",
    }));

    prepareSource(dest, repo);
    const notices = readFileSync(join(dest, "THIRD_PARTY_NOTICES.txt"), "utf8");
    assert.equal(notices.includes("ANCESTOR_SECRET_LEAK"), false, "prepareSource must not resolve packages above repo root");
    assert.equal(existsSync(join(dest, "source/dependencies/opt-ancestor-pkg@1.0.0")), false);

    // Symlinked dependency in <repo>/node_modules pointing outside <repo>/node_modules must throw.
    const externalPkg = join(outer, "external-linked-pkg");
    mkdirSync(externalPkg, { recursive: true });
    writeFileSync(join(externalPkg, "package.json"), JSON.stringify({ name: "ext-link", version: "1.0.0", license: "MIT" }));
    symlinkSync(externalPkg, join(repo, "node_modules", "ext-link"));
    writeFileSync(join(repo, "package.json"), JSON.stringify({
      name: "fixture",
      dependencies: { "ext-link": "1.0.0" },
    }));
    assert.throws(
      () => prepareSource(join(outer, "out-link"), repo),
      /Refusing out-of-tree dependency target/,
      "prepareSource must reject out-of-tree symlinked dependencies",
    );
  } finally { rmSync(outer, { recursive: true, force: true }); }
});
