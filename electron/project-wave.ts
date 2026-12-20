import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { app, dialog, type BrowserWindow } from "electron";
import { writeOutputFileAtomic } from "../cli/fs-safe";
import { sanitizeSuggestedFilename } from "./ipc-guard";

let rendering = false;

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
    if (answer.response !== 1) return false;
    const dest = await dialog.showSaveDialog(parent, {
      defaultPath: sanitizeSuggestedFilename(song.name, "Song").slice(0, 80) + ".omnisynth.wav",
      filters: [{ name: "OmniSynth project WAV", extensions: ["wav"] }],
    });
    if (dest.canceled || !dest.filePath) return false;
    const dir = await mkdtemp(join(app.getPath("temp"), "omnisynth-wave-"));
    try {
      const input = join(dir, "song.omnisynth.json");
      const output = join(dir, "song.wav");
      await writeFile(input, json, { mode: 0o600 });
      const args = ["render", input, "--engine", useCode ? "strudel" : "tone", "--out", output,
        "--embed-project", "--offline", "--normalize", "-16", "--seed", "11"];
      if (useCode) args.push("--cycles", String(cycles));
      const env: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", HOME: app.getPath("home"), TMPDIR: app.getPath("temp") };
      args.forEach((arg, i) => { env["OMNISYNTH_CLI_ARG_" + i] = arg; });
      env.OMNISYNTH_CLI_ARGC = String(args.length);
      try {
        await promisify(execFile)(process.execPath, [...(app.isPackaged ? [] : [app.getAppPath()]), "--omnisynth-cli"],
          { env, cwd: dir, timeout: 900000, maxBuffer: 4 * 1024 * 1024 });
      } catch {
        throw Error("Offline render failed. Check the selected engine and local sounds, or try fewer cycles.");
      }
      writeOutputFileAtomic(dest.filePath, await readFile(output), { mode: 0o600 });
      return true;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } finally {
    rendering = false;
  }
}
