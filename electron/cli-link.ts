/**
 * "Install 'omnisynth' Command in PATH…": choose where to symlink the app's
 * bundled launcher (Contents/Resources/bin/omnisynth). Pure filesystem logic,
 * no Electron, so it is unit-tested in cli/test/cli-link.test.ts.
 */
import { randomBytes } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";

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

/** Plan the link. Never replaces a regular file or a Homebrew-managed link. Returns null when no directory works. */
export function planCliLink(launcher: string, opts: { home: string; path: string; dirs?: string[] }): CliLinkPlan | null {
  const dirs = opts.dirs ?? ["/usr/local/bin", join(opts.home, ".local", "bin")];
  const pathDirs = opts.path.split(":").filter(Boolean);
  const skipped: string[] = [];
  for (const [i, dir] of dirs.entries()) {
    const last = i === dirs.length - 1;
    // The per-user fallback may be created; system directories must already exist.
    if (!existsSync(dir) && !last) {
      skipped.push(`${dir}: does not exist`);
      continue;
    }
    if (existsSync(dir)) {
      let isDir = false;
      try {
        isDir = statSync(dir).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir) {
        skipped.push(`${dir}: not a directory`);
        continue;
      }
      if (!writable(dir)) {
        skipped.push(`${dir}: not writable`);
        continue;
      }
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
  mkdirSync(plan.dir, { recursive: true });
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
