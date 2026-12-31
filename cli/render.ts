/**
 * Input loading, `check` and `render` for the CLI. Strudel code renders via a
 * variant of upstream renderPatternAudio that returns PCM; .omnisynth.json
 * songs render with the real Tone engine on Tone's OfflineContext.
 */
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, rmSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { SongFile } from "../src/engine/engine.ts";
import { parseTuning, retuneSong, type TuningChange } from "../shared/tuning.ts";
import { registerLibraryPatches } from "../src/library/register.ts";
import { INSTRUMENT_PRESETS, SYNTH_TYPES } from "../src/engine/presets.ts";
import { fetchChannels, invokeRender, openRenderHost, type RenderHost } from "./browser.ts";
import { mixNotes, readPartLevels, type MixNotes, type PartLevel } from "./mix-notes.ts";
import { applyFades, clampFiniteSample, integratedLoudness, round, samplePeak, toDb } from "./dsp.ts";
import { isPackagedBundledCli } from "./env.ts";
import { writeOutputFileAtomic } from "./fs-safe.ts";
import { directiveBanks, renderUrlPolicy, resolveBanks } from "./samples.ts";
import { projectWave } from "./project-wave.ts";
import { encodeWav, type BitDepth } from "./wav.ts";
import { applyFx, directiveMix, hasOrbitFx, type MixConfig } from "./mixchain.ts";
import { readStudio } from "../shared/studio.ts";
import { sanitizeCliText } from "../shared/sanitize.ts";
import { monoBelow, normalizeForExport } from "./master.ts";

export { sanitizeCliText };

export const MAX_SONG_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_STRUDEL_FILE_BYTES = 1 * 1024 * 1024;
export const MAX_RENDER_SECONDS = 3600;
export const MAX_RENDER_TAIL_SECONDS = 120;
export const MAX_ORBIT_INDEX = 255;
export const MAX_RENDER_ORBITS = 64;
const MAX_RENDER_STEREO_BYTES = 1.5 * 1024 ** 3;
/** Maximum stereo float32 PCM held in host memory across mix + retained stems (OMNISYNTH_MAX_RENDER_STEREO_BYTES can tighten for tests; ignored in packaged CLI mode). */
export function maxRenderStereoBytes(): number {
  if (isPackagedBundledCli()) return MAX_RENDER_STEREO_BYTES;
  const v = Number(process.env.OMNISYNTH_MAX_RENDER_STEREO_BYTES);
  return Number.isFinite(v) && v > 0 ? Math.min(MAX_RENDER_STEREO_BYTES, v) : MAX_RENDER_STEREO_BYTES;
}
const MAX_ARRANGEMENT_SECTIONS = 256;
const MAX_SECTION_BARS = 256;
const MAX_SECTIONS = 64;
const MAX_TRACKS = 64;
const MAX_CUSTOM_PATCHES = 64;
const MAX_SONG_TOTAL_EFFECTS = 192;
const MAX_SONG_TOTAL_REVERBS = 16;
const MAX_SONG_TOTAL_REVERB_SECONDS = 96;
const MAX_SONG_TOTAL_WORKLETS = 64;
const MAX_SONG_TOTAL_SECTION_STEPS = 524_288;
const SONG_SUPPORTED_EFFECT_TYPES = new Set([
  "reverb",
  "delay",
  "feedbackdelay",
  "pingpong",
  "chorus",
  "distortion",
  "chebyshev",
  "saturation",
  "phaser",
  "tremolo",
  "vibrato",
  "bitcrusher",
  "autofilter",
  "autopanner",
  "autowah",
  "freeverb",
  "stereowidener",
  "pitchshift",
  "eq",
  "eq3",
  "compressor",
  "limiter",
  "gate",
  "filter",
  "gain",
]);

function countSongFxUsage(chain: unknown, synthType?: string): { effects: number; reverbs: number; reverbSeconds: number; worklets: number } {
  let effects = 0;
  let reverbs = 0;
  let reverbSeconds = 0;
  let worklets = synthType === "PluckSynth" ? 1 : 0;
  if (!Array.isArray(chain)) return { effects, reverbs, reverbSeconds, worklets };
  for (const item of chain.slice(0, 32)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const fx = item as Record<string, unknown>;
    if (typeof fx.type !== "string") continue;
    const type = fx.type.trim().toLowerCase();
    if (!SONG_SUPPORTED_EFFECT_TYPES.has(type)) continue;
    effects++;
    if (type === "reverb") {
      reverbs++;
      const decay = typeof fx.decay === "number" && Number.isFinite(fx.decay) ? Math.max(0.01, Math.min(30, fx.decay)) : 2.5;
      const preDelay = typeof fx.preDelay === "number" && Number.isFinite(fx.preDelay) ? Math.max(0, Math.min(2, fx.preDelay)) : 0.01;
      reverbSeconds += decay + preDelay;
    } else if (type === "freeverb") {
      worklets += 8;
    } else if (type === "bitcrusher") {
      worklets += 1;
    }
  }
  return { effects, reverbs, reverbSeconds, worklets };
}
const MIN_TONE_BPM = 40;
const MAX_TONE_BPM = 300;
const isValidToneBpm = (bpm: unknown): bpm is number => typeof bpm === "number" && Number.isFinite(bpm) && bpm >= MIN_TONE_BPM && bpm <= MAX_TONE_BPM;
const ALLOWED_SYNTH_TYPES = new Set<string>(SYNTH_TYPES);
registerLibraryPatches();
const BUILTIN_INSTRUMENT_SET = new Set(Object.keys(INSTRUMENT_PRESETS));
const UNSAFE_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);
const isSafeSongKey = (key: unknown): key is string =>
  typeof key === "string" && key.length > 0 && key.length <= 128 && !UNSAFE_KEYS.has(key);

export type LoadedInput =
  | { kind: "strudel"; code: string; source: string; projectCps?: number }
  | { kind: "tone"; song: SongFile; source: string };

type ProjectFile = SongFile & { strudel?: { code?: string; selected?: boolean; tempo?: { bpm: number; beats: number } } };

const MAX_CHORD_SYMBOLS = 256;
const MAX_STALE_MANIFEST_BYTES = 1024 * 1024;

export function readRegularFileBounded(file: string, maxBytes: number, opts: { noFollow?: boolean; label?: string } = {}): string {
  const label = opts.label ?? file;
  const flags =
    constants.O_RDONLY |
    (constants.O_NONBLOCK ?? 0) |
    (opts.noFollow && typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);
  let fd: number;
  try {
    fd = openSync(file, flags);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (opts.noFollow && (code === "ELOOP" || code === "EMLINK")) {
      throw new Error(`${label}: symbolic links are not allowed`);
    }
    if (code === "EISDIR") throw new Error(`${label}: not a regular file`);
    throw err;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${label}: not a regular file`);
    const limitLabel = `${Math.max(1, Math.round(maxBytes / (1024 * 1024)))} MiB`;
    if (st.size > maxBytes) throw new Error(`${label} exceeds maximum size of ${limitLabel}`);
    const chunks: Buffer[] = [];
    const buf = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes + 1));
    let total = 0;
    while (true) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) throw new Error(`${label} exceeds maximum size of ${limitLabel}`);
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return Buffer.concat(chunks, total).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

export function loadInput(file: string, engine?: "tone" | "strudel", capture?: (value: { text: string; json: boolean }) => void): LoadedInput {
  const ext = extname(file).toLowerCase();
  const isJson = ext === ".omnisynth" || ext === ".json" || file.endsWith(".omnisynth.json");
  const maxBytes = isJson ? MAX_SONG_FILE_BYTES : MAX_STRUDEL_FILE_BYTES;
  const text = readRegularFileBounded(file, maxBytes);
  capture?.({ text, json: isJson });
  if (isJson) {
    let song: ProjectFile;
    try {
      song = JSON.parse(text) as ProjectFile;
    } catch (error) {
      throw new Error(`${file}: invalid JSON (${(error as Error).message})`);
    }
    if (typeof song !== "object" || song === null || Array.isArray(song)) throw new Error(`${file}: not an OmniSynth song (top-level JSON value must be an object)`);
    const hasStrudel = typeof song.strudel?.code === "string" && song.strudel.code.trim().length > 0;
    const pick = engine ?? (hasStrudel && (song.strudel?.selected || !song.tracks?.length) ? "strudel" : "tone");
    if (pick === "strudel") {
      if (!hasStrudel) throw new Error(`${file} has no Strudel code (song.strudel.code); use --engine tone`);
      if (Buffer.byteLength(song.strudel!.code!, "utf8") > MAX_STRUDEL_FILE_BYTES) {
        throw new Error(`${file}: song.strudel.code exceeds maximum size of ${Math.round(MAX_STRUDEL_FILE_BYTES / (1024 * 1024))} MiB`);
      }
      const tempo = song.strudel?.tempo;
      const projectCps = tempo && typeof tempo.bpm === "number" && tempo.bpm >= 40 && tempo.bpm <= 300 &&
        typeof tempo.beats === "number" && tempo.beats >= 0.5 && tempo.beats <= 32
        ? tempo.bpm / (60 * tempo.beats) : undefined;
      return { kind: "strudel", code: song.strudel!.code!, source: file, projectCps };
    }
    if (!Array.isArray(song.tracks)) throw new Error(`${file} is not an OmniSynth song (no tracks array)`);
    return { kind: "tone", song, source: file };
  }
  if (engine === "tone") throw new Error("--engine tone needs an .omnisynth.json song");
  return { kind: "strudel", code: text, source: file };
}

/** Seconds per bar for a meter at a quarter-note bpm. */
export function secondsPerBar(bpm: number, meter: [number, number]): number {
  return (60 / bpm) * meter[0] * (4 / meter[1]);
}

/** Length of one pass through the arrangement (or `fallbackBars` of the song meter when there is none). */
export function songLength(song: SongFile, fallbackBars = 8): { seconds: number; bars: number; sections: Array<{ id: string; bars: number; meter: [number, number]; bpm: number; start: number; seconds: number }> } {
  const bpm = song.bpm ?? 120;
  if (!isValidToneBpm(bpm)) {
    throw new Error(`song.bpm must be between ${MIN_TONE_BPM} and ${MAX_TONE_BPM} (got ${sanitizeCliText(String(bpm), 64)})`);
  }
  const meter = song.timeSignature ?? [4, 4];
  const songMeterErr = meterError(meter, "song");
  if (songMeterErr) throw new Error(songMeterErr);
  if (!Number.isFinite(fallbackBars) || fallbackBars <= 0 || fallbackBars > MAX_SECTION_BARS) {
    throw new Error(`fallbackBars must be between 1 and ${MAX_SECTION_BARS}`);
  }
  if (song.sections != null && !Array.isArray(song.sections)) throw new Error("song.sections must be an array");
  if (song.arrangement != null && !Array.isArray(song.arrangement)) throw new Error("song.arrangement must be an array");
  const sectionList = song.sections ?? [];
  if (sectionList.length > MAX_SECTIONS) throw new Error(`song has too many sections (${sectionList.length} > ${MAX_SECTIONS})`);
  const byId = new Map<string, SongFile["sections"][number]>();
  for (const s of sectionList) {
    if (!s || typeof s !== "object" || Array.isArray(s) || typeof s.id !== "string" || !s.id) {
      throw new Error("song.sections entries must be objects with string id");
    }
    byId.set(s.id, s);
  }
  const arrangement = song.arrangement ?? [];
  if (arrangement.length > MAX_ARRANGEMENT_SECTIONS) throw new Error(`arrangement exceeds maximum of ${MAX_ARRANGEMENT_SECTIONS} entries`);
  const unknown = arrangement.filter((id) => !byId.has(id));
  if (unknown.length) {
    throw new Error(`arrangement references unknown section(s): ${unknown.slice(0, 16).map((id) => sanitizeCliText(String(id), 128)).join(", ")}`);
  }
  const order = arrangement;
  if (!order.length) {
    const seconds = fallbackBars * secondsPerBar(bpm, meter);
    if (!Number.isFinite(seconds) || seconds > MAX_RENDER_SECONDS) throw new Error(`song length exceeds maximum of ${MAX_RENDER_SECONDS} s`);
    return { seconds, bars: fallbackBars, sections: [] };
  }
  let t = 0;
  let bars = 0;
  const sections = order.map((id) => {
    const s = byId.get(id)!;
    const safeId = sanitizeCliText(id, 128);
    if (!Number.isInteger(s.bars) || s.bars < 1 || s.bars > MAX_SECTION_BARS) {
      throw new Error(`section "${safeId}" bars must be an integer between 1 and ${MAX_SECTION_BARS} (got ${JSON.stringify(s.bars)})`);
    }
    const m = s.timeSignature ?? meter;
    const secMeterErr = meterError(m, `section "${safeId}"`);
    if (secMeterErr) throw new Error(secMeterErr);
    const b = s.bpm ?? bpm;
    if (!isValidToneBpm(b)) {
      throw new Error(`section "${safeId}" bpm must be between ${MIN_TONE_BPM} and ${MAX_TONE_BPM} (got ${sanitizeCliText(String(b), 64)})`);
    }
    const seconds = s.bars * secondsPerBar(b, m);
    t += seconds;
    if (!Number.isFinite(t) || t > MAX_RENDER_SECONDS) throw new Error(`song length exceeds maximum of ${MAX_RENDER_SECONDS} s`);
    bars += s.bars;
    return { id: safeId, bars: s.bars, meter: m, bpm: b, start: round(t - seconds, 3), seconds: round(seconds, 3) };
  });
  return { seconds: t, bars, sections };
}

/** Override a song's tempo; section tempos scale by the same ratio so tempo changes are kept. */
export function withSongTempo(song: SongFile, bpm: number): SongFile {
  if (!isValidToneBpm(bpm)) {
    throw new Error(`bpm must be between ${MIN_TONE_BPM} and ${MAX_TONE_BPM} (got ${String(bpm)})`);
  }
  if (song.sections != null && !Array.isArray(song.sections)) {
    throw new Error("song.sections must be an array");
  }
  const baseBpm = typeof song.bpm === "number" && Number.isFinite(song.bpm) && song.bpm > 0 ? song.bpm : 120;
  const ratio = bpm / baseBpm;
  const sections = (song.sections ?? []).map((s) => {
    if (!s || typeof s !== "object" || Array.isArray(s)) throw new Error("song.sections entries must be objects");
    return s.bpm ? { ...s, bpm: Math.round(s.bpm * ratio * 1000) / 1000 } : s;
  });
  return { ...song, bpm, sections };
}

export function withSongMeter(song: SongFile, meter: [number, number]): SongFile {
  const err = meterError(meter, "song");
  if (err) throw new Error(err);
  return { ...song, timeSignature: meter };
}

/** Linear-time ordered match within a delimiter-free segment (prevents quadratic regex backtracking). */
function hasOrderedOnSegment(code: string, first: RegExp, second: RegExp, sep: RegExp): boolean {
  if (!first.test(code) || !second.test(code)) return false;
  const combined = new RegExp(`(${first.source})|(${second.source})|(${sep.source})`, "g");
  let seenFirst = false;
  for (const m of code.matchAll(combined)) {
    if (m[1] !== undefined) seenFirst = true;
    else if (m[2] !== undefined) {
      if (seenFirst) return true;
    } else {
      seenFirst = false;
    }
  }
  return false;
}

/** Static hints for mistakes that evaluate fine but play nothing. */
export function lintStrudel(code: string): string[] {
  const hints: string[] = [];
  if (/\.(pianoroll|punchcard|scope|spiral)\(/.test(code)) hints.push("visual functions are ignored when rendering");
  if (hasOrderedOnSegment(code, /note\(\s*(?:"[^"\n]*"|'[^'\n]*'|`[^`\n]*`)[^()\n]*\)/, /\.add\(\s*-?\d/, /[\n;]/)) {
    hints.push("note(…).add(12) does not transpose by semitones in Strudel; use .add(note(12)) or .transpose(12) (n(…).add(12) adds scale steps)");
  }
  if (hasOrderedOnSegment(code, /voicing\(\)|\.legato\(\s*[1-9]/, /\.mask\(/, /[\n;,]/)) {
    hints.push(".mask() only gates where events start: a whole-bar note that starts in an unmasked step plays for the whole bar. Cut long notes first with .struct(\"x*16\") or .segment(16), then .mask(…)");
  }
  if (hasOrderedOnSegment(code, /s\(\s*(?:"gm_[^"\n]*"|'gm_[^'\n]*'|`gm_[^`\n]*`)[^()\n]*\)/, /\.(?:shape|distort)\(/, /[\n;]/)) {
    hints.push("gm_* soundfont voices barely respond to .shape/.distort when rendered; for upper harmonics use the render mix chain on that orbit (// @mix {\"orbits\":{\"N\":{\"exciter\":{…}}}} or \"saturate\")");
  }
  if (/\.nudge\(/.test(code)) hints.push(".nudge() shifts samples only (superdough's sampler), not synths or soundfonts; use .late()/.early() with a number or stepwise pattern for timing");
  if (/\.(late|early)\(\s*(rand|perlin|sine|cosine|saw|square|tri|irand)\b/.test(code)) hints.push(".late/.early with a continuous signal (rand, perlin…) is sampled per query, not per note, so offline renders shift whole spans by one value; use a stepwise pattern such as .late(\"<0 0.01 0.005>\") for humanized timing");
  const quoted = QUOTED_STRING_METHOD.exec(code);
  if (quoted) hints.push(`${sanitizeCliText(quoted[0].trim(), 120)}…: double-quoted strings are mini-notation patterns in Strudel, not JS strings, so .${quoted[1]} fails at runtime ("pat.${quoted[1]} is not a function"). Use single quotes for plain strings in helpers (backticks are mini-notation too): 'a b'.${quoted[1]}(…)`);
  return hints;
}

/** "…".replaceAll(…) and friends: the Strudel transpiler turns double-quoted strings into patterns. */
const QUOTED_STRING_METHOD = /"[^"\n]*"\s*\.\s*(replaceAll|replace|split|padStart|padEnd|toUpperCase|toLowerCase|trim|startsWith|endsWith|includes|indexOf|charAt|charCodeAt|repeat|concat|localeCompare|match|matchAll|at|codePointAt|normalize)\s*\(/;

/** Explain errors whose cause is not obvious from the message. */
export function explainError(error: string, code: string): string {
  const m = /\.(\w+) is not a function/.exec(error);
  if (m && (QUOTED_STRING_METHOD.test(code) || /\b(replaceAll|replace|split|padStart|padEnd|toUpperCase|toLowerCase|trim|trimStart|trimEnd|startsWith|endsWith|includes|indexOf|lastIndexOf|charAt|charCodeAt|codePointAt|repeat|concat|localeCompare|match|matchAll|at|normalize|substring|toLocaleUpperCase|toLocaleLowerCase)\b/.test(m[1]))) {
    return `${error}. Hint: in Strudel, a double-quoted "…" (or backtick) string is mini-notation (a Pattern), so string methods such as .${m[1]} do not exist on it. Write plain JS strings in single quotes ('a b'.${m[1]}(…)); backticks are mini-notation too.`;
  }
  return error;
}

/** Chord symbols written in chord("...") literals or in string constants passed to chord(name). */
export function chordSymbols(code: string): string[] {
  const sources: string[] = [];
  for (const m of code.matchAll(/chord\(\s*(["'`])([^"'`]*)\1/g)) sources.push(m[2]);
  const referenced = new Set<string>();
  for (const m of code.matchAll(/chord\(\s*([A-Za-z_$][\w$]*)\s*\)/g)) referenced.add(m[1]);
  if (referenced.size) {
    const defs = new Map<string, string>();
    for (const m of code.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(["'`])([^"'`]*)\2/g)) {
      if (referenced.has(m[1]) && !defs.has(m[1])) defs.set(m[1], m[3]);
    }
    for (const name of referenced) {
      const value = defs.get(name);
      if (value !== undefined) sources.push(value);
    }
  }
  const symbols = new Set<string>();
  for (const src of sources) {
    for (const token of src.split(/[\s<>[\]{}(),|!@*%?~]+/)) {
      const t = token.replace(/:\d+$/, "").trim();
      if (/^[A-Ga-g][#b]?(?:$|(?:m(?:aj)?|maj|sus|dim|aug|alt|add|\^|\d|\(|[+#b°ø-])[A-Za-z0-9+#b°ø()^/-]*)$/.test(t) && !/^[a-g][#b]?-?\d+$/.test(t)) {
        symbols.add(t);
        if (symbols.size >= MAX_CHORD_SYMBOLS) return [...symbols];
      }
    }
  }
  return [...symbols];
}

/** Meter from a `// @meter 11/8` directive comment (validated against meterError bounds). */
export function directiveMeter(code: string): [number, number] | undefined {
  const m = /^[ \t]*\/\/[ \t]*@meter[ \t]+(\d{1,3})[ \t]*\/[ \t]*(\d{1,3})\b/m.exec(code);
  if (!m) return undefined;
  const candidate: [number, number] = [Number(m[1]), Number(m[2])];
  return meterError(candidate, "@meter") === null ? candidate : undefined;
}

export interface CheckOptions {
  cps?: number;
  cycles?: number;
  samples?: string[];
  seed?: number;
  offline?: boolean;
  /** Meter for the bpm report (else `setMeter()` or a `// @meter` directive, else 4/4). */
  meter?: [number, number];
  host?: RenderHost;
  log?: (m: string) => void;
}

export interface CheckReport {
  ok: boolean;
  error: string | null;
  errors?: string[];
  cps?: number;
  bpm4?: number;
  secondsPerCycle?: number;
  cycles?: number;
  eventsPerCycle?: number[];
  totalEvents?: number;
  silentCycles?: number;
  sounds?: Record<string, { events: number; type: string }>;
  orbits?: number[];
  meter?: [number, number] | null;
  bpm?: number;
  logs?: string[];
  warnings?: string[];
}

export async function checkStrudel(code: string, opts: CheckOptions = {}): Promise<CheckReport> {
  if (opts.cps !== undefined && (!Number.isFinite(opts.cps) || opts.cps <= 0 || opts.cps > 1000)) {
    throw new Error(`--cps must be between 0 and 1000 (got ${String(opts.cps)})`);
  }
  if (opts.cycles !== undefined && (!Number.isFinite(opts.cycles) || opts.cycles <= 0 || opts.cycles > 10_000)) {
    throw new Error(`--cycles must be between 1 and 10000 (got ${String(opts.cycles)})`);
  }
  // Only CLI --samples origins (never untrusted // @samples directives in code) may opt into non-https or internal hosts.
  const userSources = resolveBanks(opts.samples ?? []);
  const host = opts.host ?? (await openRenderHost({ seed: opts.seed, offline: opts.offline, log: opts.log, allowUrl: renderUrlPolicy(userSources), userSources }));
  try {
    // Isolate untrusted evaluations across calls on a shared render host under the watchdog.
    const checkDeadlineMs = Date.now() + 120_000;
    await withWatchdog(host.fresh(), { out: "", timeoutMs: 120_000 }, "check setup", host, checkDeadlineMs);
    const banks = resolveBanks([...(opts.samples ?? []), ...directiveBanks(code)]);
    // Model- or user-supplied code can loop forever; the watchdog bounds the check like a render.
    const failuresBefore = host.stats.failures.length;
    const cacheWarningsBefore = host.stats.cacheWarnings.length;
    const rawReport = await withWatchdog(
      invokeRender(host.page, "check", { code, cps: opts.cps, cycles: opts.cycles ?? 8, banks, seed: opts.seed ?? 0, chords: chordSymbols(code) }),
      { out: "", timeoutMs: 120_000 },
      "check",
      host,
      checkDeadlineMs,
    );
    const report = validateCheckReport(rawReport);
    const meter = opts.meter ?? report.meter ?? directiveMeter(code);
    if (meter && report.cps) {
      report.meter = meter;
      report.bpm = round(report.cps * 60 * ((meter[0] * 4) / meter[1]), 3);
    }
    if (!report.ok && report.error) report.error = explainError(report.error, code);
    const warnings: string[] = [...lintStrudel(code), ...(report.warnings ?? [])];
    if (report.ok && report.totalEvents === 0) warnings.push("pattern produced no events");
    if (report.ok && report.silentCycles) warnings.push(`${report.silentCycles} of ${report.cycles} cycles have no onsets`);
    if (host.stats.failures.length > failuresBefore) warnings.push(...host.stats.failures.slice(failuresBefore).map((u) => `asset failed: ${u}`));
    if (host.stats.cacheWarnings.length > cacheWarningsBefore) warnings.push(...host.stats.cacheWarnings.slice(cacheWarningsBefore).map((u) => `cache write failed (offline re-renders will miss it): ${u}`));
    return { ...report, warnings };
  } finally {
    if (!opts.host) await host.close();
  }
}

export interface RenderOptions {
  embeddedSource?: { text: string; json: boolean };
  out: string;
  seconds?: number;
  cycles?: number;
  bpm?: number;
  cps?: number;
  meter?: [number, number];
  sampleRate?: number;
  bitDepth?: BitDepth;
  fadeIn?: number;
  fadeOut?: number;
  tail?: number;
  seed?: number;
  normalize?: number;
  ceiling?: number;
  stems?: boolean;
  /** Post-render mix chain (else an `@mix` directive in the Strudel code). */
  mix?: MixConfig;
  /** Mono below this frequency (Hz) on the mix, before --normalize. */
  monoBelow?: number;
  samples?: string[];
  /** Key, scale or tuning to use instead of the song's (Tone songs). */
  retune?: TuningChange;
  engine?: "tone" | "strudel";
  offline?: boolean;
  /** Start of the rendered range in seconds (Strudel and Tone). */
  start?: number;
  /** Start of the rendered range in cycles (Strudel). */
  fromCycle?: number;
  /** Strudel voice limit; default unlimited offline (setMaxPolyphony() in code also works). */
  maxPolyphony?: number;
  /** Wall-clock limit for one render in ms (default 5 min + 6× the audio length). */
  timeoutMs?: number;
  /** Also say what a producer should fix in the mix (see mix-notes.ts). */
  mixNotes?: boolean;
  host?: RenderHost;
  log?: (m: string) => void;
}

type StrudelResult = {
  ok: boolean;
  error: string | null;
  cps: number;
  seconds: number;
  start: number;
  cycles: number;
  events: number;
  orbits: number[];
  maxPolyphony: number | null;
  stolenVoices: number;
  skippedVoices: number;
  frames: number;
  logs: string[];
};

function startSeconds(opts: RenderOptions, cps?: number): number | undefined {
  if (opts.start !== undefined && opts.fromCycle !== undefined) throw new Error("use --start or --from-cycle, not both");
  if (opts.fromCycle === undefined) return opts.start;
  if (cps === undefined) throw new Error("--from-cycle requires --bpm or --cps");
  return opts.fromCycle / cps;
}

function watchdogBudgetMs(opts: RenderOptions): number {
  const rawSeconds = (opts.seconds ?? 60) + (opts.tail ?? 0);
  const audioSeconds = Number.isFinite(rawSeconds) ? Math.max(0, Math.min(rawSeconds, MAX_RENDER_SECONDS)) : 60;
  const requested = opts.timeoutMs ?? 300_000 + audioSeconds * 6000;
  return Number.isFinite(requested) ? Math.max(1000, Math.min(requested, 300_000 + MAX_RENDER_SECONDS * 6000)) : 300_000;
}

/** Reject if a render takes longer than the watchdog allows (never hang). */
export async function withWatchdog<T>(work: Promise<T>, opts: RenderOptions, what: string, host?: RenderHost, deadlineMs?: number): Promise<T> {
  const budget = watchdogBudgetMs(opts);
  const limit = deadlineMs !== undefined ? Math.max(0, Math.min(budget, deadlineMs - Date.now())) : budget;
  if (limit <= 0) {
    work.catch(() => {});
    if (host) await host.recover().catch(() => {});
    throw new Error(`${what} did not finish within ${Math.round(limit / 1000)} s (watchdog); the render page may have crashed`);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not finish within ${Math.round(limit / 1000)} s (watchdog); the render page may have crashed`)), limit);
  });
  try {
    return await Promise.race([work, timeout]);
  } catch (error) {
    // A timed-out evaluation keeps running in its page; replace the page so later work on a
    // shared host does not run beside it.
    if (host && /watchdog/.test((error as Error).message)) await host.recover().catch(() => {});
    work.catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export interface FileReport {
  embeddedSource?: "project" | "strudel";
  path: string;
  durationSec: number;
  sampleRate: number;
  channels: number;
  bitDepth: number;
  peakDb: number;
  lufs: number;
  normalize?: ReturnType<typeof normalizeForExport>;
  /** Why the written format differs from the requested one. */
  note?: string;
}

export interface RenderReport {
  ok: boolean;
  error?: string | null;
  engine: "strudel" | "tone";
  input: string;
  seed: number;
  cps?: number;
  secondsPerCycle?: number;
  bpm?: number;
  meter?: [number, number];
  start?: number;
  cycles?: number;
  events?: number;
  orbits?: number[];
  maxPolyphony?: number | null;
  stolenVoices?: number;
  skippedVoices?: number;
  recoveredVoices?: number;
  /** Notes that did not sound, by sound name (sample failed to load or decode, bad parameters…). */
  dropped?: Array<{ sound: string; count: number; reason: string }>;
  sections?: ReturnType<typeof songLength>["sections"];
  output?: FileReport;
  stems?: Array<FileReport & { orbit: number; events: number }>;
  /** What the mix chain did, per orbit and on the master. */
  mixNotes?: MixNotes;
  mix?: { source: "--mix" | "@mix" | "--mono-below"; orbits: Record<string, string[]>; master: string[] };
  cache: { hits: number; misses: number; failures: string[]; cacheWarnings: string[] };
  logs?: string[];
  renderMs: number;
}

function finish(channels: Float32Array[], sampleRate: number, path: string, opts: RenderOptions, master?: Float32Array): { report: FileReport; envelope?: Float32Array } {
  applyFades(channels, sampleRate, opts.fadeIn ?? 0, opts.fadeOut ?? 0);
  let normalize: ReturnType<typeof normalizeForExport> | undefined;
  let envelope: Float32Array | undefined;
  if (master) {
    // Stems get the mix's exact per-sample gain (normalize gain and limiter), so they sum to it.
    for (const c of channels) for (let i = 0; i < c.length; i++) c[i] *= master[i] ?? 1;
  } else if (opts.normalize !== undefined) {
    envelope = new Float32Array(channels[0].length).fill(1);
    normalize = normalizeForExport(channels, sampleRate, opts.normalize, opts.ceiling ?? -1, envelope);
  }
  // Anything still above full scale here (an unnormalized render, a mix chain that boosted it,
  // or a stem whose peaks other stems cancel in the mix) would clip in integer WAV, so it is
  // written as 32-bit float instead; the report says so.
  let bitDepth: BitDepth = opts.bitDepth ?? 16;
  if (bitDepth !== 32 && samplePeak(channels) > 1) bitDepth = 32;
  const wav = encodeWav(channels, sampleRate, bitDepth);
  writeOutputFileAtomic(path, !master && opts.embeddedSource ? projectWave(wav, opts.embeddedSource) : wav);
  return {
    report: {
      path,
      ...(!master && opts.embeddedSource ? { embeddedSource: opts.embeddedSource.json ? "project" as const : "strudel" as const } : {}),
      durationSec: round(channels[0].length / sampleRate, 3),
      sampleRate,
      channels: channels.length,
      bitDepth,
      ...(bitDepth !== (opts.bitDepth ?? 16) ? { note: `peaks at ${round(toDb(samplePeak(channels)))} dBFS, so written as 32-bit float instead of clipping` } : {}),
      // Silence measures -Infinity, which JSON would turn into null.
      peakDb: round(Math.max(-180, toDb(samplePeak(channels)))),
      lufs: round(Math.max(-180, integratedLoudness(channels, sampleRate))),
      ...(normalize ? { normalize } : {}),
    },
    envelope,
  };
}

/** Group "skipped a X event at …: reason" log lines by sound. */
export function droppedSummary(logs: string[]): Array<{ sound: string; count: number; reason: string }> {
  const by = new Map<string, { count: number; reason: string }>();
  for (const l of logs) {
    const m = /^skipped an? (.+?) event at [\d.]+s: (.*)$/.exec(l);
    if (!m) continue;
    const e = by.get(m[1]) ?? { count: 0, reason: m[2] };
    e.count++;
    by.set(m[1], e);
  }
  return [...by.entries()].map(([sound, e]) => ({ sound, ...e })).sort((a, b) => b.count - a.count);
}

function maxRenderFrames(sampleRate: number): number {
  return Math.min(
    Math.ceil((MAX_RENDER_SECONDS + MAX_RENDER_TAIL_SECONDS) * sampleRate),
    Math.floor(maxRenderStereoBytes() / (2 * 4)),
  );
}

function sanitizeStringList(value: unknown, maxItems = 500, maxChars = 2000): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (out.length >= maxItems) break;
    if (typeof item === "string") {
      out.push(sanitizeCliText(item, maxChars));
    }
  }
  return out;
}

function validateOrbitsList(value: unknown, where: string): number[] {
  if (!Array.isArray(value)) throw new Error(`${where}: render page returned invalid orbits list`);
  if (value.length > MAX_RENDER_ORBITS) {
    throw new Error(`${where}: render page returned ${value.length} orbits, exceeding maximum of ${MAX_RENDER_ORBITS}`);
  }
  const seen = new Set<number>();
  for (const item of value) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 0 || item > MAX_ORBIT_INDEX) {
      throw new Error(`${where}: render page returned invalid orbit ${JSON.stringify(item)} (expected integer 0..${MAX_ORBIT_INDEX})`);
    }
    seen.add(item);
  }
  return [...seen].sort((a, b) => a - b);
}

export function validateCheckReport(raw: unknown): CheckReport {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("check: render page returned an invalid result object");
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.ok !== "boolean") throw new Error("check: render page returned non-boolean ok");
  const error =
    typeof r.error === "string"
      ? sanitizeCliText(r.error, 4000)
      : r.error === null || r.error === undefined
        ? null
        : sanitizeCliText(String(r.error), 4000);
  const out: CheckReport = {
    ok: r.ok,
    error,
    logs: sanitizeStringList(r.logs),
  };
  if (r.errors !== undefined) out.errors = sanitizeStringList(r.errors);
  if (r.warnings !== undefined) out.warnings = sanitizeStringList(r.warnings);
  if (typeof r.cps === "number" && Number.isFinite(r.cps) && r.cps > 0 && r.cps <= 1000) out.cps = r.cps;
  if (typeof r.bpm4 === "number" && Number.isFinite(r.bpm4)) out.bpm4 = r.bpm4;
  if (typeof r.secondsPerCycle === "number" && Number.isFinite(r.secondsPerCycle)) out.secondsPerCycle = r.secondsPerCycle;
  if (typeof r.cycles === "number" && Number.isInteger(r.cycles) && r.cycles >= 0 && r.cycles <= 10_000) out.cycles = r.cycles;
  if (Array.isArray(r.eventsPerCycle)) {
    out.eventsPerCycle = r.eventsPerCycle
      .slice(0, 10_000)
      .map((n) => (typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : 0));
  }
  if (typeof r.totalEvents === "number" && Number.isInteger(r.totalEvents) && r.totalEvents >= 0) out.totalEvents = r.totalEvents;
  if (typeof r.silentCycles === "number" && Number.isInteger(r.silentCycles) && r.silentCycles >= 0) out.silentCycles = r.silentCycles;
  if (r.orbits !== undefined) out.orbits = validateOrbitsList(r.orbits, "check");
  if (r.meter !== undefined) {
    out.meter = r.meter === null ? null : meterError(r.meter, "check") === null ? (r.meter as [number, number]) : null;
  }
  if (r.sounds && typeof r.sounds === "object" && !Array.isArray(r.sounds)) {
    const sounds: Record<string, { events: number; type: string }> = {};
    let count = 0;
    for (const [k, v] of Object.entries(r.sounds as Record<string, unknown>)) {
      if (count >= 1024) break;
      if (UNSAFE_KEYS.has(k) || !v || typeof v !== "object" || Array.isArray(v)) continue;
      const entry = v as Record<string, unknown>;
      const events = typeof entry.events === "number" && Number.isInteger(entry.events) && entry.events >= 0 ? entry.events : 0;
      const type = typeof entry.type === "string" ? sanitizeCliText(entry.type, 64) : "unknown";
      const safeKey = sanitizeCliText(k, 128);
      if (!safeKey || UNSAFE_KEYS.has(safeKey)) continue;
      sounds[safeKey] = { events, type };
      count++;
    }
    out.sounds = sounds;
  }
  return out;
}

export function validateStrudelResult(raw: unknown, sampleRate: number): StrudelResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("render page returned an invalid Strudel result object");
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.ok !== "boolean") throw new Error("render page returned non-boolean ok");
  const logs = sanitizeStringList(r.logs);
  if (!r.ok) {
    const error =
      typeof r.error === "string"
        ? sanitizeCliText(r.error, 4000)
        : r.error === null || r.error === undefined
          ? "render failed"
          : sanitizeCliText(String(r.error), 4000);
    return { ok: false, error, cps: 0, seconds: 0, start: 0, cycles: 0, events: 0, orbits: [], maxPolyphony: null, stolenVoices: 0, skippedVoices: 0, frames: 0, logs };
  }
  const maxFrames = maxRenderFrames(sampleRate);
  if (typeof r.frames !== "number" || !Number.isInteger(r.frames) || r.frames < 1 || r.frames > maxFrames) {
    throw new Error(`render page returned invalid frame count ${JSON.stringify(r.frames)} (expected 1..${maxFrames})`);
  }
  if (typeof r.cps !== "number" || !Number.isFinite(r.cps) || r.cps <= 0 || r.cps > 1000) {
    throw new Error(`render page returned invalid cps ${JSON.stringify(r.cps)}`);
  }
  if (typeof r.seconds !== "number" || !Number.isFinite(r.seconds) || r.seconds <= 0 || r.seconds > MAX_RENDER_SECONDS) {
    throw new Error(`render page returned invalid duration ${JSON.stringify(r.seconds)}`);
  }
  const start = r.start === undefined ? 0 : r.start;
  if (typeof start !== "number" || !Number.isFinite(start) || start < 0 || start > MAX_RENDER_SECONDS) {
    throw new Error(`render page returned invalid start ${JSON.stringify(r.start)}`);
  }
  const cycles = typeof r.cycles === "number" && Number.isFinite(r.cycles) && r.cycles >= 0 ? r.cycles : r.seconds * r.cps;
  const events = typeof r.events === "number" && Number.isInteger(r.events) && r.events >= 0 ? r.events : 0;
  const stolenVoices = typeof r.stolenVoices === "number" && Number.isInteger(r.stolenVoices) && r.stolenVoices >= 0 ? r.stolenVoices : 0;
  const skippedVoices = typeof r.skippedVoices === "number" && Number.isInteger(r.skippedVoices) && r.skippedVoices >= 0 ? r.skippedVoices : 0;
  const maxPolyphony = r.maxPolyphony === null || r.maxPolyphony === undefined
    ? null
    : typeof r.maxPolyphony === "number" && Number.isFinite(r.maxPolyphony) && r.maxPolyphony > 0
      ? r.maxPolyphony
      : null;
  const orbits = validateOrbitsList(r.orbits, "render");
  return {
    ok: true,
    error: null,
    cps: r.cps,
    seconds: r.seconds,
    start,
    cycles,
    events,
    orbits,
    maxPolyphony,
    stolenVoices,
    skippedVoices,
    frames: r.frames,
    logs,
  };
}

export interface LostNotes { id: string; count: number }

function readLostNotes(raw: unknown): LostNotes[] {
  return (Array.isArray(raw) ? raw : []).slice(0, MAX_TRACKS).flatMap((item: Partial<LostNotes> | null) =>
    item && typeof item.id === "string" && Number.isSafeInteger(item.count) && item.count! > 0 ? [{ id: sanitizeCliText(item.id, 128), count: item.count! }] : []);
}

export function validateToneResult(raw: unknown, sampleRate: number): { ok: boolean; error: string | null; frames: number; totalBars?: number; parts?: PartLevel[]; lost?: LostNotes[]; logs: string[] } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("render page returned an invalid Tone result object");
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.ok !== "boolean") throw new Error("render page returned non-boolean ok");
  const logs = sanitizeStringList(r.logs);
  if (!r.ok) {
    const error =
      typeof r.error === "string"
        ? sanitizeCliText(r.error, 4000)
        : r.error === null || r.error === undefined
          ? "Tone render failed"
          : sanitizeCliText(String(r.error), 4000);
    return { ok: false, error, frames: 0, logs };
  }
  const maxFrames = maxRenderFrames(sampleRate);
  if (typeof r.frames !== "number" || !Number.isInteger(r.frames) || r.frames < 1 || r.frames > maxFrames) {
    throw new Error(`render page returned invalid Tone frame count ${JSON.stringify(r.frames)} (expected 1..${maxFrames})`);
  }
  const totalBars = typeof r.totalBars === "number" && Number.isFinite(r.totalBars) && r.totalBars >= 0 ? r.totalBars : undefined;
  return { ok: true, error: null, frames: r.frames, totalBars, ...(r.parts === undefined ? {} : { parts: readPartLevels(r.parts) }), ...(r.lost === undefined ? {} : { lost: readLostNotes(r.lost) }), logs };
}

export function stemPath(out: string, orbit: number): string {
  if (typeof orbit !== "number" || !Number.isInteger(orbit) || orbit < 0 || orbit > MAX_ORBIT_INDEX) {
    throw new Error(`invalid stem orbit ${JSON.stringify(orbit)} (expected integer 0..${MAX_ORBIT_INDEX})`);
  }
  const ext = extname(out) || ".wav";
  const dir = dirname(out);
  const candidate = join(dir, `${basename(out, ext)}.orbit${orbit}${ext}`);
  if (resolve(dirname(candidate)) !== resolve(dir)) {
    throw new Error(`stem path escapes output directory for orbit ${orbit}`);
  }
  return candidate;
}

/** `track.stems.json` beside `track.wav`: which stems this render produced (mixcheck reads it). */
export function stemManifestPath(out: string): string {
  const ext = extname(out) || ".wav";
  return join(dirname(out), `${basename(out, ext)}.stems.json`);
}

const MAX_DIRECTIVE_INTENTS = 64;
const MAX_DIRECTIVE_INTENT_CHARS = 64;

/** `// @intent ratchets, swing` directives: deliberate choices mixcheck should not flag (bounded to 64 unique entries). */
export function directiveIntent(code: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const lineRe = /^[ \t]*\/\/[ \t]*@intent[ \t]+(.+)$/gm;
  let lineMatch: RegExpExecArray | null;
  while ((lineMatch = lineRe.exec(code)) !== null && out.length < MAX_DIRECTIVE_INTENTS) {
    const raw = lineMatch[1];
    let pos = 0;
    const len = raw.length;
    while (pos < len && out.length < MAX_DIRECTIVE_INTENTS) {
      while (pos < len && /[\s,]/.test(raw[pos])) pos++;
      if (pos >= len) break;
      const start = pos;
      while (pos < len && !/[\s,]/.test(raw[pos])) pos++;
      const token = sanitizeCliText(raw.slice(start, pos), MAX_DIRECTIVE_INTENT_CHARS).trim().toLowerCase();
      if (token && !seen.has(token)) {
        seen.add(token);
        out.push(token);
      }
    }
  }
  return out;
}

/**
 * Remove stems an earlier render recorded in `<base>.stems.json` that this render did not
 * produce. Only files the manifest lists (and that carry the expected orbit file name) are
 * deleted: a look-alike file this renderer never wrote is left alone.
 */
function removeStaleStems(out: string, produced: number[]): string[] {
  const manifestPath = stemManifestPath(out);
  if (!existsSync(manifestPath)) return [];
  let recorded: Array<{ orbit?: unknown; file?: unknown }> = [];
  try {
    const raw = readRegularFileBounded(manifestPath, MAX_STALE_MANIFEST_BYTES, { noFollow: true, label: manifestPath });
    const parsed = JSON.parse(raw) as { stems?: unknown };
    recorded = Array.isArray(parsed?.stems) ? (parsed.stems.slice(0, MAX_RENDER_ORBITS * 4) as Array<{ orbit?: unknown; file?: unknown }>) : [];
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const st of recorded) {
    if (!st || typeof st.orbit !== "number" || !Number.isInteger(st.orbit) || st.orbit < 0 || st.orbit > MAX_ORBIT_INDEX || produced.includes(st.orbit)) continue;
    const path = stemPath(out, st.orbit);
    if (st.file !== basename(path)) continue;
    try {
      if (!lstatSync(path).isFile()) continue;
    } catch {
      continue;
    }
    rmSync(path, { force: true });
    removed.push(basename(path));
  }
  return removed;
}

// Decoder size refusals cannot be fixed by splitting the graph.
export function studioGraphExhausted(line: string) {
  return /(?:^|: )(?:AudioWorkletNode|AudioParam\.[A-Za-z]+) exceeds maximum audio sample budget \(\d+ samples\)\.$/.test(line);
}

// Studio's longest echo repeats every .75 beats with at most .6 feedback.
// Sixteen repeats attenuate it by 71 dB. Include three beats for the source
// and release and a second of margin. The page already primes four seconds.
export function extraStudioHistory(bpm: number, sampleRate: number) {
  return Math.max(0, Math.ceil((15 * 60 / bpm + 1 - 4) * sampleRate));
}

export async function renderInput(input: LoadedInput, opts: RenderOptions): Promise<RenderReport> {
  const started = Date.now();
  const seed = opts.seed ?? 0;
  const sampleRate = opts.sampleRate ?? 48000;
  if (sampleRate < 8000 || sampleRate > 192000 || !Number.isInteger(sampleRate)) throw new Error("--sample-rate must be an integer between 8000 and 192000");
  if (opts.seconds !== undefined && (!Number.isFinite(opts.seconds) || opts.seconds <= 0 || opts.seconds > MAX_RENDER_SECONDS)) {
    throw new Error(`--seconds must be between 0 and ${MAX_RENDER_SECONDS} (got ${String(opts.seconds)})`);
  }
  if (opts.tail !== undefined && (!Number.isFinite(opts.tail) || opts.tail < 0 || opts.tail > MAX_RENDER_TAIL_SECONDS)) {
    throw new Error(`--tail must be between 0 and ${MAX_RENDER_TAIL_SECONDS} (got ${String(opts.tail)})`);
  }
  if (opts.start !== undefined && (!Number.isFinite(opts.start) || opts.start < 0 || opts.start > MAX_RENDER_SECONDS)) {
    throw new Error(`--start must be between 0 and ${MAX_RENDER_SECONDS} (got ${String(opts.start)})`);
  }
  if (opts.cycles !== undefined && (!Number.isFinite(opts.cycles) || opts.cycles <= 0 || opts.cycles > 10_000)) {
    throw new Error(`--cycles must be between 0 and 10000 (got ${String(opts.cycles)})`);
  }
  if (opts.cps !== undefined && (!Number.isFinite(opts.cps) || opts.cps <= 0 || opts.cps > 1000)) {
    throw new Error(`--cps must be between 0 and 1000 (got ${String(opts.cps)})`);
  }
  if (opts.bpm !== undefined) {
    if (input.kind === "tone" && !isValidToneBpm(opts.bpm)) {
      throw new Error(`--bpm must be between ${MIN_TONE_BPM} and ${MAX_TONE_BPM} for Tone songs (got ${String(opts.bpm)})`);
    }
    if (!Number.isFinite(opts.bpm) || opts.bpm < 20 || opts.bpm > 600) {
      throw new Error(`--bpm must be between 20 and 600 (got ${String(opts.bpm)})`);
    }
  }
  if (opts.monoBelow !== undefined && (!Number.isFinite(opts.monoBelow) || opts.monoBelow <= 0 || opts.monoBelow >= sampleRate / 2)) {
    throw new Error(`--mono-below must be between 0 and ${sampleRate / 2} Hz (got ${String(opts.monoBelow)})`);
  }
  let preparedTone: { song: SongFile; length: ReturnType<typeof songLength>; start: number; total: number } | undefined;
  if (input.kind === "tone") {
    if (opts.cycles !== undefined) throw new Error("--cycles applies to Strudel; use --seconds (or omit it to render the whole arrangement) for Tone songs");
    if (opts.stems) throw new Error("--stems is supported for Strudel orbits only");
    if (hasOrbitFx(opts.mix)) throw new Error("mix-chain orbit settings apply to Strudel orbits only; use \"master\" settings for Tone songs");
    if (opts.fromCycle !== undefined) throw new Error("--from-cycle applies to Strudel; use --start <seconds> for Tone songs");
    let song = input.song;
    if (opts.bpm !== undefined) song = withSongTempo(song, opts.bpm);
    if (opts.meter) song = withSongMeter(song, opts.meter);
    // Refuse a broken saved tuning here: the engine would quietly fall back to 12-TET.
    song = retuneSong(song, opts.retune ?? {});
    const validation = validateSong(song, []);
    if (!validation.ok) {
      throw new Error(`invalid Tone song: ${validation.errors[0]}`);
    }
    const length = songLength(song);
    const seconds = opts.seconds ?? length.seconds;
    const start = Math.max(0, opts.start ?? 0);
    const total = start + seconds + (opts.tail ?? 0);
    if (!Number.isFinite(total) || total <= 0 || total > MAX_RENDER_SECONDS + MAX_RENDER_TAIL_SECONDS) {
      throw new Error(`Tone render duration must be between 0 and ${MAX_RENDER_SECONDS + MAX_RENDER_TAIL_SECONDS} s (got ${total})`);
    }
    if (Math.ceil(total * sampleRate) > maxRenderFrames(sampleRate)) {
      throw new Error(`Tone render exceeds maximum of ${maxRenderFrames(sampleRate)} stereo frames`);
    }
    preparedTone = { song, length, start, total };
  }
  const userSources = resolveBanks(opts.samples ?? []);
  const host = opts.host ?? (await openRenderHost({ seed, offline: opts.offline, log: opts.log, allowUrl: renderUrlPolicy(userSources), userSources }));
  const cache = () => ({ hits: host.stats.hits, misses: host.stats.misses, failures: [...host.stats.failures], cacheWarnings: [...host.stats.cacheWarnings] });
  try {
    const renderDeadlineMs = Date.now() + watchdogBudgetMs(opts);
    await withWatchdog(host.fresh(), opts, "render setup", host, renderDeadlineMs);
    if (input.kind === "strudel") {
      const banks = resolveBanks([...(opts.samples ?? []), ...directiveBanks(input.code)]);
      let cps = opts.cps;
      if (cps === undefined && opts.bpm !== undefined) {
        const meter = opts.meter ?? [4, 4];
        cps = opts.bpm / 60 / ((meter[0] * 4) / meter[1]);
      }
      cps ??= input.projectCps;
      const start = startSeconds(opts, cps);
      if (start !== undefined && (!Number.isFinite(start) || start < 0 || start > MAX_RENDER_SECONDS)) {
        throw new Error(`--from-cycle resolves to invalid start ${start} s (expected 0..${MAX_RENDER_SECONDS})`);
      }
      if (opts.seconds !== undefined) {
        const outputFrames = Math.ceil((opts.seconds + (opts.tail ?? 0)) * sampleRate);
        const pageFrames = Math.ceil((Math.min(start ?? 0, 4) + opts.seconds + (opts.tail ?? 0)) * sampleRate);
        const maxPageFrames = Math.floor(maxRenderStereoBytes() / (2 * 4));
        if (outputFrames > maxRenderFrames(sampleRate) || pageFrames > maxPageFrames) {
          throw new Error(`render exceeds maximum of ${Math.min(maxRenderFrames(sampleRate), maxPageFrames)} stereo frames`);
        }
      }
      const request = { code: input.code, cps, seconds: opts.seconds, cycles: opts.cycles, start, tail: opts.tail ?? 0, sampleRate, seed, banks, maxPolyphony: opts.maxPolyphony };
      const rawMain = await withWatchdog(invokeRender(host.page, "renderStrudel", { id: "main", ...request }), opts, "render", host, renderDeadlineMs);
      const r = validateStrudelResult(rawMain, sampleRate);
      if (!r.ok) return { ok: false, error: r.error ? explainError(r.error, input.code) : r.error, engine: "strudel", input: input.source, seed, cache: cache(), logs: r.logs, renderMs: Date.now() - started };
      const mix = await withWatchdog(fetchChannels(host.page, "main", r.frames), opts, "render transfer", host, renderDeadlineMs);
      // Free the page-side PCM now: a shared host keeps the page for later checks.
      await withWatchdog(invokeRender(host.page, "release", "main"), opts, "render release", host, renderDeadlineMs);
      const logs = [...r.logs];
      const mixConfig = opts.mix ?? directiveMix(input.code);
      const mixSource: "--mix" | "@mix" | "--mono-below" = opts.mix ? "--mix" : mixConfig ? "@mix" : "--mono-below";
      const mixDone: NonNullable<RenderReport["mix"]> = { source: mixSource, orbits: {}, master: [] };
      for (const k of Object.keys(mixConfig?.orbits ?? {})) if (!r.orbits.includes(Number(k))) logs.push(`mix chain: orbit ${k} has no events in this render; its settings were skipped`);
      // Orbit settings and --stems both need each orbit rendered on its own. Each renders in a
      // fresh page (no audio nodes shared across contexts) with the same voice indexes and
      // random streams as the mix.
      const stemAudio: Array<{ orbit: number; channels: Float32Array[]; events: number }> = [];
      const orbitFxActive = hasOrbitFx(mixConfig);
      // Per-orbit passes apply a voice limit on their own, so with a finite limit their sum would
      // keep voices the main render stole.
      const capped = r.maxPolyphony != null && Number.isFinite(r.maxPolyphony) && r.maxPolyphony > 0 && r.maxPolyphony < 1e9;
      if (orbitFxActive && capped) throw new Error("orbit mix-chain settings cannot be combined with --max-polyphony / setMaxPolyphony(): each orbit would apply the voice limit on its own; use master settings, or render without a voice limit");
      // A long Studio arrangement can exhaust a single offline graph. Only
      // retry a reproducible six-lane score with independent voice allocation.
      const studio = r.skippedVoices ? readStudio(input.code) : undefined;
      const recover = !capped && !r.stolenVoices && r.skippedVoices > 0 &&
        r.orbits.length > 1 && r.orbits.length <= 6 &&
        logs.some(studioGraphExhausted) && !logs.some(line => line.includes("decoded ") && line.includes("maximum audio sample budget")) &&
        !!studio;
      const recoveredVoices = recover ? r.skippedVoices : 0;
      if (recover) {
        // Remove only budget diagnostics from the abandoned graph. Keep all
        // warnings emitted by the replacement passes.
        for (let i = logs.length - 1; i >= 0; i--) {
          if (logs[i].includes("exceeds maximum audio sample budget")) logs.splice(i, 1);
        }
      }
      // The page renders up to four seconds of pre-roll on range requests.
      // Overlap by 20 ms to fade between the two effect histories without
      // double-counting gain. Work in sample offsets to prevent timing drift.
      const renderWindows = async (target: Float32Array[], events: number, orbit?: number) => {
        if (!studio) throw new Error("Expected a Studio arrangement");
        const stride = sampleRate * 10;
        const historyFrames = extraStudioHistory(studio.bpm, sampleRate);
        const fade = Math.round(sampleRate * .02);
        let seen = 0;
        for (let offset = 0; offset < r.seconds * sampleRate; offset += stride) {
          const join = Math.max(0, offset - fade);
          const from = Math.max(0, join - historyFrames);
          const last = offset + stride >= r.seconds * sampleRate;
          const end = last ? r.frames : offset + stride;
          const seconds = last ? r.seconds - from / sampleRate : (end - from) / sampleRate;
          await withWatchdog(host.fresh(), opts, "Studio window setup", host, renderDeadlineMs);
          const raw = await withWatchdog(invokeRender(host.page, "renderStrudel", {
            ...request, id:"window", orbit, seconds, start:r.start + from / sampleRate,
            tail:last ? request.tail : 0,
          }), opts, "Studio window", host, renderDeadlineMs);
          const window = validateStrudelResult(raw, sampleRate);
          if (!window.ok || window.skippedVoices || window.stolenVoices || Math.abs(window.frames - (end - from)) > 1)
            throw new Error(window.error || "Studio window dropped voices or changed length");
          const audio = await withWatchdog(fetchChannels(host.page, "window", window.frames), opts, "Studio transfer", host, renderDeadlineMs);
          await withWatchdog(invokeRender(host.page, "release", "window"), opts, "Studio release", host, renderDeadlineMs);
          for (let ch = 0; ch < target.length; ch++) {
            const src = audio[ch] ?? audio[0];
            const dst = target[ch];
            // Discard the extra pre-roll only after the graph has processed it.
            for (let i = join; i < end; i++) {
              const w = i < offset ? (i - join) / fade : 1;
              dst[i] = (1 - w) * dst[i] + w * src[Math.min(i - from, src.length - 1)];
            }
          }
          seen += window.events;
          logs.push(...window.logs.filter(line => !logs.includes(line)));
        }
        // Onsets in the crossfade are scheduled in both windows.
        if (seen < events) throw new Error("Studio windows lost events");
      };
      if (recover && !opts.stems && !orbitFxActive) {
        await renderWindows(mix, r.events);
        r.skippedVoices = 0;
      }
      if (opts.stems || orbitFxActive) {
        let recoveredEvents = 0;
        const stereoBudgetBytes = maxRenderStereoBytes();
        const channelBytes = (chs: Float32Array[]) => chs.reduce((sum, c) => sum + c.byteLength, 0);
        let retainedBytes = channelBytes(mix);
        // When retaining stems in memory (--stems), reject upfront if mix + all stems exceed the host PCM budget.
        if (opts.stems) {
          const estimatedTotalBytes = retainedBytes + r.orbits.length * r.frames * 2 * 4;
          if (estimatedTotalBytes > stereoBudgetBytes) {
            throw new Error(`render with ${r.orbits.length} stems exceeds host stereo PCM memory limit (${(stereoBudgetBytes / 1024 ** 3).toFixed(2)} GiB); render a shorter window or omit --stems`);
          }
        }
        // Independent synth passes can diverge (e.g. chord voicings). Use the actual
        // stems as the pre-master mix. Keep the full pass when voice allocation
        // depends on the entire arrangement or the renderer dropped notes.
        const sumOrbits = recover || orbitFxActive || (!capped && !r.stolenVoices && !r.skippedVoices && r.orbits.length > 0);
        if (sumOrbits) {
          for (const c of mix) c.fill(0);
        }
        for (const orbit of r.orbits) {
          await withWatchdog(host.fresh(), opts, `stem ${orbit} setup`, host, renderDeadlineMs);
          const rawStem = await withWatchdog(invokeRender(host.page, "renderStrudel", { id: "stem", ...request, orbit }), opts, `stem ${orbit}`, host, renderDeadlineMs);
          const s = validateStrudelResult(rawStem, sampleRate);
          if (!s.ok) throw new Error(`stem for orbit ${orbit} failed: ${s.error}`);
          const channels = await withWatchdog(fetchChannels(host.page, "stem", s.frames), opts, `stem ${orbit} transfer`, host, renderDeadlineMs);
          await withWatchdog(invokeRender(host.page, "release", "stem"), opts, `stem ${orbit} release`, host, renderDeadlineMs);
          if (sumOrbits) {
            if (s.frames !== r.frames) throw new Error("stem length differs from the mix");
            if (recover && !s.stolenVoices && s.skippedVoices && s.logs.some(studioGraphExhausted)) {
              await renderWindows(channels, s.events, orbit);
              s.logs = s.logs.filter(line => !line.includes("exceeds maximum audio sample budget"));
            } else if ((!orbitFxActive || recover) && (s.stolenVoices || s.skippedVoices)) {
              throw new Error("stem dropped voices during export");
            }
            recoveredEvents += s.events;
            const fx = mixConfig?.orbits?.[String(orbit)];
            if (fx) mixDone.orbits[String(orbit)] = applyFx(channels, sampleRate, fx);
            for (let ch = 0; ch < mix.length; ch++) {
              const dst = mix[ch];
              const src = channels[ch] ?? channels[0];
              for (let i = 0; i < dst.length && i < src.length; i++) {
                dst[i] = clampFiniteSample(clampFiniteSample(dst[i]) + clampFiniteSample(src[i]));
              }
            }
          }
          if (opts.stems) {
            retainedBytes += channelBytes(channels);
            if (retainedBytes > stereoBudgetBytes) {
              throw new Error(`render with ${r.orbits.length} stems exceeds host stereo PCM memory limit (${(stereoBudgetBytes / 1024 ** 3).toFixed(2)} GiB); render a shorter window or omit --stems`);
            }
            stemAudio.push({ orbit, channels, events: s.events });
          }
          logs.push(...s.logs.filter((l) => !logs.includes(l)));
        }
        if (recover) {
          if (recoveredEvents !== r.events) throw new Error("Studio parts did not reproduce the full event count");
          r.skippedVoices = 0;
        }
      }
      if (mixConfig?.master) mixDone.master.push(...applyFx(mix, sampleRate, mixConfig.master));
      if (opts.monoBelow) {
        monoBelow(mix, sampleRate, opts.monoBelow);
        mixDone.master.push(`mono below ${opts.monoBelow} Hz (--mono-below)`);
      }
      const notes = opts.mixNotes ? mixNotes(mix, sampleRate, [], "strudel") : undefined;
      const finished = finish(mix, sampleRate, opts.out, opts);
      const output = finished.report;
      const stems: RenderReport["stems"] = [];
      if (opts.stems) {
        // Stems get the mix's gain envelope. Master processing is not applied to stems, so with
        // master settings they no longer sum exactly to the mix.
        const master = finished.envelope ?? new Float32Array(r.frames).fill(1);
        for (const st of stemAudio) stems.push({ ...finish(st.channels, sampleRate, stemPath(opts.out, st.orbit), opts, master).report, orbit: st.orbit, events: st.events });
        const removed = removeStaleStems(opts.out, stemAudio.map((st) => st.orbit));
        if (removed.length) logs.push(`removed stems from an earlier render that this one did not produce: ${removed.join(", ")}`);
        writeOutputFileAtomic(
          stemManifestPath(opts.out),
          JSON.stringify({ mix: basename(opts.out), source: basename(input.source), seed, sampleRate, intent: directiveIntent(input.code), masterProcessing: mixDone.master.length > 0, stems: stems.map((st) => ({ orbit: st.orbit, file: basename(st.path), events: st.events, lufs: st.lufs, bitDepth: st.bitDepth })) }, null, 2) + "\n",
        );
      } else if (existsSync(stemManifestPath(opts.out))) {
        // Only clean up stems an earlier render recorded in its manifest; never delete
        // look-alike files this renderer has no record of writing.
        const manifestPath = stemManifestPath(opts.out);
        const removed = removeStaleStems(opts.out, []);
        if (removed.length) logs.push(`removed stems from an earlier render that this one did not produce: ${removed.join(", ")}`);
        try {
          if (lstatSync(manifestPath).isFile()) rmSync(manifestPath, { force: true });
        } catch {
          /* ignore non-regular or missing manifest */
        }
      }
      return {
        ok: true,
        engine: "strudel",
        input: input.source,
        seed,
        cps: round(r.cps, 6),
        secondsPerCycle: round(1 / r.cps, 6),
        ...(opts.meter && opts.bpm ? { bpm: opts.bpm, meter: opts.meter } : {}),
        ...(r.start ? { start: round(r.start, 6) } : {}),
        cycles: round(r.cycles, 3),
        events: r.events,
        orbits: r.orbits,
        maxPolyphony: r.maxPolyphony,
        ...(recoveredVoices ? { recoveredVoices } : {}),
        ...(r.stolenVoices ? { stolenVoices: r.stolenVoices } : {}),
        ...{ ...(r.skippedVoices ? { skippedVoices: r.skippedVoices } : {}), ...(r.skippedVoices || droppedSummary(logs).length ? { dropped: droppedSummary(logs) } : {}) },
        output,
        ...(opts.stems ? { stems } : {}),
        ...(mixConfig || opts.monoBelow ? { mix: mixDone } : {}),
        ...(notes ? { mixNotes: notes } : {}),
        cache: cache(),
        logs,
        renderMs: Date.now() - started,
      };
    }
    // Tone song (validated before opening the render host)
    const { song, length, start, total } = preparedTone!;
    const toneOpts = { ...opts, seconds: total };
    const toneDeadlineMs = Date.now() + watchdogBudgetMs(toneOpts);
    const rawTone = await withWatchdog(
      invokeRender(host.page, "renderTone", { id: "tone", song, seconds: total, sampleRate, seed, ...(opts.mixNotes ? { parts: true } : {}) }),
      toneOpts,
      "Tone render",
      host,
      toneDeadlineMs,
    );
    const r = validateToneResult(rawTone, sampleRate);
    if (!r.ok) return { ok: false, error: r.error, engine: "tone", input: input.source, seed, cache: cache(), logs: r.logs, renderMs: Date.now() - started };
    let mix = await withWatchdog(fetchChannels(host.page, "tone", r.frames), toneOpts, "Tone transfer", host, toneDeadlineMs);
    await withWatchdog(invokeRender(host.page, "release", "tone"), toneOpts, "Tone release", host, toneDeadlineMs);
    // The Tone engine cannot seek, so a range renders from the top and is trimmed.
    const skip = Math.round(start * sampleRate);
    if (skip) mix = mix.map((c) => c.slice(skip));
    const toneMix: RenderReport["mix"] = opts.mix?.master || opts.monoBelow ? { source: opts.mix ? "--mix" : "--mono-below", orbits: {}, master: [] } : undefined;
    if (opts.mix?.master) toneMix!.master.push(...applyFx(mix, sampleRate, opts.mix.master));
    if (opts.monoBelow) {
      monoBelow(mix, sampleRate, opts.monoBelow);
      toneMix!.master.push(`mono below ${opts.monoBelow} Hz (--mono-below)`);
    }
    const notes = opts.mixNotes ? mixNotes(mix, sampleRate, r.parts) : undefined;
    const output = finish(mix, sampleRate, opts.out, opts).report;
    return { ok: true, engine: "tone", input: input.source, seed, bpm: song.bpm, ...(start ? { start } : {}), sections: length.sections, output, ...(toneMix ? { mix: toneMix } : {}), ...(notes ? { mixNotes: notes } : {}),
      ...(r.lost?.length ? { skippedVoices: r.lost.reduce((sum, part) => sum + part.count, 0), dropped: r.lost.map((part) => ({ sound: part.id, count: part.count, reason: "the song is over an audio limit for one render" })) } : {}),
      cache: cache(), logs: r.logs, renderMs: Date.now() - started };
  } finally {
    if (!opts.host) await host.close();
  }
}

const SUBDIVISIONS = new Set(["4n", "8n", "16n", "32n"]);
const UNITS = new Set([1, 2, 4, 8, 16, 32]);

function meterError(value: unknown, where: string): string | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length !== 2) return `${where}: timeSignature must be [beats, unit]`;
  const [b, u] = value as number[];
  if (!Number.isInteger(b) || b < 1 || b > 32 || !UNITS.has(u)) return `${where}: unsupported timeSignature ${JSON.stringify(value)}`;
  return null;
}

/** Structural validation of a Tone song file, without audio. */
export function validateSong(
  song: SongFile,
  instruments: string[],
  opts: { skipFxBudget?: boolean } = {},
): { ok: boolean; errors: string[]; warnings: string[]; lengthSec: number; bars: number; tracks: number; sections: number; meters: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (typeof song !== "object" || !song || Array.isArray(song)) return { ok: false, errors: ["song is not an object"], warnings, lengthSec: 0, bars: 0, tracks: 0, sections: 0, meters: [] };
  if (song.customPatches != null && !Array.isArray(song.customPatches)) errors.push("customPatches must be an array");
  const patches = (Array.isArray(song.customPatches) ? song.customPatches : []) as unknown[];
  if (patches.length > MAX_CUSTOM_PATCHES) errors.push(`customPatches exceeds maximum of ${MAX_CUSTOM_PATCHES}`);
  const known = new Set([...BUILTIN_INSTRUMENT_SET, ...instruments]);
  const patchFxMap = new Map<string, { effects: unknown; type: string }>();
  patches.slice(0, MAX_CUSTOM_PATCHES).forEach((p, i) => {
    if (!p || typeof p !== "object" || Array.isArray(p)) {
      errors.push(`customPatches[${i}]: patch must be an object`);
      return;
    }
    const rec = p as Record<string, unknown>;
    const rawId = typeof rec.id === "string" ? rec.id : "";
    const id = rawId.trim();
    const type = typeof rec.type === "string" ? rec.type : "";
    if (!id || id !== rawId || !isSafeSongKey(id)) {
      errors.push(`customPatches[${i}]: invalid patch id`);
      return;
    }
    if (BUILTIN_INSTRUMENT_SET.has(id)) {
      errors.push(`customPatches[${i}] (${sanitizeCliText(id, 128)}): cannot override built-in instrument`);
      return;
    }
    if (!ALLOWED_SYNTH_TYPES.has(type)) {
      errors.push(`customPatches[${i}] (${sanitizeCliText(id, 128)}): unsupported synth type "${sanitizeCliText(type, 64)}"`);
      return;
    }
    if (rec.effects != null && !Array.isArray(rec.effects)) {
      errors.push(`customPatches[${i}] (${sanitizeCliText(id, 128)}): effects must be an array`);
      return;
    }
    known.add(id);
    patchFxMap.set(id, { effects: rec.effects, type });
  });
  if (song.masterFx != null && !Array.isArray(song.masterFx)) errors.push("masterFx must be an array");
  if (!isValidToneBpm(song.bpm)) errors.push(`bpm must be ${MIN_TONE_BPM}..${MAX_TONE_BPM}, got ${sanitizeCliText(String(song.bpm), 64)}`);
  const m = meterError(song.timeSignature, "song");
  if (m) errors.push(m);
  try {
    parseTuning(song.tuning);
  } catch (err) {
    errors.push(`tuning: ${sanitizeCliText((err as Error).message, 512)}`);
  }
  if (!Array.isArray(song.tracks) || !song.tracks.length) errors.push("tracks must be a non-empty array");
  else if (song.tracks.length > MAX_TRACKS) errors.push(`tracks exceeds maximum of ${MAX_TRACKS}`);
  const ids = new Set<string>();
  const fxUsage = countSongFxUsage(song.masterFx);
  for (const [i, t] of (Array.isArray(song.tracks) ? song.tracks.slice(0, MAX_TRACKS) : []).entries()) {
    const where = `tracks[${i}]${typeof t?.id === "string" && t.id ? ` (${sanitizeCliText(t.id, 128)})` : ""}`;
    if (!isSafeSongKey(t?.id) || t.id === "bpm" || t.id === "master") errors.push(`${where}: id is required`);
    else if (ids.has(t.id)) errors.push(`${where}: duplicate id`);
    else ids.add(t.id);
    const trackInstrument = typeof t?.instrument === "string" ? t.instrument.trim() : "";
    if (!isSafeSongKey(trackInstrument) || !known.has(trackInstrument)) {
      errors.push(`${where}: unknown instrument "${sanitizeCliText(String(t?.instrument ?? ""), 128)}"`);
    }
    if (!t?.pattern || !Array.isArray(t.pattern.notes)) errors.push(`${where}: pattern.notes must be an array`);
    else if (!t.pattern.notes.length) warnings.push(`${where}: empty pattern`);
    if (t?.pattern?.subdivision && !SUBDIVISIONS.has(t.pattern.subdivision)) errors.push(`${where}: subdivision must be 4n, 8n, 16n or 32n`);
    if (t?.fx != null && !Array.isArray(t.fx)) errors.push(`${where}: fx must be an array`);
    const rawPatchFx = (t as { patchFx?: unknown })?.patchFx;
    if (rawPatchFx != null && !Array.isArray(rawPatchFx)) errors.push(`${where}: patchFx must be an array`);
    const customPatch = trackInstrument ? patchFxMap.get(trackInstrument) : undefined;
    const builtinPreset =
      !customPatch && trackInstrument && Object.hasOwn(INSTRUMENT_PRESETS, trackInstrument)
        ? INSTRUMENT_PRESETS[trackInstrument]
        : undefined;
    const effectivePatchFx = Array.isArray(rawPatchFx) ? rawPatchFx : (customPatch?.effects ?? builtinPreset?.effects);
    const pUsage = countSongFxUsage(effectivePatchFx, customPatch?.type ?? builtinPreset?.type);
    const tUsage = countSongFxUsage(t?.fx);
    fxUsage.effects += pUsage.effects + tUsage.effects;
    fxUsage.reverbs += pUsage.reverbs + tUsage.reverbs;
    fxUsage.reverbSeconds += pUsage.reverbSeconds + tUsage.reverbSeconds;
    fxUsage.worklets += pUsage.worklets + tUsage.worklets;
  }
  if (!opts.skipFxBudget) {
    if (fxUsage.effects > MAX_SONG_TOTAL_EFFECTS) {
      errors.push(`song exceeds maximum of ${MAX_SONG_TOTAL_EFFECTS} live effects (${fxUsage.effects})`);
    }
    if (fxUsage.reverbs > MAX_SONG_TOTAL_REVERBS) {
      errors.push(`song exceeds maximum of ${MAX_SONG_TOTAL_REVERBS} live reverbs (${fxUsage.reverbs})`);
    }
    if (fxUsage.reverbSeconds > MAX_SONG_TOTAL_REVERB_SECONDS) {
      errors.push(`song exceeds maximum reverb IR budget of ${MAX_SONG_TOTAL_REVERB_SECONDS}s (${Math.round(fxUsage.reverbSeconds * 10) / 10}s)`);
    }
    if (fxUsage.worklets > MAX_SONG_TOTAL_WORKLETS) {
      errors.push(`song exceeds maximum of ${MAX_SONG_TOTAL_WORKLETS} live AudioWorklet nodes (${fxUsage.worklets})`);
    }
  }
  const sections = Array.isArray(song.sections) ? song.sections : [];
  if (song.sections != null && !Array.isArray(song.sections)) errors.push("sections must be an array");
  if (sections.length > MAX_SECTIONS) errors.push(`sections exceeds maximum of ${MAX_SECTIONS}`);
  const sectionIds = new Set<string>();
  let totalSectionSteps = 0;
  for (const [i, s] of sections.slice(0, MAX_SECTIONS).entries()) {
    if (!s || typeof s !== "object" || Array.isArray(s)) {
      errors.push(`sections[${i}]: section must be an object`);
      continue;
    }
    const where = `sections[${i}]${typeof s.id === "string" && s.id ? ` (${sanitizeCliText(s.id, 128)})` : ""}`;
    if (!isSafeSongKey(s.id)) errors.push(`${where}: id is required`);
    else if (sectionIds.has(s.id)) errors.push(`${where}: duplicate id`);
    else sectionIds.add(s.id);
    if (!Number.isInteger(s.bars) || s.bars < 1 || s.bars > MAX_SECTION_BARS) errors.push(`${where}: bars must be an integer between 1 and ${MAX_SECTION_BARS}`);
    const sm = meterError(s.timeSignature, where);
    if (sm) errors.push(sm);
    if (s.bpm !== undefined && s.bpm !== null && !isValidToneBpm(s.bpm)) errors.push(`${where}: bpm must be ${MIN_TONE_BPM}..${MAX_TONE_BPM}`);
    if (s.trackPatterns && typeof s.trackPatterns === "object" && !Array.isArray(s.trackPatterns)) {
      const patternKeys = Object.keys(s.trackPatterns);
      if (patternKeys.length > MAX_TRACKS * 2) {
        errors.push(`${where}: trackPatterns exceeds maximum of ${MAX_TRACKS * 2} entries`);
      }
      for (const key of patternKeys.slice(0, MAX_TRACKS * 2)) {
        if (!ids.has(key)) warnings.push(`${where}: trackPatterns has unknown track "${sanitizeCliText(key, 128)}"`);
        else if (Array.isArray(s.trackPatterns[key])) totalSectionSteps += s.trackPatterns[key].length;
      }
    }
  }
  if (totalSectionSteps > MAX_SONG_TOTAL_SECTION_STEPS) {
    errors.push(`sections exceed maximum of ${MAX_SONG_TOTAL_SECTION_STEPS} total steps (${totalSectionSteps})`);
  }
  const arrangementIds = Array.isArray(song.arrangement) ? song.arrangement : [];
  if (song.arrangement != null && !Array.isArray(song.arrangement)) errors.push("arrangement must be an array");
  if (arrangementIds.length > MAX_ARRANGEMENT_SECTIONS) errors.push(`arrangement exceeds maximum of ${MAX_ARRANGEMENT_SECTIONS} entries`);
  for (const id of arrangementIds.slice(0, MAX_ARRANGEMENT_SECTIONS)) {
    if (!sectionIds.has(id)) errors.push(`arrangement references unknown section "${sanitizeCliText(String(id), 128)}"`);
  }
  if (sections.length && !(song.arrangement ?? []).length) warnings.push("sections exist but arrangement is empty; only the main patterns play");
  let length: ReturnType<typeof songLength> = { seconds: 0, bars: 0, sections: [] };
  if (!errors.length) {
    try {
      length = songLength(song);
    } catch (err) {
      errors.push((err as Error).message);
    }
  }
  const validSections = sections.filter((s) => s && typeof s === "object" && !Array.isArray(s));
  const meters = [...new Set([song.timeSignature, ...validSections.map((s) => s.timeSignature)].filter(Boolean).map((t) => `${t![0]}/${t![1]}`))];
  return { ok: errors.length === 0, errors, warnings, lengthSec: round(length.seconds, 3), bars: length.bars, tracks: song.tracks?.length ?? 0, sections: sections.length, meters };
}
