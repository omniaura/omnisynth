/**
 * Safe atomic file writes for CLI output artifacts.
 * Refuses to follow or overwrite symbolic links and non-regular files (directories,
 * FIFOs, device nodes), preserves existing target permissions when overwriting, and
 * enforces no-symlink containment when `baseDir` is provided.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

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

function assertInsideBaseDir(absTarget: string, baseDir: string, displayPath: string): void {
  const absBase = resolve(baseDir);
  const rel = relative(absBase, absTarget);
  if (!rel || rel === "." || rel.startsWith("..") || rel.includes(`..${sep}`) || resolve(absBase, rel) !== absTarget) {
    throw new Error(`refusing to write outside base directory: ${displayPath}`);
  }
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
  opts: { mode?: number; baseDir?: string } = {},
): void {
  const abs = resolve(targetPath);
  const parent = dirname(abs);
  if (opts.baseDir !== undefined) {
    assertInsideBaseDir(abs, opts.baseDir, targetPath);
  }
  mkdirSync(parent, { recursive: true });
  if (opts.baseDir !== undefined) {
    const realBase = realpathSync(resolve(opts.baseDir));
    const realParent = realpathSync(parent);
    const fold = process.platform === "win32" || process.platform === "darwin";
    const normBase = fold ? realBase.toLowerCase() : realBase;
    const normParent = fold ? realParent.toLowerCase() : realParent;
    const prefix = normBase.endsWith(sep) ? normBase : `${normBase}${sep}`;
    if (normParent !== normBase && !normParent.startsWith(prefix)) {
      throw new Error(`refusing to write outside base directory: ${targetPath}`);
    }
  }
  const existingMode = assertNotSymlinkOrSpecial(abs, targetPath);
  const targetMode = opts.mode ?? existingMode;
  const tmp = `${abs}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    if (targetMode !== undefined) {
      writeFileSync(tmp, data, { flag: "wx", mode: 0o600 });
      chmodSync(tmp, targetMode);
    } else {
      writeFileSync(tmp, data, { flag: "wx" });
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
