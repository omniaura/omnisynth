import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

// Package the actual checkout and installed production closure. Never sweep a
// workspace, home directory, local profile or environment file into an archive.
export function prepareSource(destination, root = process.cwd()) {
  // Canonicalize so a checkout reached through a symlinked path (e.g. /tmp on
  // macOS) is not rejected wholesale by the no-symlink filter below.
  root = realpathSync(root);
  const source = join(destination, "source");
  mkdirSync(source, { recursive: true });
  const entries = ["src", "electron", "shared", "strudel", "vite.strudel.config.ts", "hydra", "vite.hydra.config.ts", "cli", "vite.cli-render.config.ts", "packaging", "docs", "scripts", "build", "assets", "public", ".github", "index.html",
    "LICENSE", "README.md", "third-party", "patches", "package.json", "bun.lock", "tsconfig.json",
    "tsconfig.node.json", "vite.config.ts", "electron-builder.json"];
  const excluded = new Set([".git", "node_modules", ".tmp", ".env", ".envrc", ".npmrc", ".yarnrc", ".yarnrc.yml", "bunfig.toml", ".bunfig.toml", ".pypirc", ".netrc", ".ds_store"]);
  const sensitiveExt = /\.(p8|p12|pfx|pk8|p7b|der|pem|key|mobileprovision|cer|crt|jks|keystore)$/i;
  const isExcludedName = (entryName) => {
    const lower = entryName.toLowerCase();
    return excluded.has(lower) || lower.startsWith(".env.") || lower.startsWith(".npmrc.") || lower.startsWith(".yarnrc.") || sensitiveExt.test(entryName);
  };
  const hasExcludedSegment = (relPath) => {
    if (!relPath || relPath === ".") return false;
    return relPath.split(/[\\/]/).some((seg) => seg !== "" && isExcludedName(seg));
  };
  // Symlinks are followed only while their target stays inside `boundary` (the
  // checkout, or the dependency's own directory); links that escape it, dangling
  // links and excluded names (including any ancestor segment of the link or target) are skipped.
  const name = (path) => path.split(/[\\/]/).at(-1);
  const copy = (from, to, boundary = from) => {
    const limit = realpathSync(boundary);
    const prefix = limit.endsWith(sep) ? limit : limit + sep;
    cpSync(from, to, { recursive: true, dereference: true,
      filter: (path) => {
        const base = name(path);
        try {
          const real = realpathSync(path);
          const target = name(real);
          const inBoundary = real === limit || real.startsWith(prefix);
          if (!inBoundary || (real !== path && path.startsWith(real + sep))) return false;
          if (isExcludedName(base) || isExcludedName(target)) return false;
          if (hasExcludedSegment(relative(limit, real))) return false;
          if (path === limit || path.startsWith(prefix)) {
            if (hasExcludedSegment(relative(limit, path))) return false;
          }
          return true;
        } catch { return false; }
      } });
  };
  for (const entry of entries) if (existsSync(join(root, entry))) copy(join(root, entry), join(source, entry), root);
  cpSync(join(root, "LICENSE"), join(destination, "LICENSE"));
  const rootPrefix = root.endsWith(sep) ? root : root + sep;
  const rootNodeModules = resolve(root, "node_modules");
  const realRootNodeModules = existsSync(rootNodeModules) ? realpathSync(rootNodeModules) : rootNodeModules;
  const rootNodeModulesPrefix = realRootNodeModules.endsWith(sep) ? realRootNodeModules : realRootNodeModules + sep;
  const resolvePackage = (name, from) => {
    // Reject dot-only or leading-dot package/scope segments (`.`, `..`, `@scope/..`, `@../pkg`)
    // so dependency names cannot traverse out of `node_modules/`.
    if (!/^(@[a-z0-9_-][a-z0-9_.-]*\/)?[a-z0-9_-][a-z0-9_.-]*$/i.test(name)) {
      throw new Error("Invalid package name in dependency closure");
    }
    let directory = resolve(from);
    while (directory === root || directory.startsWith(rootPrefix) || directory === dirname(realRootNodeModules) || directory.startsWith(rootNodeModulesPrefix)) {
      const nodeModulesDir = resolve(directory, "node_modules");
      const candidate = resolve(nodeModulesDir, name);
      if (!candidate.startsWith(nodeModulesDir + sep)) {
        throw new Error("Invalid package name in dependency closure");
      }
      if (existsSync(join(candidate, "package.json"))) {
        const resolved = realpathSync(candidate);
        if (!resolved.startsWith(rootNodeModulesPrefix)) {
          throw new Error("Refusing out-of-tree dependency target: " + name);
        }
        return resolved;
      }
      if (directory === root) return null;
      const parent = dirname(directory);
      if (parent === directory) return null;
      directory = parent;
    }
    return null;
  };
  const rootPackage = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (rootPackage.dependencies?.["@strudel/web"]) {
    const upstream = JSON.parse(readFileSync(join(root, "third-party/strudel-source.json"), "utf8"));
    if (rootPackage.dependencies["@strudel/web"] !== upstream.version) throw new Error("Update the preferred-form Strudel source pin with the package version.");
    if (!/^[0-9a-f]{40}$/.test(upstream.commit ?? "")) throw new Error("Invalid Strudel source commit pin.");
    if (!/^[0-9a-f]{64}$/.test(upstream.sha256 ?? "")) throw new Error("Invalid Strudel source sha256 pin.");
    const parsedUrl = URL.parse(upstream.url ?? "");
    if (!parsedUrl || parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password) {
      throw new Error("Invalid Strudel source URL pin (must be credential-free https://).");
    }
    const cache = join(root, ".tmp/upstream", "strudel-" + upstream.commit + ".tar.gz");
    mkdirSync(dirname(cache), { recursive: true });
    // A partial or corrupt earlier download must not count as a cache hit.
    const cached = existsSync(cache) ? createHash("sha256").update(readFileSync(cache)).digest("hex") : null;
    if (cached !== upstream.sha256) {
      const tmpCache = `${cache}.${process.pid}.${Date.now()}.tmp`;
      try {
        execFileSync(
          "curl",
          ["--fail", "--location", "--proto", "=https", "--proto-redir", "=https", "--max-filesize", "262144000", "--silent", "--show-error", "--max-time", "60", parsedUrl.href, "-o", tmpCache],
          { timeout: 65000, stdio: "inherit" },
        );
        const digest = createHash("sha256").update(readFileSync(tmpCache)).digest("hex");
        if (digest !== upstream.sha256) throw new Error("Preferred-form Strudel source checksum mismatch.");
        renameSync(tmpCache, cache);
      } catch (error) {
        rmSync(tmpCache, { force: true });
        throw error;
      }
    }
    const digest = createHash("sha256").update(readFileSync(cache)).digest("hex");
    if (digest !== upstream.sha256) throw new Error("Preferred-form Strudel source checksum mismatch.");
    mkdirSync(join(destination, "upstream"), { recursive: true });
    cpSync(cache, join(destination, "upstream/strudel-source.tar.gz"));
  }
  const optionalDependencies = rootPackage.optionalDependencies ?? {};
  const pending = Object.entries({ ...rootPackage.dependencies, ...optionalDependencies }).map(([name]) => ({
    name, from: root, optional: Object.hasOwn(optionalDependencies, name),
  }));
  const seen = new Set();
  const inventory = [];
  let notices = "OmniSynth third-party notices\nSee source/dependencies for installed production package source and notices.\n\n";
  while (pending.length) {
    const { name, from, optional } = pending.pop();
    const directory = resolvePackage(name, from);
    if (!directory) {
      if (optional) continue;
      throw new Error("Missing production dependency: " + name);
    }
    if (seen.has(directory)) continue;
    seen.add(directory);
    const pkg = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    const key = encodeURIComponent(pkg.name) + "@" + encodeURIComponent(pkg.version);
    copy(directory, join(source, "dependencies", key));
    inventory.push({ name: pkg.name, version: pkg.version, license: pkg.license ?? null, repository: pkg.repository ?? null });
    notices += "\n=== " + pkg.name + " " + pkg.version + " (" + JSON.stringify(pkg.license ?? "undeclared") + ") ===\n";
    const dirPrefix = directory.endsWith(sep) ? directory : directory + sep;
    for (const file of readdirSync(directory)) {
      if (/^(license|copying|notice|authors)([._-]|$)/i.test(file) && !isExcludedName(file)) {
        const entryPath = join(directory, file);
        let realEntry;
        try {
          realEntry = realpathSync(entryPath);
          if (
            !realEntry.startsWith(dirPrefix) ||
            !statSync(realEntry).isFile() ||
            isExcludedName(basename(realEntry)) ||
            hasExcludedSegment(relative(directory, realEntry))
          ) {
            continue;
          }
        } catch {
          continue;
        }
        try { notices += "\n--- " + file + " ---\n" + readFileSync(realEntry, "utf8") + "\n"; } catch (error) { throw new Error("Unreadable notice entry " + entryPath + ": " + error.message); }
      }
    }
    const requiredPeerDependencies = Object.fromEntries(Object.entries(pkg.peerDependencies ?? {}).filter(([name]) => !pkg.peerDependenciesMeta?.[name]?.optional));
    for (const dependency of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...requiredPeerDependencies })) {
      pending.push({ name: dependency, from: directory, optional: Boolean(pkg.optionalDependencies?.[dependency]) && !Object.hasOwn(requiredPeerDependencies, dependency) });
    }
  }
  notices += "\n=== T3 Code MIT notice (provider instance format) ===\n" + readFileSync(join(root, "third-party/t3code-MIT.txt"), "utf8");
  notices += "\n=== MIDI Gen original MIT notice ===\n" + readFileSync(join(root, "third-party/midi-gen-MIT.txt"), "utf8");
  writeFileSync(join(destination, "THIRD_PARTY_NOTICES.txt"), notices);
  writeFileSync(join(source, "dependency-inventory.json"), JSON.stringify(inventory.sort((a, b) => a.name.localeCompare(b.name)), null, 2));
  console.log("Retained source and notices for " + inventory.length + " installed production packages.");
  return inventory;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(decodeURIComponent(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")))) {
  prepareSource(resolve(process.argv[2] ?? ".tmp/source-bundle"));
}
