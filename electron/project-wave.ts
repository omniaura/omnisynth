import { execFile, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app, dialog, type BrowserWindow } from "electron";
import { writeOutputFileAtomic } from "../cli/fs-safe";
import { readRegularFileBounded, resolveTrustedUserHome, sanitizeSuggestedFilename } from "./ipc-guard";

let rendering = false;
let activeChild: ChildProcess | null = null;
let activeTempDir: string | null = null;
let activeAbort: (() => void) | null = null;

function terminateChildAndWait(child: ChildProcess | null, waitMs = 3000): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      clearTimeout(giveUpTimer);
      child.removeListener("exit", done);
      child.removeListener("close", done);
      resolve();
    };
    child.once("exit", done);
    child.once("close", done);
    try {
      child.kill("SIGTERM");
    } catch {
      done();
      return;
    }
    const killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          done();
        }
      }
    }, 1500);
    killTimer.unref?.();
    const giveUpTimer = setTimeout(done, waitMs);
    giveUpTimer.unref?.();
  });
}

export function hasActiveProjectWaveExport(): boolean {
  return activeChild !== null || activeTempDir !== null;
}

/** Abort any in-flight project WAV export, wait for the child to exit, and remove its temp directory. */
export async function cleanupProjectWaveExports(): Promise<void> {
  const abort = activeAbort;
  activeAbort = null;
  if (abort) {
    try {
      abort();
    } catch {
      /* ignore */
    }
  }
  const child = activeChild;
  activeChild = null;
  await terminateChildAndWait(child);
  const dir = activeTempDir;
  activeTempDir = null;
  if (dir) {
    try {
      await rm(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

// Use the bundled renderer with fixed arguments. Neither project data nor the
// chosen destination belongs on a Chromium command line.
export async function exportProjectWave(parent: BrowserWindow, json: string, cycles: number) {
  if (rendering) throw Error("Another web export is running.");
  if (typeof json !== "string" || Buffer.byteLength(json) > 16 * 1024 * 1024) throw Error("Expected a project up to 16 MiB.");
  if (!Number.isInteger(cycles) || cycles < 1 || cycles > 256) throw Error("Choose 1–256 cycles.");
  const song = JSON.parse(json);
  if (song?.version !== 3 || !Array.isArray(song.tracks)) throw Error("Expected a version 3 project.");
  const useCode = song.strudel?.selected === true;
  rendering = true;
  try {
    const answer = await dialog.showMessageBox(parent, {
      type: "warning", buttons: ["Cancel", "Export project WAV"], defaultId: 0, cancelId: 0,
      message: "Include the entire project in this WAV?",
      detail: (useCode ? "This runs the selected Strudel sketch offline. Only render code you trust. " : "") +
        "Anyone with the file can extract all tracks, muted parts, code and visuals. Review the source first. Nothing is uploaded.",
    });
    if (answer.response !== 1 || parent.isDestroyed()) return false;
    const dest = await dialog.showSaveDialog(parent, {
      defaultPath: sanitizeSuggestedFilename(song.name, "Song").slice(0, 80) + ".omnisynth.wav",
      filters: [{ name: "OmniSynth project WAV", extensions: ["wav"] }],
    });
    if (dest.canceled || !dest.filePath || parent.isDestroyed()) return false;
    const dir = await mkdtemp(join(app.getPath("temp"), "omnisynth-wave-"));
    activeTempDir = dir;
    let aborted = false;
    const onParentClosed = () => {
      aborted = true;
      void terminateChildAndWait(activeChild);
    };
    parent.once("closed", onParentClosed);
    activeAbort = () => {
      aborted = true;
    };
    try {
      const input = join(dir, "song.omnisynth.json");
      const output = join(dir, "song.wav");
      await writeFile(input, json, { mode: 0o600 });
      const args = ["render", input, "--engine", useCode ? "strudel" : "tone", "--out", output,
        "--embed-project", "--offline", "--normalize", "-16", "--seed", "11"];
      if (useCode) args.push("--cycles", String(cycles));
      const env: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", HOME: resolveTrustedUserHome(), TMPDIR: app.getPath("temp") };
      args.forEach((arg, i) => { env["OMNISYNTH_CLI_ARG_" + i] = arg; });
      env.OMNISYNTH_CLI_ARGC = String(args.length);
      try {
        await new Promise<void>((resolve, reject) => {
          if (aborted || parent.isDestroyed()) {
            aborted = true;
            reject(Error("Export cancelled."));
            return;
          }
          const child = execFile(
            process.execPath,
            [...(app.isPackaged ? [] : [app.getAppPath()]), "--omnisynth-cli"],
            { env, cwd: dir, timeout: 900000, maxBuffer: 4 * 1024 * 1024 },
            (err) => {
              if (activeChild === child) activeChild = null;
              if (err) reject(err);
              else resolve();
            },
          );
          activeChild = child;
        });
      } catch {
        if (aborted || parent.isDestroyed()) return false;
        throw Error("Offline render failed. Check the selected engine and local sounds, or try fewer cycles.");
      }
      if (aborted || parent.isDestroyed()) return false;
      const wavBytes = readRegularFileBounded(output, 256 * 1024 * 1024, { noFollow: true });
      writeOutputFileAtomic(dest.filePath, wavBytes, { mode: 0o600 });
      return true;
    } finally {
      parent.removeListener("closed", onParentClosed);
      activeAbort = null;
      const leftover = activeChild;
      activeChild = null;
      await terminateChildAndWait(leftover);
      if (activeTempDir === dir) activeTempDir = null;
      await rm(dir, { recursive: true, force: true });
    }
  } finally {
    rendering = false;
  }
}
