/**
 * Safe atomic file writes for CLI output artifacts.
 * Refuses to follow or overwrite symbolic links and non-regular files (directories,
 * FIFOs, device nodes), writing to a unique sibling temp file (`O_EXCL`) before
 * atomically renaming into place.
 */
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

function assertNotSymlinkOrSpecial(targetPath: string, displayPath: string): void {
  let st: ReturnType<typeof lstatSync> | undefined;
  try {
    st = lstatSync(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return;
    throw err;
  }
  if (st.isSymbolicLink()) {
    throw new Error(`refusing to write through symbolic link: ${displayPath}`);
  }
  if (!st.isFile()) {
    throw new Error(`refusing to overwrite non-regular file: ${displayPath}`);
  }
}

export function writeOutputFileAtomic(
  targetPath: string,
  data: Uint8Array | string,
  opts: { mode?: number } = {},
): void {
  const abs = resolve(targetPath);
  const parent = dirname(abs);
  let current = parent;
  while (true) {
    try {
      if (lstatSync(current).isSymbolicLink()) {
        throw new Error(`refusing to write through symbolic link: ${targetPath}`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    }
    const next = dirname(current);
    if (next === current) break;
    current = next;
  }
  mkdirSync(parent, { recursive: true });
  assertNotSymlinkOrSpecial(abs, targetPath);
  const tmp = `${abs}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, data, { flag: "wx", ...(opts.mode !== undefined ? { mode: opts.mode } : {}) });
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
