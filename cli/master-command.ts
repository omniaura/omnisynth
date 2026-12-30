/** `omnisynth master` for song files, and for any audio when it comes with a request. */
import { closeSync, constants, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import { describeMaster, engineerMessages, LIMITS, masterParts, parseMaster, readEngineer, readWords, type MasterPart, type MasterSettings } from "../shared/mastering.ts";
import { EXPORT_RATE, MAX_EXPORT_VOICES } from "../shared/audio-track.ts";
import { sanitizeCliText } from "../shared/sanitize.ts";
import { decodeAudioFile, decodedPcmBytes, maxDecodedBytes } from "./analyze.ts";
import { ArgError } from "./args.ts";
import { writeOutputFileAtomic } from "./fs-safe.ts";
import { loadInput } from "./render.ts";
import { finishMix, masterSong, type SongMasterReport, type Voice } from "./song-master.ts";
import { encodeWav, type BitDepth } from "./wav.ts";

/** Any of these on finished audio means: master it from a request. */
export const MASTER_REQUEST_FLAGS = ["prompt", "settings", "plan", "model"] as const;
/** Only a song file has these. Audio is sent the same way to be told so. */
export const MASTER_SONG_FLAGS = ["voice", "before", "seconds", "fade-out", "save-settings"] as const;
/** The measured chain's own switches, which a request replaces. */
export const MASTER_CHAIN_FLAGS = ["target", "ceiling", "mono-below", "exciter", "preserve-dynamics", "loudness-first", "stems-in", "stems-out", "bpm", "cps", "meter", "no-check"] as const;

export const isSongFile = (file: string): boolean => [".omnisynth", ".json"].includes(extname(file).toLowerCase());

export interface SongMasterResult {
  ok: true;
  input: string;
  out?: string;
  before?: string;
  settings: MasterSettings;
  /** The settings in plain words. */
  plan: string[];
  parts: MasterPart[];
  /** Words in the request that were not understood and changed nothing. */
  missed: string[];
  reply?: string;
  savedTo?: string;
  report?: SongMasterReport;
}

const MAX_SETTINGS_BYTES = 256 * 1024;

function readSettings(value: string): MasterSettings {
  let text = value;
  if (value.trim().startsWith("{")) {
    if (Buffer.byteLength(value, "utf8") > MAX_SETTINGS_BYTES) throw new ArgError("--settings JSON is too large");
  } else {
    const file = resolve(value);
    let fd: number;
    try {
      fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    } catch {
      throw new ArgError(`--settings expects JSON or a file: ${value}`);
    }
    try {
      const st = fstatSync(fd);
      if (!st.isFile()) throw new ArgError(`--settings expects JSON or a file: ${value}`);
      if (st.size > MAX_SETTINGS_BYTES) throw new ArgError("--settings file is too large");
      const chunks: Buffer[] = [];
      let total = 0;
      const buf = Buffer.allocUnsafe(65536);
      for (;;) {
        const n = readSync(fd, buf, 0, buf.length, null);
        if (n === 0) break;
        total += n;
        if (total > MAX_SETTINGS_BYTES) throw new ArgError("--settings file is too large");
        chunks.push(Buffer.from(buf.subarray(0, n)));
      }
      text = Buffer.concat(chunks, total).toString("utf8");
    } finally {
      closeSync(fd);
    }
  }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (error) { throw new ArgError(`--settings is not valid JSON: ${(error as Error).message}`); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ArgError("--settings expects a JSON object");
  return parseMaster(raw);
}

function splitVoiceSpec(value: string): { name?: string; file: string } {
  const bare = resolve(value);
  if (existsSync(bare)) return { file: bare };
  // Scan `=` left-to-right so paths containing `=` (e.g. `Lead=/dir/a=b/voice-0.wav`) still match the real file.
  let firstEq = -1;
  for (let pos = value.indexOf("="); pos >= 0; pos = value.indexOf("=", pos + 1)) {
    if (firstEq < 0) firstEq = pos;
    const candidate = resolve(value.slice(pos + 1));
    if (existsSync(candidate)) return { name: value.slice(0, pos), file: candidate };
  }
  if (firstEq >= 0) return { name: value.slice(0, firstEq), file: resolve(value.slice(firstEq + 1)) };
  return { file: bare };
}

function readVoice(value: string, maxBytes: number): { voice: Voice; bytes: number } {
  const spec = splitVoiceSpec(value);
  const { file } = spec;
  if (!existsSync(file)) throw new ArgError(`no such recording: ${value}`);
  const { channels, sampleRate } = decodeAudioFile(file, { mode: "normalize", maxBytes });
  if (sampleRate !== EXPORT_RATE) throw new ArgError(`${basename(file)} is ${sampleRate} Hz. Recordings need to be ${EXPORT_RATE} Hz, for example: ffmpeg -i in.wav -ar ${EXPORT_RATE} out.wav`);
  const cleanName = (spec.name ?? basename(file, extname(file))).trim().slice(0, 120) || basename(file, extname(file)).slice(0, 120) || "Voice";
  return { voice: { name: cleanName, channels }, bytes: decodedPcmBytes(channels) };
}

async function understand(prompts: string[], from: MasterSettings, parts: MasterPart[], model: string | undefined, log: (message: string) => void) {
  let settings = from;
  const missed: string[] = [];
  let reply: string | undefined;
  for (const prompt of prompts) {
    if (model) {
      const { chat, resolveRouterCredential } = await import("./ditto.ts");
      const credential = await resolveRouterCredential(log, model);
      const { message } = await chat(credential, { model, messages: engineerMessages(prompt, settings, parts), max_tokens: 4000 }, undefined, log);
      const text = typeof message.content === "string" ? message.content : ((message.content ?? []) as Array<{ type?: string; text?: string }>).map((part) => part.type === "text" ? part.text ?? "" : "").join("");
      const read = readEngineer(text, prompt, settings, parts);
      if (!read) throw new Error("the model did not answer with settings; try again, or leave out --model");
      ({ settings, reply } = read);
      continue;
    }
    const read = readWords(prompt, settings, parts);
    if (!read.heard.length) throw new ArgError(`could not read "${prompt}". Say what to change and how, for example "vocals louder", "drums snappier and brighter", "warmer overall", or pass --settings`);
    settings = read.settings;
    missed.push(...read.missed);
  }
  return { settings, missed, reply };
}

export async function runSongMaster(o: {
  file: string; out?: string; prompts: string[]; settings?: string; model?: string; plan: boolean; saveSettings: boolean; voices: string[]; before?: string;
  seconds?: number; fade?: number; bitDepth?: number; lufs?: number; offline: boolean; log: (message: string) => void;
}): Promise<SongMasterResult> {
  const { file, log } = o;
  const songFile = isSongFile(file);
  if (!o.out && !o.plan) throw new ArgError("--out is required (or --plan to see the settings only)");
  const bitDepth = o.bitDepth ?? 24;
  if (![16, 24, 32].includes(bitDepth)) throw new ArgError("--bit-depth must be 16, 24 or 32");
  if (o.fade !== undefined && !(o.fade >= 0 && o.fade <= 30)) throw new ArgError("--fade-out must be between 0 and 30");
  if (o.model && o.offline) throw new ArgError("--model needs the network; leave out --offline");
  if (!songFile) for (const [name, given] of [["voice", o.voices.length], ["before", o.before], ["seconds", o.seconds], ["fade-out", o.fade], ["save-settings", o.saveSettings]] as const) if (given) throw new ArgError(`--${name} needs a song file`);

  if (o.lufs !== undefined && !(o.lufs >= LIMITS.lufs[0] && o.lufs <= LIMITS.lufs[1])) throw new ArgError(`--lufs must be between ${LIMITS.lufs.join(" and ")} here`);
  if (o.voices.length > MAX_EXPORT_VOICES) throw new ArgError(`too many --voice recordings (max ${MAX_EXPORT_VOICES})`);
  let source = "";
  const input = songFile ? loadInput(file, undefined, ({ text }) => { source = text; }) : undefined;
  if (input && input.kind !== "tone") throw new ArgError("songs written in Strudel have no separate parts here. Render the song first, then master the WAV: omnisynth render song.omnisynth --out mix.wav");
  const song = input?.kind === "tone" ? input.song : undefined;
  const voices: Voice[] = [];
  if (!o.plan) {
    let remainingBytes = maxDecodedBytes();
    for (const rawVoice of o.voices) {
      const { voice, bytes } = readVoice(rawVoice, remainingBytes);
      remainingBytes = Math.max(0, remainingBytes - bytes);
      voices.push(voice);
    }
  }
  const parts = song ? masterParts(song, voices.length ? voices : (song.audioTracks ?? []).map(({ name }) => ({ name }))) : [];
  const start = o.settings !== undefined ? readSettings(o.settings) : parseMaster(song?.mastering);
  const { settings, missed, reply } = await understand(o.prompts, start, parts, o.model, log);
  if (o.lufs !== undefined) Object.assign(settings, parseMaster({ ...settings, lufs: o.lufs }));
  if (!song && settings.parts.length) throw new ArgError(`finished audio has no separate ${settings.parts.map((move) => move.part).join(" or ")} to change. Master the song file instead`);

  const result: SongMasterResult = { ok: true, input: file, settings, plan: describeMaster(settings, parts), parts, missed, ...(reply ? { reply } : {}) };
  const save = () => {
    if (!o.saveSettings) return;
    writeOutputFileAtomic(file, `${JSON.stringify({ ...JSON.parse(source), mastering: settings }, null, 2)}\n`);
    result.savedTo = file;
  };
  if (o.plan) { save(); return result; }

  if (song) {
    if (song.audioTracks?.some((track) => track.clips?.length) && !voices.length) log("this song has recordings, which live in the app. Add them with --voice, or export from the app");
    const made = await masterSong(song, { settings, voices, seconds: o.seconds, fade: o.fade, before: Boolean(o.before), offline: o.offline, log });
    writeOutputFileAtomic(resolve(o.out!), encodeWav(made.channels, made.sampleRate, bitDepth as BitDepth));
    if (made.before) {
      writeOutputFileAtomic(resolve(o.before!), encodeWav(made.before, made.sampleRate, bitDepth as BitDepth));
      result.before = resolve(o.before!);
    }
    result.report = made.report;
  } else {
    const audio = decodeAudioFile(file, { mode: "normalize" });
    log("mastering…");
    result.report = { ...finishMix(audio.channels, audio.sampleRate, settings), changes: result.plan };
    writeOutputFileAtomic(resolve(o.out!), encodeWav(audio.channels, audio.sampleRate, bitDepth as BitDepth));
  }
  result.out = resolve(o.out!);
  save();
  return result;
}

export function formatSongMaster(result: SongMasterResult): string {
  const clean = (text: string) => sanitizeCliText(text, 512);
  const { report } = result;
  const lines = report ? [`wrote ${clean(result.out!)}: ${report.lufs} LUFS, true peak ${report.truePeakDb} dBTP`] : ["nothing rendered (--plan)"];
  if (result.before) lines.push(`wrote ${clean(result.before)}: the same song unmastered, equally loud`);
  if (result.reply) lines.push(clean(result.reply));
  const changes = report?.changes ?? result.plan;
  lines.push(...(changes.length ? changes.map((line) => `  - ${clean(line)}`) : ["  - standard master"]));
  if (report?.vocalBalanceDb !== undefined) lines.push(`vocals against the music: ${report.vocalBalanceDb} dB`);
  for (const warning of report?.warnings ?? []) lines.push(`note: ${clean(warning)}`);
  for (const words of result.missed) lines.push(`not understood: "${clean(words)}"`);
  if (result.savedTo) lines.push(`settings saved in ${clean(result.savedTo)}`);
  return lines.join("\n");
}
