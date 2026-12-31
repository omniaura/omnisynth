#!/usr/bin/env node
// Build the installable `omnisynth` CLI: precompiled JS (no TypeScript at
// runtime), the built headless render page, docs/CLI.md and licensing.
//
//   node scripts/build-cli.mjs                  → dist-cli/pkg (what the app bundles)
//   node scripts/build-cli.mjs --tarball        → also release/omnisynth-cli-<version>.tar.gz
//                                                 (Homebrew; vendors playwright-core)
//
// Layout (same in the app's Resources/omnisynth-cli and in the tarball):
//   cli/omnisynth.mjs  dist-cli/render-page/  docs/CLI.md  package.json
//   LICENSE  NOTICE.txt  THIRD_PARTY_NOTICES.txt  [node_modules/playwright-core]
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function git(args) {
  try {
    return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

/** npm package name for a file path inside node_modules, or null. */
export function packageOf(file) {
  const parts = file.split(/[\\/]/);
  const i = parts.lastIndexOf("node_modules");
  if (i < 0 || i + 1 >= parts.length) return null;
  const name = parts[i + 1].startsWith("@") ? `${parts[i + 1]}/${parts[i + 2]}` : parts[i + 1];
  return { name, dir: parts.slice(0, i + 2 + (name.includes("/") ? 1 : 0)).join(sep) };
}

const EXCLUDED_PACKAGE_NAMES = new Set([".git", "node_modules", ".tmp", ".env", ".envrc", ".npmrc", ".yarnrc", ".yarnrc.yml", "bunfig.toml", ".bunfig.toml", ".pypirc", ".netrc", ".ds_store"]);
const SENSITIVE_NOTICE_EXT = /\.(p8|p12|pfx|pk8|p7b|der|pem|key|mobileprovision|cer|crt|jks|keystore)$/i;

function isExcludedPackageEntry(entryName) {
  const lower = entryName.toLowerCase();
  return EXCLUDED_PACKAGE_NAMES.has(lower) || lower.startsWith(".env.") || lower.startsWith(".npmrc.") || lower.startsWith(".yarnrc.") || SENSITIVE_NOTICE_EXT.test(entryName);
}

function hasExcludedPackageSegment(relPath) {
  if (!relPath || relPath === ".") return false;
  return relPath.split(/[\\/]/).some((seg) => seg !== "" && isExcludedPackageEntry(seg));
}

/**
 * Copy a vendored dependency tree with symlink dereferencing strictly contained within
 * its canonical root and excluding VCS metadata, dotfiles, and key/certificate files.
 */
export function copyVendorTreeSafe(from, to) {
  const limit = realpathSync(from);
  const prefix = limit.endsWith(sep) ? limit : `${limit}${sep}`;
  cpSync(limit, to, {
    recursive: true,
    dereference: true,
    filter: (path) => {
      const base = basename(path);
      try {
        const real = realpathSync(path);
        const target = basename(real);
        const inBoundary = real === limit || real.startsWith(prefix);
        if (!inBoundary || (real !== path && path.startsWith(`${real}${sep}`))) return false;
        if (isExcludedPackageEntry(base) || isExcludedPackageEntry(target)) return false;
        if (hasExcludedPackageSegment(relative(limit, real))) return false;
        if (path === limit || path.startsWith(prefix)) {
          if (hasExcludedPackageSegment(relative(limit, path))) return false;
        }
        return true;
      } catch (error) {
        throw new Error(`copyVendorTreeSafe: cannot inspect ${path}: ${error?.message}`, { cause: error });
      }
    },
  });
}

export function collectCliNotices(packages) {
  let text = "OmniSynth CLI third-party notices\nPackages compiled into cli/omnisynth.mjs and dist-cli/render-page.\n";
  for (const [name, dir] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
    const realDir = realpathSync(dir);
    const pkg = JSON.parse(readFileSync(join(realDir, "package.json"), "utf8"));
    text += `\n=== ${name} ${pkg.version} (${JSON.stringify(pkg.license ?? "undeclared")}) ===\n`;
    const dirPrefix = realDir.endsWith(sep) ? realDir : `${realDir}${sep}`;
    for (const file of readdirSync(realDir)) {
      if (/^(license|licence|copying|notice)([._-]|$)/i.test(file) && !isExcludedPackageEntry(file)) {
        const entryPath = join(realDir, file);
        let realEntry;
        try {
          realEntry = realpathSync(entryPath);
          if (
            !realEntry.startsWith(dirPrefix) ||
            !statSync(realEntry).isFile() ||
            isExcludedPackageEntry(basename(realEntry)) ||
            hasExcludedPackageSegment(relative(realDir, realEntry))
          ) {
            throw new Error(`Invalid notice entry: ${entryPath}`);
          }
        } catch (error) {
          throw new Error(`Cannot include notice entry: ${entryPath}`, { cause: error });
        }
        text += `\n--- ${file} ---\n${readFileSync(realEntry, "utf8")}\n`;
      }
    }
  }
  return text;
}

export async function buildCli({ out = join(ROOT, "dist-cli", "pkg"), tarball = false, log = console.log } = {}) {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(pkg.version ?? "")) {
    throw new Error(`Invalid package.json version: ${String(pkg.version)}`);
  }
  const bundled = new Map();
  const note = (id) => {
    const p = packageOf(id.replace(/^\0/, "").split("?")[0]);
    if (p && existsSync(join(p.dir, "package.json"))) bundled.set(p.name, realpathSync(p.dir));
  };

  // 1. Headless render page (Strudel, Tone and the OmniSynth engine), built once here.
  const { build: viteBuild } = await import("vite");
  await viteBuild({
    configFile: join(ROOT, "vite.cli-render.config.ts"),
    root: join(ROOT, "cli", "render-page"),
    logLevel: "warn",
    plugins: [{ name: "omnisynth-collect-notices", moduleParsed: (info) => note(info.id) }],
  });

  // 2. CLI as one ESM file. playwright-core stays external (it ships browser
  // tooling and resource files); vite and electron are only reached in dev or
  // inside the app.
  const output = resolve(out);
  const renderPage = resolve(ROOT, "dist-cli", "render-page");
  const outputPrefix = output.endsWith(sep) ? output : `${output}${sep}`;
  if (renderPage === output || renderPage.startsWith(outputPrefix) || output.startsWith(`${renderPage}${sep}`)) {
    throw new Error(`--out must not overlap ${renderPage}`);
  }
  if (existsSync(output)) {
    const entries = readdirSync(output);
    if (entries.length > 0) {
      let isPreviousCliBuild = false;
      try {
        const previous = JSON.parse(readFileSync(join(output, "package.json"), "utf8"));
        isPreviousCliBuild = previous.name === "omnisynth-cli" && previous.bin?.omnisynth === "cli/omnisynth.mjs";
      } catch {}
      if (!isPreviousCliBuild) {
        throw new Error(`--out ${output} is non-empty and not a previous CLI build; clear it or choose another directory`);
      }
    }
  }
  rmSync(output, { recursive: true, force: true });
  const esbuild = await import("esbuild");
  const result = await esbuild.build({
    entryPoints: [join(ROOT, "cli", "bundle-entry.ts")],
    outfile: join(out, "cli", "omnisynth.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    external: ["playwright-core", "electron", "vite"],
    banner: { js: "#!/usr/bin/env node\nimport { createRequire as __omnisynthRequire } from 'node:module'; const require = __omnisynthRequire(import.meta.url);" },
    metafile: true,
    logLevel: "warning",
    legalComments: "inline",
    absWorkingDir: ROOT,
  }).catch((error) => {
    rmSync(output, { recursive: true, force: true });
    throw error;
  });
  for (const input of Object.keys(result.metafile.inputs)) note(resolve(ROOT, input));

  // 3. Assets the CLI reads at runtime, and licensing.
  cpSync(join(ROOT, "dist-cli", "render-page"), join(out, "dist-cli", "render-page"), { recursive: true });
  mkdirSync(join(out, "docs"), { recursive: true });
  cpSync(join(ROOT, "docs", "CLI.md"), join(out, "docs", "CLI.md"));
  cpSync(join(ROOT, "LICENSE"), join(out, "LICENSE"));
  const commit = git(["rev-parse", "HEAD"]);
  writeFileSync(
    join(out, "NOTICE.txt"),
    `OmniSynth CLI ${pkg.version}\nCopyright (C) Omniaura. Licensed under the GNU Affero General Public License v3.0 only (see LICENSE).\n\n` +
      `Corresponding source: https://github.com/omniaura/omnisynth${commit ? `/tree/${commit}` : ""}\n` +
      `The compiled files in this package are built from that source by scripts/build-cli.mjs.\n` +
      `Third-party components and their licenses: THIRD_PARTY_NOTICES.txt.\n`,
  );
  writeFileSync(join(out, "THIRD_PARTY_NOTICES.txt"), collectCliNotices(bundled));
  const playwright = JSON.parse(readFileSync(join(ROOT, "node_modules", "playwright-core", "package.json"), "utf8"));
  writeFileSync(
    join(out, "package.json"),
    JSON.stringify(
      {
        name: "omnisynth-cli",
        version: pkg.version,
        description: "OmniSynth from the command line: render, check and analyze Strudel code and OmniSynth songs headlessly.",
        license: pkg.license,
        homepage: "https://github.com/omniaura/omnisynth",
        repository: { type: "git", url: "git+https://github.com/omniaura/omnisynth.git" },
        type: "module",
        bin: { omnisynth: "cli/omnisynth.mjs" },
        engines: { node: ">=22" },
        dependencies: { "playwright-core": playwright.version },
        ...(commit ? { gitHead: commit } : {}),
      },
      null,
      2,
    ) + "\n",
  );
  log(`omnisynth CLI ${pkg.version} built at ${out} (${bundled.size} bundled packages)`);

  if (!tarball) return { out, version: pkg.version };

  // 4. Homebrew tarball: the same tree plus the production dependency, so
  // installing needs neither npm nor the network.
  const name = `omnisynth-cli-${pkg.version}`;
  mkdirSync(join(ROOT, ".tmp"), { recursive: true });
  const stageRoot = mkdtempSync(join(ROOT, ".tmp", "cli-tarball-"));
  const stage = join(stageRoot, name);
  mkdirSync(join(ROOT, "release"), { recursive: true });
  const file = join(ROOT, "release", `${name}.tar.gz`);
  try {
    cpSync(out, stage, { recursive: true });
    copyVendorTreeSafe(join(ROOT, "node_modules", "playwright-core"), join(stage, "node_modules", "playwright-core"));
    writeFileSync(
      join(stage, "THIRD_PARTY_NOTICES.txt"),
      collectCliNotices(new Map([...bundled, ["playwright-core", realpathSync(join(ROOT, "node_modules", "playwright-core"))]])),
    );
    // Keep archive order, timestamps, and ownership independent of the checkout.
    const entries = [];
    const collect = (dir, relative) => {
      entries.push(relative);
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const child = `${relative}/${entry.name}`;
        if (entry.isDirectory()) collect(join(dir, entry.name), child);
        else entries.push(child);
      }
    };
    collect(stage, name);
    entries.sort();
    for (const entry of entries) utimesSync(join(stageRoot, entry), 0, 0);
    const archiveOptions = process.platform === "darwin"
      ? ["--uid", "0", "--gid", "0", "--uname", "root", "--gname", "root", "-n", "--options", "gzip:!timestamp"]
      : ["--owner=0", "--group=0", "--numeric-owner", "--sort=name", "--no-recursion"];
    execFileSync("tar", ["-czf", file, ...archiveOptions, "-C", stageRoot, ...entries], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  } finally {
    rmSync(stageRoot, { recursive: true, force: true });
  }
  const sha256 = createHash("sha256").update(readFileSync(file)).digest("hex");
  log(`tarball ${file}\nsha256 ${sha256}`);
  return { out, version: pkg.version, tarball: file, sha256 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { out: { type: "string" }, tarball: { type: "boolean" } },
  });
  if (values.out === "") throw new Error("--out requires a path");
  await buildCli({ out: values.out ? resolve(values.out) : undefined, tarball: values.tarball });
}
