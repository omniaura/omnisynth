/**
 * "Install 'omnisynth' Command in PATH…": choose where to symlink the app's
 * bundled launcher (Contents/Resources/bin/omnisynth). Pure filesystem logic,
 * no Electron, so it is unit-tested in cli/test/cli-link.test.ts.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, lstatSync, mkdirSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { resolveTrustedWindowsSystemRoot, windowsSystemToolEnv } from "../cli/env.ts";

export interface CliLinkPlan {
  /** The symlink to create, e.g. /usr/local/bin/omnisynth. */
  target: string;
  dir: string;
  /** create: nothing there; replace: an older OmniSynth link; current: already points at this app. */
  action: "create" | "replace" | "current";
  /** `dir` is on the user's login-shell PATH. */
  onPath: boolean;
  /** Directories skipped and why (not writable, owned by Homebrew, a regular file…). */
  skipped: string[];
}

function writable(dir: string): boolean {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function checkExistingAncestors(dir: string): string | null {
  const abs = resolve(dir);
  const parts = abs.split(sep);
  let cur = abs.startsWith(sep) ? sep : parts[0] || "";
  for (let i = 1; i < parts.length - 1; i++) {
    const seg = parts[i];
    if (!seg) continue;
    cur = cur === sep ? `${sep}${seg}` : `${cur}${sep}${seg}`;
    if (process.platform === "darwin" && (cur === "/tmp" || cur === "/var" || cur === "/etc")) {
      continue;
    }
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(cur);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
      return "ancestor directory could not be inspected";
    }
    if (st.isSymbolicLink()) return "symlinked ancestor directory is not allowed";
    if (!st.isDirectory()) return "ancestor path is not a directory";
  }
  return null;
}

function checkLinkDirSafety(dir: string): { exists: boolean; unsafeReason?: string } {
  const ancestorErr = checkExistingAncestors(dir);
  if (ancestorErr) return { exists: false, unsafeReason: ancestorErr };
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { exists: false };
    return { exists: true, unsafeReason: "directory could not be inspected" };
  }
  if (st.isSymbolicLink()) return { exists: true, unsafeReason: "symlink directory is not allowed" };
  if (!st.isDirectory()) return { exists: true, unsafeReason: "not a directory" };
  if (process.platform !== "win32") {
    if ((st.mode & 0o002) !== 0) return { exists: true, unsafeReason: "directory is world-writable" };
    const isDarwinPrivilegedAdminGroup = process.platform === "darwin" && (st.gid === 0 || st.gid === 80);
    if ((st.mode & 0o020) !== 0 && !isDarwinPrivilegedAdminGroup) {
      return { exists: true, unsafeReason: "directory is group-writable" };
    }
    if (typeof process.getuid === "function") {
      const uid = process.getuid();
      if (st.uid !== 0 && st.uid !== uid) {
        return { exists: true, unsafeReason: "directory is not owned by you or root" };
      }
    }
  }
  return { exists: true };
}

/** Plan the link. Never replaces a regular file or a Homebrew-managed link. Returns null when no directory works. */
export function planCliLink(launcher: string, opts: { home: string; path: string; dirs?: string[] }): CliLinkPlan | null {
  const dirs = opts.dirs ?? ["/usr/local/bin", join(opts.home, ".local", "bin")];
  const pathDirs = opts.path.split(":").filter(Boolean);
  const skipped: string[] = [];
  for (const [i, dir] of dirs.entries()) {
    const last = i === dirs.length - 1;
    const dirCheck = checkLinkDirSafety(dir);
    if (dirCheck.unsafeReason) {
      skipped.push(`${dir}: ${dirCheck.unsafeReason}`);
      continue;
    }
    // The per-user fallback may be created; system directories must already exist.
    if (!dirCheck.exists && !last) {
      skipped.push(`${dir}: does not exist`);
      continue;
    }
    if (dirCheck.exists && !writable(dir)) {
      skipped.push(`${dir}: not writable`);
      continue;
    }
    const target = join(dir, "omnisynth");
    let action: CliLinkPlan["action"] = "create";
    let st: ReturnType<typeof lstatSync> | undefined;
    try {
      st = lstatSync(target);
    } catch {
      st = undefined;
    }
    if (st) {
      if (!st.isSymbolicLink()) {
        skipped.push(`${target}: a file that is not a link is already there`);
        continue;
      }
      const to = readlinkSync(target);
      if (to === launcher) action = "current";
      else if (/\/Cellar\/|\/homebrew\//i.test(to)) {
        skipped.push(`${target}: managed by Homebrew (${to})`);
        continue;
      } else if (/OmniSynth\.app\/Contents\/Resources\/bin\/omnisynth$/i.test(to)) action = "replace";
      else {
        skipped.push(`${target}: an unrelated link is already there`);
        continue;
      }
    }
    return { target, dir, action, onPath: pathDirs.includes(dir), skipped };
  }
  return null;
}

export function applyCliLink(plan: CliLinkPlan, launcher: string): void {
  if (plan.action === "current") return;
  const preCheck = checkLinkDirSafety(plan.dir);
  if (preCheck.unsafeReason) {
    throw new Error(`${plan.dir}: ${preCheck.unsafeReason}`);
  }
  mkdirSync(plan.dir, { recursive: true, mode: 0o755 });
  const postCheck = checkLinkDirSafety(plan.dir);
  if (!postCheck.exists || postCheck.unsafeReason) {
    throw new Error(`${plan.dir}: ${postCheck.unsafeReason ?? "not a safe directory"}`);
  }
  if (plan.action === "replace") {
    // Stage the replacement symlink in the same directory and swap atomically via rename(2)
    // so there is no window where the binary is absent and a failure never deletes the old link.
    const tmp = join(plan.dir, `.omnisynth.link.${process.pid}.${randomBytes(6).toString("hex")}`);
    symlinkSync(launcher, tmp);
    try {
      // The target may have changed since planning (e.g. Homebrew linked its own omnisynth):
      // only ever replace a link that still points at an OmniSynth app launcher.
      let to = "";
      try {
        if (lstatSync(plan.target).isSymbolicLink()) to = readlinkSync(plan.target);
      } catch {
        to = "";
      }
      if (!to || /\/Cellar\/|\/homebrew\//i.test(to) || !/OmniSynth\.app\/Contents\/Resources\/bin\/omnisynth$/i.test(to)) {
        throw new Error(`${plan.target} changed since the link was planned; not replacing it`);
      }
      renameSync(tmp, plan.target);
    } catch (err) {
      try {
        rmSync(tmp, { force: true });
      } catch {
        /* ignore cleanup errors */
      }
      throw err;
    }
    return;
  }
  symlinkSync(launcher, plan.target);
}

/**
 * Windows: put the folder with omnisynth.cmd on the user's PATH. Links there need
 * administrator rights, and PATH edits must keep unexpanded entries, so
 * resources/cli-path.ps1 (shared with the uninstaller) edits the registry value.
 */
export function addToWindowsPath(resources: string): Promise<"added" | "present"> {
  const systemRoot = resolveTrustedWindowsSystemRoot();
  const powershell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(resources, "cli-path.ps1"), "add", join(resources, "bin")];
  return new Promise((done, fail) => {
    execFile(powershell, args, { windowsHide: true, timeout: 30_000, env: windowsSystemToolEnv(process.env, systemRoot) }, (error, stdout, stderr) => {
      if (error) fail(new Error(stderr.trim().split(/\r?\n/)[0] || error.message));
      else done(stdout.trim() === "present" ? "present" : "added");
    });
  });
}
