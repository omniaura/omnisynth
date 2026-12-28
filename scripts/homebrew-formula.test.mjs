import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderHomebrew } from "./homebrew-formula.mjs";
import { packageOf } from "./build-cli.mjs";

const sha = "a".repeat(64);

test("formula gets the release tarball url and checksum", () => {
  const text = renderHomebrew("formula", { version: "1.2.3", sha256: sha });
  assert.match(text, /^  url "https:\/\/github\.com\/omniaura\/omnisynth\/releases\/download\/v1\.2\.3\/omnisynth-cli-1\.2\.3\.tar\.gz"$/m);
  assert.match(text, new RegExp(`^  sha256 "${sha}"$`, "m"));
  assert.match(text, /depends_on "node"/);
  assert.doesNotMatch(text, /0{64}/);
});

test("cask gets the version and checksum and links the bundled launcher", () => {
  const text = renderHomebrew("cask", { version: "1.2.3", sha256: sha });
  assert.match(text, /^  version "1\.2\.3"$/m);
  assert.match(text, new RegExp(`^  sha256 "${sha}"$`, "m"));
  assert.match(text, /binary "#\{appdir\}\/OmniSynth\.app\/Contents\/Resources\/bin\/omnisynth", target: "omnisynth-app-cli"/);
});

test("accepts prerelease versions and refuses URLs that could escape the Ruby string", () => {
  assert.match(renderHomebrew("formula", { version: "1.2.3-rc.1", sha256: sha }), /omnisynth-cli-1\.2\.3-rc\.1\.tar\.gz"$/m);
  assert.match(renderHomebrew("formula", { version: "1.2.3+build.5", sha256: sha }), /omnisynth-cli-1\.2\.3\+build\.5\.tar\.gz"$/m);
  assert.throws(() => renderHomebrew("formula", { version: "1.2.3", sha256: sha, url: "https://x/#{system(1)}" }), /unsafe formula url/);
  assert.throws(() => renderHomebrew("formula", { version: "1.2.3", sha256: sha, url: 'https://x/a".tar.gz' }), /unsafe formula url/);
  assert.throws(() => renderHomebrew("formula", { version: "1.2.3", sha256: sha, url: "https://user:pass@example.com/a.tar.gz" }), /unsafe formula url/);
  assert.throws(() => renderHomebrew("formula", { version: "1.2.3", sha256: sha, url: "https://example.com/a.tar.gz\x1b" }), /unsafe formula url/);
  assert.throws(() => renderHomebrew("formula", { version: "1.2.3", sha256: sha, url: "https://example.com/a.tar.gz\x00" }), /unsafe formula url/);
});

test("rejects malformed input", () => {
  assert.throws(() => renderHomebrew("formula", { version: "v1.2", sha256: sha }), /invalid version/);
  assert.throws(() => renderHomebrew("formula", { version: "1.2.3", sha256: "abc" }), /sha256/);
  assert.throws(() => renderHomebrew("bottle", { version: "1.2.3", sha256: sha }), /formula or cask/);
});

test("notice collection maps bundled files to their npm package", () => {
  assert.deepEqual(packageOf("/r/node_modules/@strudel/core/dist/index.mjs"), { name: "@strudel/core", dir: join("/r/node_modules/@strudel/core") });
  assert.deepEqual(packageOf("/r/node_modules/a/node_modules/tone/build/esm/index.js"), { name: "tone", dir: join("/r/node_modules/a/node_modules/tone") });
  assert.equal(packageOf("/r/cli/main.ts"), null);
});
