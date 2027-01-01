/**
 * Safe atomic file writes for CLI output artifacts.
 * Refuses to follow or overwrite symbolic links and non-regular files (directories,
 * FIFOs, device nodes), preserves existing target permissions when overwriting, and
 * enforces no-symlink containment when `baseDir` is provided.
 */
import { randomBytes } from "node:crypto";
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const WINDOWS_RESERVED_LEAF_RE = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)(?:\.|$)/i;

export interface SafeOutputDirAnchor {
  absDir: string;
  realDir: string;
  dev: bigint;
  ino: bigint;
}

function canonicalPath(pathValue: string): string {
  const canonical = process.platform === "win32" && typeof realpathSync.native === "function"
    ? realpathSync.native
    : realpathSync;
  return canonical(pathValue);
}

function normalizeDirPath(pathValue: string): string {
  const fold = process.platform === "win32" || process.platform === "darwin";
  return fold ? pathValue.toLowerCase() : pathValue;
}

function statRealDirectory(dirPath: string, label: string): { dev: bigint; ino: bigint } {
  const hasPosixDirNoFollow =
    process.platform !== "win32" &&
    typeof constants.O_DIRECTORY === "number" &&
    typeof constants.O_NOFOLLOW === "number";
  if (hasPosixDirNoFollow) {
    let fd: number;
    try {
      fd = openSync(dirPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ELOOP" || code === "ENOTDIR") {
        throw new Error(`${label} must be a real directory, not a symlink or file: ${dirPath}`);
      }
      throw err;
    }
    try {
      const st = fstatSync(fd, { bigint: true });
      if (!st.isDirectory()) {
        throw new Error(`${label} must be a real directory, not a symlink or file: ${dirPath}`);
      }
      return { dev: st.dev, ino: st.ino };
    } finally {
      closeSync(fd);
    }
  }
  const st = lstatSync(dirPath, { bigint: true });
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`${label} must be a real directory, not a symlink or file: ${dirPath}`);
  }
  return { dev: st.dev, ino: st.ino };
}

/**
 * Create (if missing) and anchor an output directory so subsequent writes detect if the directory
 * is replaced by a symlink or another directory after validation.
 */
export function prepareSafeOutputDir(dirPath: string, label = "output directory"): SafeOutputDirAnchor {
  const absDir = resolve(dirPath);
  try {
    const st = lstatSync(absDir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`${label} must be a real directory, not a symlink or file: ${absDir}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
  }
  mkdirSync(absDir, { recursive: true });
  const { dev, ino } = statRealDirectory(absDir, label);
  const realDir = canonicalPath(absDir);
  const realStat = statRealDirectory(realDir, label);
  if (realStat.dev !== dev || realStat.ino !== ino) {
    throw new Error(`${label} changed during validation: ${absDir}`);
  }
  return { absDir, realDir, dev, ino };
}

/** Verify that a previously anchored output directory has not been replaced by a symlink or different directory. */
export function assertSafeOutputDirAnchor(anchor: SafeOutputDirAnchor, label = "output directory"): void {
  const absStat = statRealDirectory(anchor.absDir, label);
  if (absStat.dev !== anchor.dev || absStat.ino !== anchor.ino) {
    throw new Error(`${label} was replaced after validation: ${anchor.absDir}`);
  }
  const currentReal = canonicalPath(anchor.absDir);
  if (normalizeDirPath(currentReal) !== normalizeDirPath(anchor.realDir)) {
    throw new Error(`${label} was replaced after validation: ${anchor.absDir}`);
  }
  const realStat = statRealDirectory(anchor.realDir, label);
  if (realStat.dev !== anchor.dev || realStat.ino !== anchor.ino) {
    throw new Error(`${label} was replaced after validation: ${anchor.absDir}`);
  }
}

/**
 * Create a unique direct child directory inside a previously anchored output directory,
 * re-verifying the parent anchor before each `mkdir` attempt and confirming the created
 * child directory resolves directly inside the anchored parent.
 */
export function createUniqueAnchoredSubdir(
  parentAnchor: SafeOutputDirAnchor,
  baseName: string,
  opts: { parentLabel?: string; label?: string; mode?: number; maxAttempts?: number } = {},
): { dir: string; anchor: SafeOutputDirAnchor } {
  const parentLabel = opts.parentLabel ?? "output directory";
  const label = opts.label ?? "output subfolder";
  const mode = opts.mode ?? 0o700;
  const maxAttempts = opts.maxAttempts ?? 99;
  assertSafeOutputDirAnchor(parentAnchor, parentLabel);
  if (!baseName || baseName === "." || baseName === ".." || /[/\\]/.test(baseName)) {
    throw new Error(`refusing to create unsafe ${label} name: ${baseName}`);
  }
  let candidate = join(parentAnchor.realDir, baseName);
  for (let n = 2; ; n++) {
    assertSafeOutputDirAnchor(parentAnchor, parentLabel);
    try {
      mkdirSync(candidate, { mode });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || n > maxAttempts) throw error;
      candidate = join(parentAnchor.realDir, `${baseName} ${n}`);
    }
  }
  assertSafeOutputDirAnchor(parentAnchor, parentLabel);
  const anchor = prepareSafeOutputDir(candidate, label);
  if (normalizeDirPath(dirname(anchor.realDir)) !== normalizeDirPath(parentAnchor.realDir)) {
    throw new Error(`${label} escaped anchored ${parentLabel}: ${candidate}`);
  }
  return { dir: anchor.realDir, anchor };
}

function assertSafeWindowsPathSegments(absTarget: string, displayPath: string): void {
  if (/^\\\\[.?]\\/.test(absTarget)) {
    throw new Error(`refusing to write unsafe Windows device path: ${displayPath}`);
  }
  const leaf = basename(absTarget);
  if (!leaf || leaf.includes(":") || /[.\s]$/.test(leaf) || WINDOWS_RESERVED_LEAF_RE.test(leaf)) {
    throw new Error(`refusing to write unsafe Windows filename: ${displayPath}`);
  }
  const rest = /^[a-zA-Z]:[\\/]/.test(absTarget) ? absTarget.slice(2) : absTarget;
  for (const seg of rest.split(/[\\/]/)) {
    if (!seg) continue;
    if (seg.includes(":") || /[.\s]$/.test(seg) || WINDOWS_RESERVED_LEAF_RE.test(seg)) {
      throw new Error(`refusing to write unsafe Windows filename: ${displayPath}`);
    }
  }
}

function assertNotSymlinkOrSpecial(targetPath: string, displayPath: string): number | undefined {
  let st: ReturnType<typeof lstatSync> | undefined;
  try {
    st = lstatSync(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return undefined;
    throw err;
  }
  if (st.isSymbolicLink()) {
    throw new Error(`refusing to write through symbolic link: ${displayPath}`);
  }
  if (!st.isFile()) {
    throw new Error(`refusing to overwrite non-regular file: ${displayPath}`);
  }
  return st.mode & 0o777;
}

export function assertLexicalPathInsideBase(
  absTarget: string,
  baseDir: string,
  displayPath: string,
  pathApi: {
    relative: (from: string, to: string) => string;
    resolve: (...paths: string[]) => string;
    isAbsolute: (p: string) => boolean;
    sep: string;
  } = { relative, resolve, isAbsolute, sep },
): string {
  const absBase = pathApi.resolve(baseDir);
  const resolvedTarget = pathApi.resolve(absTarget);
  const rel = pathApi.relative(absBase, resolvedTarget);
  if (
    !rel ||
    rel === "." ||
    rel === ".." ||
    rel.startsWith(`..${pathApi.sep}`) ||
    pathApi.isAbsolute(rel) ||
    /^[a-zA-Z]:/.test(rel) ||
    rel.startsWith("\\\\") ||
    rel.startsWith("//")
  ) {
    throw new Error(`refusing to write outside base directory: ${displayPath}`);
  }
  const rejoined = pathApi.resolve(absBase, rel);
  const fold = pathApi.sep === "\\" || process.platform === "win32" || process.platform === "darwin";
  const normTarget = fold ? resolvedTarget.toLowerCase() : resolvedTarget;
  const normRejoined = fold ? rejoined.toLowerCase() : rejoined;
  const normBase = fold ? absBase.toLowerCase() : absBase;
  const prefix = normBase.endsWith(pathApi.sep) ? normBase : `${normBase}${pathApi.sep}`;
  if (normRejoined !== normTarget || !normTarget.startsWith(prefix)) {
    throw new Error(`refusing to write outside base directory: ${displayPath}`);
  }
  return rel;
}

function assertInsideBaseDir(absTarget: string, baseDir: string, displayPath: string): void {
  const absBase = resolve(baseDir);
  const rel = assertLexicalPathInsideBase(absTarget, absBase, displayPath);
  // Check every path component strictly below baseDir (without walking into OS-level
  // ancestors like /var -> /private/var or /tmp -> /private/tmp on macOS).
  const parts = rel.split(sep);
  let cur = absBase;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = resolve(cur, parts[i]);
    try {
      if (lstatSync(cur).isSymbolicLink()) {
        throw new Error(`refusing to write through symbolic link: ${displayPath}`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
      break;
    }
  }
}

export function writeOutputFileAtomic(
  targetPath: string,
  data: Uint8Array | string,
  opts: { mode?: number; baseDir?: string; baseAnchor?: SafeOutputDirAnchor; windowsSafety?: boolean } = {},
): void {
  const abs = resolve(targetPath);
  const parent = dirname(abs);
  if (opts.baseAnchor !== undefined) {
    assertSafeOutputDirAnchor(opts.baseAnchor);
    const normAbs = normalizeDirPath(abs);
    const normAnchorAbs = normalizeDirPath(opts.baseAnchor.absDir);
    const anchorAbsPrefix = normAnchorAbs.endsWith(sep) ? normAnchorAbs : `${normAnchorAbs}${sep}`;
    if (normAbs.startsWith(anchorAbsPrefix)) {
      assertInsideBaseDir(abs, opts.baseAnchor.absDir, targetPath);
    } else {
      assertInsideBaseDir(abs, opts.baseAnchor.realDir, targetPath);
    }
  }
  if (opts.baseDir !== undefined) {
    assertInsideBaseDir(abs, opts.baseDir, targetPath);
  }
  if (process.platform === "win32" || opts.windowsSafety) {
    assertSafeWindowsPathSegments(abs, targetPath);
  }
  mkdirSync(parent, { recursive: true });
  if (opts.baseAnchor !== undefined) {
    assertSafeOutputDirAnchor(opts.baseAnchor);
    const realParent = canonicalPath(parent);
    const normBase = normalizeDirPath(opts.baseAnchor.realDir);
    const normParent = normalizeDirPath(realParent);
    const prefix = normBase.endsWith(sep) ? normBase : `${normBase}${sep}`;
    if (normParent !== normBase && !normParent.startsWith(prefix)) {
      throw new Error(`refusing to write outside base directory: ${targetPath}`);
    }
  } else if (opts.baseDir !== undefined) {
    const realBase = canonicalPath(resolve(opts.baseDir));
    const realParent = canonicalPath(parent);
    const normBase = normalizeDirPath(realBase);
    const normParent = normalizeDirPath(realParent);
    const prefix = normBase.endsWith(sep) ? normBase : `${normBase}${sep}`;
    if (normParent !== normBase && !normParent.startsWith(prefix)) {
      throw new Error(`refusing to write outside base directory: ${targetPath}`);
    }
  }
  const existingMode = assertNotSymlinkOrSpecial(abs, targetPath);
  const targetMode = opts.mode ?? existingMode;
  const tmp = `${abs}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    if (opts.baseAnchor !== undefined) {
      assertSafeOutputDirAnchor(opts.baseAnchor);
    }
    const createFlags =
      constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);
    if (targetMode !== undefined) {
      const fd = openSync(tmp, createFlags, 0o600);
      try {
        writeFileSync(fd, data);
        fchmodSync(fd, targetMode);
      } finally {
        closeSync(fd);
      }
    } else {
      const fd = openSync(tmp, createFlags, 0o666);
      try {
        writeFileSync(fd, data);
      } finally {
        closeSync(fd);
      }
    }
    if (opts.baseAnchor !== undefined) {
      assertSafeOutputDirAnchor(opts.baseAnchor);
    }
    assertNotSymlinkOrSpecial(abs, targetPath);
    renameSync(tmp, abs);
  } catch (err) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* ignore temp cleanup error */
    }
    throw err;
  }
}
