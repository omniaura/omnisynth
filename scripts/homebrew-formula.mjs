#!/usr/bin/env node
// Render a Homebrew file from packaging/homebrew/ with a release's version,
// URL and sha256 (the tap copy is the only one with real checksums).
//
//   node scripts/homebrew-formula.mjs formula --version 0.2.0 --sha256 <hex> [--url <tarball url>] > Formula/omnisynth.rb
//   node scripts/homebrew-formula.mjs cask    --version 0.2.0 --sha256 <hex> > Casks/omnisynth-app.rb
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function renderHomebrew(kind, { version, sha256, url }) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version ?? "")) throw new Error(`invalid version: ${version}`);
  if (!/^[0-9a-f]{64}$/.test(sha256 ?? "")) throw new Error("sha256 must be 64 lowercase hex characters");
  const file = kind === "formula" ? "omnisynth.rb" : kind === "cask" ? "omnisynth-app.rb" : null;
  if (!file) throw new Error(`kind must be formula or cask, not ${kind}`);
  let text = readFileSync(join(ROOT, "packaging", "homebrew", file), "utf8");
  const replace = (pattern, value, what) => {
    if (!pattern.test(text)) throw new Error(`${file}: no ${what} line to replace`);
    text = text.replace(pattern, () => value);
  };
  replace(/^  sha256 ".*"$/m, `  sha256 "${sha256}"`, "sha256");
  if (kind === "formula") {
    const tarball = url ?? `https://github.com/omniaura/omnisynth/releases/download/v${version}/omnisynth-cli-${version}.tar.gz`;
    // The URL lands in a Ruby double-quoted string: refuse control chars, credentials,
    // non-https/file schemes, or anything that could escape or interpolate in Ruby.
    const parsedUrl = URL.parse(tarball);
    if (
      !/^(https|file):\/\/[^\s"\\#\x00-\x1f\x7f]+$/.test(tarball) ||
      !parsedUrl ||
      (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "file:") ||
      parsedUrl.username ||
      parsedUrl.password
    ) {
      throw new Error(`unsafe formula url: ${tarball}`);
    }
    replace(/^  url ".*"$/m, `  url "${tarball}"`, "url");
  } else {
    replace(/^  version ".*"$/m, `  version "${version}"`, "version");
  }
  return text;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [kind, ...rest] = process.argv.slice(2);
  const opt = (name) => {
    const i = rest.indexOf(`--${name}`);
    if (i < 0) return undefined;
    // An explicit option without a value is an error, not a request for the default.
    if (i + 1 >= rest.length || rest[i + 1].startsWith("--")) throw new Error(`--${name} requires a value`);
    return rest[i + 1];
  };
  process.stdout.write(renderHomebrew(kind, { version: opt("version"), sha256: opt("sha256"), url: opt("url") }));
}
