import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyCliLink, planCliLink } from "../../electron/cli-link.ts";

// Windows has no command links: the app adds its folder to the user PATH instead (see windows.test.ts).
const POSIX_LINKS = { skip: process.platform === "win32" };

function scratch(): { root: string; sys: string; home: string; launcher: string; done: () => void } {
  const root = mkdtempSync(join(tmpdir(), "omnisynth-link-"));
  const sys = join(root, "usr-local-bin");
  const home = join(root, "home");
  mkdirSync(sys);
  mkdirSync(home);
  const launcher = join(root, "OmniSynth.app", "Contents", "Resources", "bin", "omnisynth");
  return { root, sys, home, launcher, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("links into the first writable directory and reports PATH membership", POSIX_LINKS, () => {
  const s = scratch();
  try {
    const plan = planCliLink(s.launcher, { home: s.home, path: `/usr/bin:${s.sys}`, dirs: [s.sys, join(s.home, ".local", "bin")] })!;
    assert.equal(plan.target, join(s.sys, "omnisynth"));
    assert.equal(plan.action, "create");
    assert.equal(plan.onPath, true);
    applyCliLink(plan, s.launcher);
    assert.equal(readlinkSync(plan.target), s.launcher);
    const again = planCliLink(s.launcher, { home: s.home, path: s.sys, dirs: [s.sys] })!;
    assert.equal(again.action, "current");
  } finally {
    s.done();
  }
});

test("falls back to ~/.local/bin (created) when the system directory is not writable", { skip: process.platform === "win32" || process.getuid?.() === 0 }, () => {
  const s = scratch();
  try {
    chmodSync(s.sys, 0o555);
    const local = join(s.home, ".local", "bin");
    const plan = planCliLink(s.launcher, { home: s.home, path: "/usr/bin", dirs: [s.sys, local] })!;
    assert.equal(plan.dir, local);
    assert.equal(plan.onPath, false);
    assert.match(plan.skipped[0], /not writable/);
    applyCliLink(plan, s.launcher);
    assert.ok(lstatSync(join(local, "omnisynth")).isSymbolicLink());
  } finally {
    chmodSync(s.sys, 0o755);
    s.done();
  }
});

test("replaces an older app link but never a regular file or a Homebrew link", POSIX_LINKS, () => {
  const s = scratch();
  try {
    symlinkSync("/Applications/Old/OmniSynth.app/Contents/Resources/bin/omnisynth", join(s.sys, "omnisynth"));
    assert.equal(planCliLink(s.launcher, { home: s.home, path: "", dirs: [s.sys] })!.action, "replace");
    rmSync(join(s.sys, "omnisynth"));
    symlinkSync("../Cellar/omnisynth/0.2.0/bin/omnisynth", join(s.sys, "omnisynth"));
    assert.equal(planCliLink(s.launcher, { home: s.home, path: "", dirs: [s.sys] }), null);
    rmSync(join(s.sys, "omnisynth"));
    writeFileSync(join(s.sys, "omnisynth"), "#!/bin/sh\n");
    const local = join(s.home, ".local", "bin");
    const plan = planCliLink(s.launcher, { home: s.home, path: "", dirs: [s.sys, local] })!;
    assert.equal(plan.dir, local);
    assert.match(plan.skipped[0], /not a link/);
  } finally {
    s.done();
  }
});

test("a replace plan refuses a target that changed since it was planned", POSIX_LINKS, () => {
  const s = scratch();
  try {
    const target = join(s.sys, "omnisynth");
    symlinkSync("/Applications/Old/OmniSynth.app/Contents/Resources/bin/omnisynth", target);
    const plan = planCliLink(s.launcher, { home: s.home, path: "", dirs: [s.sys] })!;
    assert.equal(plan.action, "replace");
    // Homebrew links its own omnisynth before the user confirms.
    rmSync(target);
    symlinkSync("../Cellar/omnisynth/0.2.0/bin/omnisynth", target);
    assert.throws(() => applyCliLink(plan, s.launcher), /changed since the link was planned/);
    assert.equal(readlinkSync(target), "../Cellar/omnisynth/0.2.0/bin/omnisynth", "the Homebrew link is left alone");
    // Still an OmniSynth launcher: replaced atomically without leaving temp symlinks behind.
    rmSync(target);
    symlinkSync("/Applications/Other/OmniSynth.app/Contents/Resources/bin/omnisynth", target);
    applyCliLink(plan, s.launcher);
    assert.equal(readlinkSync(target), s.launcher);
    assert.deepEqual(readdirSync(s.sys), ["omnisynth"], "no stale temporary link files remain after atomic replace");
  } finally {
    s.done();
  }
});

test("skips a candidate bin path that is a regular file rather than a directory", () => {
  const s = scratch();
  try {
    const filePath = join(s.root, "not-a-dir");
    writeFileSync(filePath, "regular file");
    const fallback = join(s.home, ".local", "bin");
    const plan = planCliLink(s.launcher, { home: s.home, path: filePath, dirs: [filePath, fallback] })!;
    assert.equal(plan.dir, fallback);
    assert.match(plan.skipped[0], /not a directory/);
    assert.equal(planCliLink(s.launcher, { home: s.home, path: filePath, dirs: [filePath] }), null);
  } finally {
    s.done();
  }
});

test("skips and refuses symlinked, symlink-ancestor, or world-writable candidate bin directories", { skip: process.platform === "win32" }, () => {
  const s = scratch();
  try {
    const decoy = join(s.root, "decoy");
    mkdirSync(decoy);
    const symlinkBin = join(s.root, "symlink-bin");
    symlinkSync(decoy, symlinkBin);

    const worldWritableBin = join(s.root, "world-writable-bin");
    mkdirSync(worldWritableBin);
    chmodSync(worldWritableBin, 0o777);

    const symlinkHomeLocal = join(s.home, ".local");
    symlinkSync(decoy, symlinkHomeLocal);
    const symlinkAncestorBin = join(symlinkHomeLocal, "bin");

    const safeFallback = join(s.root, "safe-fallback");
    mkdirSync(safeFallback, { mode: 0o755 });

    const plan = planCliLink(s.launcher, {
      home: s.home,
      path: `${symlinkBin}:${worldWritableBin}:${symlinkAncestorBin}:${safeFallback}`,
      dirs: [symlinkBin, worldWritableBin, symlinkAncestorBin, safeFallback],
    })!;
    assert.equal(plan.dir, safeFallback);
    assert.match(plan.skipped[0], /symlink directory/);
    assert.match(plan.skipped[1], /world-writable/);
    assert.match(plan.skipped[2], /symlinked ancestor/);

    // applyCliLink also fails closed if a planned directory is tampered into a symlink or world-writable dir before apply.
    chmodSync(safeFallback, 0o777);
    assert.throws(() => applyCliLink(plan, s.launcher), /world-writable/);
    chmodSync(safeFallback, 0o755);

    const swapped = join(s.root, "swapped-bin");
    mkdirSync(swapped, { mode: 0o755 });
    const swapPlan = planCliLink(s.launcher, { home: s.home, path: swapped, dirs: [swapped] })!;
    rmSync(swapped, { recursive: true, force: true });
    symlinkSync(decoy, swapped);
    assert.throws(() => applyCliLink(swapPlan, s.launcher), /symlink directory/);
  } finally {
    s.done();
  }
});
