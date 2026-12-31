import { execFile, type ChildProcess } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { app, dialog, type BrowserWindow } from "electron";
import { resolveTrustedWindowsSystemRoot } from "../cli/env";
import {
  assertSafeOutputDirAnchor,
  createUniqueAnchoredSubdir,
  prepareSafeOutputDir,
  type SafeOutputDirAnchor,
  writeOutputFileAtomic,
} from "../cli/fs-safe";
import { normalizeForExport } from "../cli/master";
import { formatMixNotes, type MixNotes } from "../cli/mix-notes";
import type { MixCheckResult } from "../shared/ipc";
import {
  EXPORT_RATE,
  MAX_EXPORT_PARTS,
  MAX_EXPORT_SECONDS,
  MAX_EXPORT_VOICES,
  MAX_SONG_JSON_BYTES,
  MAX_TOTAL_SONG_JSON_BYTES,
  MAX_TOTAL_VOICE_SAMPLES,
  PLAY_DELAY_SECONDS,
} from "../shared/audio-track";
import type { SongMasterReport } from "../cli/song-master";
import type { MasteredSong } from "../shared/ipc";
import { parseMaster } from "../shared/mastering";
import { assertBoundedJsonValue } from "../shared/loops";
import { masterLatency } from "../shared/song-ending";
import { decodeWav, encodeWav } from "../cli/wav";
import {
  ensurePrivateDirNoFollow,
  readRegularFileBounded,
  resolveTrustedUserHome,
  sanitizeSuggestedFilename,
} from "./ipc-guard";

async function createPrivateWaveWorkDir(): Promise<string> {
  const base = join(app.getPath("userData"), "wave-exports");
  ensurePrivateDirNoFollow(base);
  const dir = await mkdtemp(join(base, "omnisynth-wave-"));
  if (process.platform !== "win32") await chmod(dir, 0o700);
  return dir;
}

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
  return activeChild !== null || activeTempDir !== null || heldMaster !== null;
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
  await dropMaster();
  const dir = activeTempDir;
  activeTempDir = null;
  if (dir) {
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* ignore */
    }
  }
}

/** The last master, kept until it is saved over, replaced or the app quits. */
let heldMaster: { dir: string; file: string } | null = null;

async function dropMaster(): Promise<void> {
  const held = heldMaster;
  heldMaster = null;
  if (held) await rm(held.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
}

/** Only what the system needs to start the renderer; nothing from the person's own environment. */
function rendererEnv(dir: string): NodeJS.ProcessEnv {
  if (process.platform !== "win32") {
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", HOME: resolveTrustedUserHome(), TMPDIR: dir };
    // Development on Linux only: a hidden window needs a display to open on. A packaged app never hands over the person's session.
    if (process.platform === "linux" && !app.isPackaged) for (const name of ["DISPLAY", "XAUTHORITY"]) if (process.env[name]) env[name] = process.env[name];
    return env;
  }
  const home = resolveTrustedUserHome();
  const root = resolveTrustedWindowsSystemRoot();
  return {
    SystemRoot: root, windir: root, SystemDrive: root.slice(0, 2), PATH: `${join(root, "System32")};${root}`,
    USERPROFILE: home, APPDATA: app.getPath("appData"), LOCALAPPDATA: join(home, "AppData", "Local"), TEMP: dir, TMP: dir,
  };
}

/** Render in a separate process with no access to the network or the person's environment. */
async function runRenderer(args: string[], dir: string, stopped: () => boolean, timeoutMs = MAX_RENDER_STEP_MS, limitMs = MAX_RENDER_STEP_MS): Promise<string> {
  if (!(timeoutMs > 0)) throw Error("Export timed out.");
  const env = rendererEnv(dir);
  args.forEach((arg, i) => { env["OMNISYNTH_CLI_ARG_" + i] = arg; });
  env.OMNISYNTH_CLI_ARGC = String(args.length);
  return new Promise<string>((resolve, reject) => {
    if (stopped()) { reject(Error("Export cancelled.")); return; }
    const child = execFile(
      process.execPath,
      [...(app.isPackaged ? [] : [app.getAppPath()]), "--omnisynth-cli"],
      { env, cwd: dir, timeout: Math.max(1, Math.min(limitMs, Math.floor(timeoutMs))), maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (activeChild === child) activeChild = null;
        // The command line says nothing useful; the renderer's last word does.
        if (err) {
          const reason = String(stderr).split("\n").filter((line) => /^omnisynth: (?!rendering |page error: Render host)/.test(line)).at(-1)?.slice(11, 211).trim();
          reject(Error(reason || (err.killed ? "It took too long." : `The renderer stopped (${err.signal ?? err.code ?? "unknown"}).`)));
        }
        else resolve(String(stdout));
      },
    );
    activeChild = child;
  });
}

interface LossyReport { skippedVoices?: number; dropped?: Array<{ sound?: unknown }>; cache?: { failures?: unknown[] } }

/** An export with notes missing is not the song. Say which parts, rather than saving it. */
export function assertNothingLost(report: LossyReport, song: unknown): void {
  if (report.cache?.failures?.length) throw Error("Some sounds in this song could not be loaded, so they would be missing. Nothing was saved. Check your connection, then try again.");
  if (!report.skippedVoices) return;
  const tracks = (song as { tracks?: Array<{ id?: unknown; name?: unknown }> } | null)?.tracks;
  const names = (report.dropped ?? []).map(({ sound }) => {
    const track = Array.isArray(tracks) ? tracks.find((item) => item?.id === sound) : undefined;
    return String(track?.name ?? sound).slice(0, 40);
  });
  const shown = names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");
  throw Error(`This song is too big to export in one go: ${report.skippedVoices} notes would be missing${shown ? ` (${shown})` : ""}. Nothing was saved. Remove a reverb or a busy part, or shorten the song, then try again.`);
}

/** A mix with a silent part measures and sounds different, so it is not judged. */
export const soundsMissing = (report: LossyReport): boolean => !!(report.skippedVoices || report.dropped?.length || report.cache?.failures?.length);

const MAX_CHECK_SECONDS = 60;
const MAX_CHECK_MS = 60_000;
const MAX_SONG_TRACKS = 64;
const CLIP_SECONDS = 16;
/** The mix check in progress, so an export the artist asks for waits a moment instead of failing. */
let checking: Promise<unknown> = Promise.resolve();

function parseBoundedSongJson(json: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(json);
  assertBoundedJsonValue(parsed, MAX_SONG_JSON_BYTES);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw Error("Expected a version 3 project.");
  }
  return parsed as Record<string, unknown>;
}

/**
 * Render part of the song where nobody hears it and say how the mix measures.
 * Nothing is written outside a private folder that is removed again.
 */
export async function checkMix(parent: BrowserWindow, raw: unknown): Promise<MixCheckResult> {
  const { song, engine, seconds } = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (typeof song !== "string" || Buffer.byteLength(song) > MAX_SONG_JSON_BYTES) throw Error("Expected a project up to 16 MiB.");
  if (engine !== "tone" && engine !== "strudel") throw Error("Choose tone or strudel.");
  if (typeof seconds !== "number" || !(seconds >= 1) || seconds > MAX_CHECK_SECONDS) throw Error(`Check 1–${MAX_CHECK_SECONDS} seconds.`);
  const parsed = parseBoundedSongJson(song) as { version?: unknown; tracks?: unknown };
  if (parsed?.version !== 3 || !Array.isArray(parsed.tracks)) throw Error("Expected a version 3 project.");
  if (parsed.tracks.length > MAX_SONG_TRACKS) throw Error(`Expected a project with at most ${MAX_SONG_TRACKS} tracks.`);
  if (rendering) throw Error("Another export is running.");
  rendering = true;
  const run = (async () => {
    // Without a folder there is nothing to clean up, but later exports must not stay blocked.
    const dir = await createPrivateWaveWorkDir().catch((error: unknown) => { rendering = false; throw error; });
    activeTempDir = dir;
    let aborted = false;
    const stopped = () => aborted || parent.isDestroyed();
    const onParentClosed = () => { aborted = true; void terminateChildAndWait(activeChild); };
    parent.once("closed", onParentClosed);
    activeAbort = () => { aborted = true; };
    try {
      const input = join(dir, "check.omnisynth.json"), output = join(dir, "check.wav");
      await writeFile(input, song, { mode: 0o600 });
      const report = JSON.parse(await runRenderer(["render", input, "--engine", engine, "--out", output, "--offline", "--seed", "11", "--bit-depth", "32",
        "--seconds", seconds.toFixed(3), "--mix-notes", "--json", "--quiet"], dir, stopped, MAX_CHECK_MS)) as LossyReport & { mixNotes?: MixNotes };
      if (!report.mixNotes) throw Error("The mix could not be measured.");
      if (soundsMissing(report)) throw Error("Some sounds in this song did not play, so the mix was not checked.");
      const { channels, sampleRate } = decodeWav(readRegularFileBounded(output, 256 * 1024 * 1024, { noFollow: true, noFollowAncestors: true }));
      return {
        notes: formatMixNotes(report.mixNotes),
        issues: report.mixNotes.issues.length,
        lufs: report.mixNotes.lufs,
        clip: Buffer.from(encodeWav([loudestStretch(channels, sampleRate, CLIP_SECONDS)], sampleRate, 16)).toString("base64"),
      };
    } finally {
      parent.removeListener("closed", onParentClosed);
      activeAbort = null;
      const leftover = activeChild;
      activeChild = null;
      await terminateChildAndWait(leftover);
      if (activeTempDir === dir) activeTempDir = null;
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      rendering = false;
    }
  })();
  checking = run.catch(() => undefined);
  return run;
}

/** The loudest `seconds` of the mix in mono, brought up to a level a listening model expects. */
export function loudestStretch(channels: Float32Array[], sampleRate: number, seconds: number): Float32Array {
  const left = channels[0], right = channels[1] ?? channels[0];
  const mono = Float32Array.from(left, (value, i) => (value + right[i]) / 2);
  const size = Math.min(mono.length, Math.round(seconds * sampleRate));
  let from = 0, best = -1;
  for (let start = 0; start + size <= mono.length; start += sampleRate) {
    let energy = 0;
    for (let i = start; i < start + size; i += 7) energy += mono[i] ** 2;
    if (energy > best) { best = energy; from = start; }
  }
  const clip = mono.slice(from, from + size);
  let peak = 0;
  for (const value of clip) peak = Math.max(peak, Math.abs(value));
  if (peak > 0) for (let i = 0; i < clip.length; i++) clip[i] *= 0.9 / peak;
  return clip;
}

/**
 * Separate files for another DAW, with the mix for reference. The beat is rendered by
 * the same engine that plays it; recorded voices arrive already placed on the
 * song's timeline and are added to it here.
 */
export async function exportSong(parent: BrowserWindow, request: SongExport): Promise<string | null> {
  await checking;
  if (rendering) throw Error("Another export is running.");
  rendering = true;
  try {
    const name = sanitizeSuggestedFilename(request.name, "Song", 80);
    const chosen = (await dialog.showOpenDialog(parent, { properties: ["openDirectory", "createDirectory"], buttonLabel: "Export here", message: "Choose where to put the folder of stems and MIDI" })).filePaths[0];
    if (!chosen || parent.isDestroyed()) return null;
    const chosenAnchor = prepareSafeOutputDir(chosen, "export folder");
    const dir = await createPrivateWaveWorkDir();
    activeTempDir = dir;
    let aborted = false;
    const stopped = () => aborted || parent.isDestroyed();
    const onParentClosed = () => { aborted = true; void terminateChildAndWait(activeChild); };
    parent.once("closed", onParentClosed);
    activeAbort = () => { aborted = true; };
    let made: string | null = null;
    let madeAnchor: SafeOutputDirAnchor | null = null;
    try {
      const frames = Math.round(request.seconds * EXPORT_RATE);
      const deadline = Date.now() + MAX_TOTAL_EXPORT_MS;
      const render = async (song: { masterFx?: unknown }, id: number): Promise<Float32Array[]> => {
        const remainingMs = assertExportBudget(deadline);
        const input = join(dir, `part-${id}.omnisynth.json`), output = join(dir, `part-${id}.wav`);
        await writeFile(input, JSON.stringify(song), { mode: 0o600 });
        const report = JSON.parse(await runRenderer(["render", input, "--engine", "tone", "--out", output, "--offline", "--seed", "11", "--bit-depth", "32",
          "--sample-rate", String(EXPORT_RATE), "--start", (PLAY_DELAY_SECONDS + masterLatency(song)).toFixed(6), "--seconds", request.seconds.toFixed(4), "--json", "--quiet"], dir, stopped, remainingMs)) as LossyReport;
        assertNothingLost(report, song);
        assertExportBudget(deadline);
        const { channels } = decodeWav(readRegularFileBounded(output, 1024 * 1024 * 1024, { noFollow: true, noFollowAncestors: true }));
        await rm(output, { force: true });
        return fitAudioFrames(channels, frames, request.fade, deadline);
      };
      const beat = request.parts.length ? await render(request.song, 0) : fitAudioFrames([], frames, request.fade, deadline);
      assertExportBudget(deadline);
      const mix = beat.map((channel) => channel.slice());
      // Fold recorded voices into the mix one at a time so multi-voice exports do not materialize all Float32 buffers at once.
      for (const voice of request.voices) {
        const channels = fitAudioFrames([voice.left, voice.right], frames, request.fade, deadline);
        for (let side = 0; side < 2; side++) {
          for (let i = 0; i < frames; i++) {
            if ((i & 0x3ffff) === 0) assertExportBudget(deadline);
            mix[side][i] += channels[side][i];
          }
        }
      }
      assertExportBudget(deadline);
      normalizeForExport(mix, EXPORT_RATE, -14, -1);
      assertExportBudget(deadline);
      const created = createUniqueAnchoredSubdir(chosenAnchor, `${name} stems`, {
        parentLabel: "export folder",
        label: "stem export folder",
        mode: 0o700,
        maxAttempts: 99,
      });
      const folder = created.dir;
      const folderAnchor = created.anchor;
      made = folder;
      madeAnchor = folderAnchor;
      const used = new Set<string>();
      const place = (label: string, bytes: Uint8Array, extension: string) => {
        assertExportBudget(deadline);
        const base = sanitizeSuggestedFilename(label, "Part", 60);
        let file = base;
        for (let n = 2; used.has(`${file}.${extension}`.toLowerCase()); n++) file = `${base} ${n}`;
        used.add(`${file}.${extension}`.toLowerCase());
        writeOutputFileAtomic(join(folder, `${file}.${extension}`), bytes, {
          mode: 0o600,
          baseDir: folder,
          baseAnchor: folderAnchor,
        });
        assertExportBudget(deadline);
      };
      place("Full mix", encodeWav(mix, EXPORT_RATE, 24), "wav");
      place(name, request.midi, "mid");
      for (const voice of request.voices) {
        assertExportBudget(deadline);
        const fitted = fitAudioFrames([voice.left, voice.right], frames, request.fade, deadline);
        assertExportBudget(deadline);
        place(voice.name, encodeWav(fitted, EXPORT_RATE, 24), "wav");
      }
      for (const [index, part] of request.parts.entries()) {
        const channels = await render(part.song, index + 1);
        if (stopped()) return null;
        assertExportBudget(deadline);
        place(part.name, encodeWav(channels, EXPORT_RATE, 24), "wav");
      }
      made = null;
      madeAnchor = null;
      return folder;
    } catch (error) {
      if (stopped()) return null;
      throw Error(`Export failed. ${(error as Error).message.split("\n")[0].slice(0, 200)}`);
    } finally {
      parent.removeListener("closed", onParentClosed);
      activeAbort = null;
      const leftover = activeChild;
      activeChild = null;
      await terminateChildAndWait(leftover);
      if (activeTempDir === dir) activeTempDir = null;
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      // Only ever a folder this export created a moment ago — verify its directory identity before removing.
      if (made && madeAnchor) {
        try {
          assertSafeOutputDirAnchor(madeAnchor, "stem export folder");
          await rm(made, { recursive: true, force: true });
        } catch {
          /* folder was replaced or already removed; refuse to delete an unverified target */
        }
      }
    }
  } finally { rendering = false; }
}

/** Past this, only the master itself is sent back to listen to. */
const MAX_COMPARE_SECONDS = 6 * 60;

/**
 * Master the song where nobody hears it and hand it back to listen to. The
 * work happens in `omnisynth master`, the same command anyone can run, and
 * nothing is saved outside a private folder until the artist chooses where.
 */
export async function masterSongFile(parent: BrowserWindow, raw: unknown): Promise<MasteredSong | null> {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const request = parseSongExport({ ...value, kind: "mix", parts: [], midi: new Uint8Array() });
  const settings = parseMaster(value.settings);
  await checking;
  if (rendering) throw Error("Another export is running.");
  rendering = true;
  let aborted = false;
  const stopped = () => aborted || parent.isDestroyed();
  const onParentClosed = () => { aborted = true; void terminateChildAndWait(activeChild); };
  parent.once("closed", onParentClosed);
  activeAbort = () => { aborted = true; };
  let dir: string | null = null;
  let kept = false;
  try {
    dir = await createPrivateWaveWorkDir();
    activeTempDir = dir;
    const input = join(dir, "song.omnisynth.json"), wish = join(dir, "settings.json"), output = join(dir, "master.wav"), plain = join(dir, "before.wav");
    await writeFile(input, JSON.stringify(request.song), { mode: 0o600 });
    await writeFile(wish, JSON.stringify(settings), { mode: 0o600 });
    const args = ["master", input, "--settings", wish, "--out", output, "--seconds", request.seconds.toFixed(9), "--fade-out", String(request.fade), "--offline", "--json", "--quiet"];
    const compare = value.before === true && request.seconds <= MAX_COMPARE_SECONDS;
    if (compare) args.push("--before", plain);
    for (const [index, voice] of request.voices.entries()) {
      const file = join(dir, `voice-${index}.wav`);
      const channels = [voice.left, voice.right].map((side) => Float32Array.from(side, (sample) => sample / 32768));
      await writeFile(file, encodeWav(channels, EXPORT_RATE, 32), { mode: 0o600 });
      args.push(`--voice=${voice.name}=${file}`);
    }
    const { report } = JSON.parse(await runRenderer(args, dir, stopped, MAX_TOTAL_EXPORT_MS, MAX_TOTAL_EXPORT_MS)) as { report: SongMasterReport };
    if (stopped()) return null;
    const read = (file: string) => new Uint8Array(readRegularFileBounded(file, 512 * 1024 * 1024, { noFollow: true, noFollowAncestors: true }));
    const made: MasteredSong = { audio: read(output), ...(compare ? { before: read(plain) } : {}), report };
    // Keep the new one before removing the old one, so a cancel in between never leaves the artist with neither.
    const previous = heldMaster;
    heldMaster = { dir, file: output };
    kept = true;
    if (previous) await rm(previous.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
    return made;
  } catch (error) {
    if (stopped()) return null;
    throw Error(`Mastering failed. ${(error as Error).message.split("\n")[0].slice(0, 300)}`);
  } finally {
    parent.removeListener("closed", onParentClosed);
    activeAbort = null;
    const leftover = activeChild;
    activeChild = null;
    await terminateChildAndWait(leftover);
    if (activeTempDir === dir) activeTempDir = null;
    if (dir && !kept) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rendering = false;
  }
}

/** Stop the master being made. The one before it stays. */
export async function cancelMaster(): Promise<void> {
  activeAbort?.();
  await terminateChildAndWait(activeChild);
}

/** Ask where to put the master that was just listened to. */
export async function saveMaster(parent: BrowserWindow, name: unknown): Promise<string | null> {
  const held = heldMaster;
  if (!held) throw Error("Master the song first.");
  const suggested = sanitizeSuggestedFilename(typeof name === "string" ? name : "", "Song", 80);
  const { filePath } = await dialog.showSaveDialog(parent, { defaultPath: `${suggested}.wav`, filters: [{ name: "WAV audio", extensions: ["wav"] }] });
  if (!filePath || parent.isDestroyed()) return null;
  if (heldMaster !== held) throw Error("A newer master is ready. Save that one instead.");
  const saveDir = dirname(filePath);
  const saveAnchor = prepareSafeOutputDir(saveDir, "save folder");
  writeOutputFileAtomic(filePath, readRegularFileBounded(held.file, 512 * 1024 * 1024, { noFollow: true, noFollowAncestors: true }), { mode: 0o600, baseDir: saveDir, baseAnchor: saveAnchor });
  return filePath;
}

const MAX_RENDER_STEP_MS = 15 * 60_000;
const MAX_TOTAL_EXPORT_MS = 20 * 60_000;

export { masterLatency };

export function assertExportBudget(deadline: number, now = Date.now()): number {
  const remainingMs = deadline - now;
  if (!(remainingMs > 0)) throw Error("Export timed out.");
  return remainingMs;
}

/** Exactly two channels of exactly `frames` samples, so every file starts and ends together, and without a click. */
export function fitAudioFrames(
  channels: ArrayLike<number>[],
  frames: number,
  seconds = 0.05,
  deadline?: number,
  now: () => number = Date.now,
): Float32Array[] {
  return [0, 1].map((side) => {
    if (deadline !== undefined) assertExportBudget(deadline, now());
    const out = new Float32Array(frames);
    const from = channels[side] ?? channels[0];
    if (from) {
      const scale = from instanceof Int16Array ? 1 / 32768 : 1;
      const limit = Math.min(frames, from.length);
      for (let i = 0; i < limit; i++) {
        if (deadline !== undefined && (i & 0x3ffff) === 0) assertExportBudget(deadline, now());
        out[i] = from[i] * scale;
      }
    }
    const fade = Math.min(Math.round(seconds * EXPORT_RATE), frames);
    for (let i = 1; i <= fade; i++) {
      if (deadline !== undefined && (i & 0x3ffff) === 0) assertExportBudget(deadline, now());
      out[frames - i] *= (i - 1) / fade;
    }
    return out;
  });
}

function isValidMidiHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 14 &&
    bytes[0] === 0x4d &&
    bytes[1] === 0x54 &&
    bytes[2] === 0x68 &&
    bytes[3] === 0x64 &&
    bytes[4] === 0 &&
    bytes[5] === 0 &&
    bytes[6] === 0 &&
    bytes[7] === 6
  );
}

export function parseSongExport(raw: unknown): SongExport {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  let totalSongJsonBytes = 0;
  const songOf = (song: unknown) => {
    if (typeof song !== "string") throw Error("Expected a project up to 16 MiB.");
    const bytes = Buffer.byteLength(song);
    if (bytes > MAX_SONG_JSON_BYTES) throw Error("Expected a project up to 16 MiB.");
    totalSongJsonBytes += bytes;
    if (totalSongJsonBytes > MAX_TOTAL_SONG_JSON_BYTES) throw Error("Total export project payload is too large.");
    const parsed = parseBoundedSongJson(song) as { version?: unknown; tracks?: unknown; masterFx?: unknown };
    if (parsed?.version !== 3 || !Array.isArray(parsed.tracks)) throw Error("Expected a version 3 project.");
    if (parsed.tracks.length > MAX_SONG_TRACKS) throw Error(`Expected a project with at most ${MAX_SONG_TRACKS} tracks.`);
    return parsed;
  };
  const seconds = Number(value.seconds);
  if (!(seconds > 0) || seconds > MAX_EXPORT_SECONDS) throw Error("Songs up to 15 minutes can be exported.");
  if (value.kind !== "mix" && value.kind !== "stems") throw Error("Choose a mix or stems.");
  const list = (items: unknown, max: number) => { if (!Array.isArray(items) || items.length > max) throw Error("Too many parts to export."); return items as Array<Record<string, unknown>>; };
  const label = (name: unknown) => typeof name === "string" ? name.slice(0, 120) : "Part";
  const limit = Math.ceil(seconds * EXPORT_RATE) + EXPORT_RATE;
  let totalVoiceSamples = 0;
  if (!(value.midi instanceof Uint8Array) || value.midi.length > MAX_SONG_JSON_BYTES) {
    throw Error("The MIDI file could not be read.");
  }
  if (value.kind === "stems" && !isValidMidiHeader(value.midi)) {
    throw Error("The MIDI file could not be read.");
  }
  if (value.kind === "mix" && value.midi.length > 0 && !isValidMidiHeader(value.midi)) {
    throw Error("The MIDI file could not be read.");
  }
  return {
    kind: value.kind, seconds, fade: Math.max(0.01, Math.min(5, Number(value.fade) || 0.05)), name: label(value.name), song: songOf(value.song),
    parts: list(value.parts, MAX_EXPORT_PARTS).map((part) => ({ name: label(part.name), song: songOf(part.song) })),
    voices: list(value.voices, MAX_EXPORT_VOICES).map((voice) => {
      if (!(voice.left instanceof Int16Array) || !(voice.right instanceof Int16Array) || voice.left.length > limit || voice.right.length > limit) throw Error("A recording could not be read.");
      totalVoiceSamples += voice.left.length + voice.right.length;
      if (totalVoiceSamples > MAX_TOTAL_VOICE_SAMPLES) throw Error("Recorded voices exceed the export size limit.");
      return { name: label(voice.name), left: voice.left, right: voice.right };
    }),
    midi: value.midi,
  };
}

interface SongExport {
  kind: "mix" | "stems"; seconds: number; fade: number; name: string; song: { masterFx?: unknown }; midi: Uint8Array;
  parts: Array<{ name: string; song: { masterFx?: unknown } }>;
  voices: Array<{ name: string; left: Int16Array; right: Int16Array }>;
}

/** Strip local-only recorded voice tracks and IndexedDB `take-*` references before embedding a project in an exported WAV. */
export function stripProjectWaveLocalTracks(json: string): string {
  const song: unknown = JSON.parse(json);
  assertBoundedJsonValue(song, MAX_SONG_JSON_BYTES);
  if (!song || typeof song !== "object" || Array.isArray(song) || !Object.hasOwn(song, "audioTracks")) {
    return json;
  }
  const { audioTracks: _recorded, ...portable } = song as Record<string, unknown>;
  return JSON.stringify(portable);
}

// Use the bundled renderer with fixed arguments. Neither project data nor the
// chosen destination belongs on a Chromium command line.
export async function exportProjectWave(parent: BrowserWindow, json: string, cycles: number) {
  await checking;
  if (rendering) throw Error("Another web export is running.");
  if (typeof json !== "string" || Buffer.byteLength(json) > 16 * 1024 * 1024) throw Error("Expected a project up to 16 MiB.");
  if (!Number.isInteger(cycles) || cycles < 1 || cycles > 256) throw Error("Choose 1–256 cycles.");
  const song = parseBoundedSongJson(json) as { version?: unknown; tracks?: unknown; name?: unknown; strudel?: { selected?: unknown } };
  if (song?.version !== 3 || !Array.isArray(song.tracks)) throw Error("Expected a version 3 project.");
  if (song.tracks.length > MAX_SONG_TRACKS) throw Error(`Expected a project with at most ${MAX_SONG_TRACKS} tracks.`);
  const portableJson = stripProjectWaveLocalTracks(json);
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
      defaultPath: sanitizeSuggestedFilename(song.name, "Song", 80) + ".omnisynth.wav",
      filters: [{ name: "OmniSynth project WAV", extensions: ["wav"] }],
    });
    if (dest.canceled || !dest.filePath || parent.isDestroyed()) return false;
    const destDir = dirname(dest.filePath);
    const destAnchor = prepareSafeOutputDir(destDir, "export folder");
    const dir = await createPrivateWaveWorkDir();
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
      await writeFile(input, portableJson, { mode: 0o600 });
      const args = ["render", input, "--engine", useCode ? "strudel" : "tone", "--out", output,
        "--embed-project", "--offline", "--normalize", "-16", "--seed", "11", "--json", "--quiet"];
      if (useCode) args.push("--cycles", String(cycles));
      let report: LossyReport;
      try {
        report = JSON.parse(await runRenderer(args, dir, () => aborted || parent.isDestroyed())) as LossyReport;
      } catch {
        if (aborted || parent.isDestroyed()) return false;
        throw Error("Offline render failed. Check the selected engine and local sounds, or try fewer cycles.");
      }
      if (aborted || parent.isDestroyed()) return false;
      if (!useCode) assertNothingLost(report, song);
      const wavBytes = readRegularFileBounded(output, 256 * 1024 * 1024, { noFollow: true, noFollowAncestors: true });
      writeOutputFileAtomic(dest.filePath, wavBytes, { mode: 0o600, baseDir: destDir, baseAnchor: destAnchor });
      return true;
    } finally {
      parent.removeListener("closed", onParentClosed);
      activeAbort = null;
      const leftover = activeChild;
      activeChild = null;
      await terminateChildAndWait(leftover);
      if (activeTempDir === dir) activeTempDir = null;
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  } finally {
    rendering = false;
  }
}
