import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareSource } from "./prepare-source.mjs";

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
