/**
 * Input loading, `check` and `render` for the CLI. Strudel code renders via a
 * variant of upstream renderPatternAudio that returns PCM; .omnisynth.json
 * songs render with the real Tone engine on Tone's OfflineContext.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { SongFile } from "../src/engine/engine.ts";
import { fetchChannels, openRenderHost, type RenderHost } from "./browser.ts";
import { applyFades, integratedLoudness, normalizeLoudness, round, samplePeak, toDb, type NormalizeReport } from "./dsp.ts";
import { directiveBanks, renderUrlPolicy, resolveBanks } from "./samples.ts";
import { encodeWav, type BitDepth } from "./wav.ts";
import { applyFx, directiveMix, hasOrbitFx, type MixConfig } from "./mixchain.ts";
import { monoBelow } from "./master.ts";

export type LoadedInput =
  | { kind: "strudel"; code: string; source: string }
  | { kind: "tone"; song: SongFile; source: string };

type ProjectFile = SongFile & { strudel?: { code?: string; selected?: boolean } };

export function loadInput(file: string, engine?: "tone" | "strudel"): LoadedInput {
  const text = readFileSync(file, "utf8");
  const ext = extname(file).toLowerCase();
  if (ext === ".json" || file.endsWith(".omnisynth.json")) {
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
      return { kind: "strudel", code: song.strudel!.code!, source: file };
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
  const meter = song.timeSignature ?? [4, 4];
  if (song.sections != null && !Array.isArray(song.sections)) throw new Error("song.sections must be an array");
  if (song.arrangement != null && !Array.isArray(song.arrangement)) throw new Error("song.arrangement must be an array");
  const byId = new Map((song.sections ?? []).map((s) => [s.id, s]));
  const arrangement = song.arrangement ?? [];
  const unknown = arrangement.filter((id) => !byId.has(id));
  if (unknown.length) throw new Error(`arrangement references unknown section(s): ${unknown.join(", ")}`);
  const order = arrangement;
  if (!order.length) return { seconds: fallbackBars * secondsPerBar(bpm, meter), bars: fallbackBars, sections: [] };
  let t = 0;
  let bars = 0;
  const sections = order.map((id) => {
    const s = byId.get(id)!;
    if (!Number.isInteger(s.bars) || s.bars < 1) throw new Error(`section "${id}" must have a positive integer bars count (got ${JSON.stringify(s.bars)})`);
    const m = s.timeSignature ?? meter;
    const b = s.bpm ?? bpm;
    const seconds = s.bars * secondsPerBar(b, m);
    const entry = { id, bars: s.bars, meter: m, bpm: b, start: round(t, 3), seconds: round(seconds, 3) };
    t += seconds;
    bars += s.bars;
    return entry;
  });
  return { seconds: t, bars, sections };
}

/** Override a song's tempo; section tempos scale by the same ratio so tempo changes are kept. */
export function withSongTempo(song: SongFile, bpm: number): SongFile {
  const ratio = bpm / (song.bpm || 120);
  return { ...song, bpm, sections: (song.sections ?? []).map((s) => (s.bpm ? { ...s, bpm: Math.round(s.bpm * ratio * 1000) / 1000 } : s)) };
}

export function withSongMeter(song: SongFile, meter: [number, number]): SongFile {
  return { ...song, timeSignature: meter };
}

/** Static hints for mistakes that evaluate fine but play nothing. */
export function lintStrudel(code: string): string[] {
  const hints: string[] = [];
  if (/\.(pianoroll|punchcard|scope|spiral)\(/.test(code)) hints.push("visual functions are ignored when rendering");
  if (/note\(\s*["'`][^)]*\)[^\n;]*?\.add\(\s*-?\d/.test(code)) hints.push("note(…).add(12) does not transpose by semitones in Strudel; use .add(note(12)) or .transpose(12) (n(…).add(12) adds scale steps)");
  if (/(voicing\(\)|\.legato\(\s*[1-9])[^\n;,]*\.mask\(/.test(code)) hints.push(".mask() only gates where events start: a whole-bar note that starts in an unmasked step plays for the whole bar. Cut long notes first with .struct(\"x*16\") or .segment(16), then .mask(…)");
  if (/s\(\s*["'`]gm_[^)]*\)[^\n;]*\.(shape|distort)\(/.test(code)) hints.push("gm_* soundfont voices barely respond to .shape/.distort when rendered; for upper harmonics use the render mix chain on that orbit (// @mix {\"orbits\":{\"N\":{\"exciter\":{…}}}} or \"saturate\")");
  if (/\.nudge\(/.test(code)) hints.push(".nudge() shifts samples only (superdough's sampler), not synths or soundfonts; use .late()/.early() with a number or stepwise pattern for timing");
  if (/\.(late|early)\(\s*(rand|perlin|sine|cosine|saw|square|tri|irand)\b/.test(code)) hints.push(".late/.early with a continuous signal (rand, perlin…) is sampled per query, not per note, so offline renders shift whole spans by one value; use a stepwise pattern such as .late(\"<0 0.01 0.005>\") for humanized timing");
  const quoted = QUOTED_STRING_METHOD.exec(code);
  if (quoted) hints.push(`${quoted[0].trim()}…: double-quoted strings are mini-notation patterns in Strudel, not JS strings, so .${quoted[1]} fails at runtime ("pat.${quoted[1]} is not a function"). Use single quotes for plain strings in helpers (backticks are mini-notation too): 'a b'.${quoted[1]}(…)`);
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
  for (const m of code.matchAll(/chord\(\s*([A-Za-z_$][\w$]*)\s*\)/g)) {
    const def = new RegExp(`(?:const|let|var)\\s+${m[1].replace(/\$/g, "\\$")}\\s*=\\s*(["'\`])([^"'\`]*)\\1`).exec(code);
    if (def) sources.push(def[2]);
  }
  const symbols = new Set<string>();
  for (const src of sources) {
    for (const token of src.split(/[\s<>[\]{}(),|!@*%?~]+/)) {
      const t = token.replace(/:\d+$/, "").trim();
      if (/^[A-Ga-g][#b]?(?:$|(?:m(?:aj)?|maj|sus|dim|aug|alt|add|\^|\d|\(|[+#b°ø-])[A-Za-z0-9+#b°ø()^/-]*)$/.test(t) && !/^[a-g][#b]?-?\d+$/.test(t)) symbols.add(t);
    }
  }
  return [...symbols];
}

/** Meter from a `// @meter 11/8` directive comment. */
export function directiveMeter(code: string): [number, number] | undefined {
  const m = /^\s*\/\/\s*@meter\s+(\d+)\s*\/\s*(\d+)/m.exec(code);
  return m ? [Number(m[1]), Number(m[2])] : undefined;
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
  // Only CLI --samples origins (never untrusted // @samples directives in code) may opt into non-https or internal hosts.
  const userSources = resolveBanks(opts.samples ?? []);
  const host = opts.host ?? (await openRenderHost({ seed: opts.seed, offline: opts.offline, log: opts.log, allowUrl: renderUrlPolicy(userSources), userSources }));
  try {
    const banks = resolveBanks([...(opts.samples ?? []), ...directiveBanks(code)]);
    // Model- or user-supplied code can loop forever; the watchdog bounds the check like a render.
    const failuresBefore = host.stats.failures.length;
    const cacheWarningsBefore = host.stats.cacheWarnings.length;
    const report = (await withWatchdog(host.page.evaluate((o) => window.omnisynthRender.check(o), { code, cps: opts.cps, cycles: opts.cycles ?? 8, banks, seed: opts.seed ?? 0, chords: chordSymbols(code) }) as Promise<CheckReport>, { out: "", timeoutMs: 120_000 }, "check", host)) as CheckReport;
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

/** Reject if a render takes longer than the watchdog allows (never hang). */
export async function withWatchdog<T>(work: Promise<T>, opts: RenderOptions, what: string, host?: RenderHost): Promise<T> {
  const audioSeconds = (opts.seconds ?? 60) + (opts.tail ?? 0);
  const limit = opts.timeoutMs ?? 300_000 + audioSeconds * 6000;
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
  path: string;
  durationSec: number;
  sampleRate: number;
  channels: number;
  bitDepth: number;
  peakDb: number;
  lufs: number;
  normalize?: NormalizeReport;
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
  /** Notes that did not sound, by sound name (sample failed to load or decode, bad parameters…). */
  dropped?: Array<{ sound: string; count: number; reason: string }>;
  sections?: ReturnType<typeof songLength>["sections"];
  output?: FileReport;
  stems?: Array<FileReport & { orbit: number; events: number }>;
  /** What the mix chain did, per orbit and on the master. */
  mix?: { source: "--mix" | "@mix" | "--mono-below"; orbits: Record<string, string[]>; master: string[] };
  cache: { hits: number; misses: number; failures: string[]; cacheWarnings: string[] };
  logs?: string[];
  renderMs: number;
}

function finish(channels: Float32Array[], sampleRate: number, path: string, opts: RenderOptions, master?: Float32Array): { report: FileReport; envelope?: Float32Array } {
  applyFades(channels, sampleRate, opts.fadeIn ?? 0, opts.fadeOut ?? 0);
  let normalize: NormalizeReport | undefined;
  let envelope: Float32Array | undefined;
  if (master) {
    // Stems get the mix's exact per-sample gain (normalize gain and limiter), so they sum to it.
    for (const c of channels) for (let i = 0; i < c.length; i++) c[i] *= master[i] ?? 1;
  } else if (opts.normalize !== undefined) {
    envelope = new Float32Array(channels[0].length).fill(1);
    normalize = normalizeLoudness(channels, sampleRate, opts.normalize, opts.ceiling ?? -1, envelope);
  }
  mkdirSync(dirname(path), { recursive: true });
  // Anything still above full scale here (an unnormalized render, a mix chain that boosted it,
  // or a stem whose peaks other stems cancel in the mix) would clip in integer WAV, so it is
  // written as 32-bit float instead; the report says so.
  let bitDepth: BitDepth = opts.bitDepth ?? 16;
  if (bitDepth !== 32 && samplePeak(channels) > 1) bitDepth = 32;
  writeFileSync(path, encodeWav(channels, sampleRate, bitDepth));
  return {
    report: {
      path,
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

export function stemPath(out: string, orbit: number): string {
  const ext = extname(out) || ".wav";
  return join(dirname(out), `${basename(out, ext)}.orbit${orbit}${ext}`);
}

/** `track.stems.json` beside `track.wav`: which stems this render produced (mixcheck reads it). */
export function stemManifestPath(out: string): string {
  const ext = extname(out) || ".wav";
  return join(dirname(out), `${basename(out, ext)}.stems.json`);
}

/** `// @intent ratchets, swing` directives: deliberate choices mixcheck should not flag. */
export function directiveIntent(code: string): string[] {
  return [...code.matchAll(/^\s*\/\/\s*@intent\s+(.+)$/gm)].flatMap((m) => m[1].split(/[\s,]+/)).map((x) => x.trim().toLowerCase()).filter(Boolean);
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
    recorded = (JSON.parse(readFileSync(manifestPath, "utf8")) as { stems?: typeof recorded }).stems ?? [];
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const st of recorded) {
    if (!st || !Number.isInteger(st.orbit) || produced.includes(st.orbit as number)) continue;
    const path = stemPath(out, st.orbit as number);
    if (st.file !== basename(path) || !existsSync(path)) continue;
    rmSync(path, { force: true });
    removed.push(basename(path));
  }
  return removed;
}

export async function renderInput(input: LoadedInput, opts: RenderOptions): Promise<RenderReport> {
  const started = Date.now();
  const seed = opts.seed ?? 0;
  const sampleRate = opts.sampleRate ?? 48000;
  if (sampleRate < 8000 || sampleRate > 192000 || !Number.isInteger(sampleRate)) throw new Error("--sample-rate must be an integer between 8000 and 192000");
  const userSources = resolveBanks(opts.samples ?? []);
  const host = opts.host ?? (await openRenderHost({ seed, offline: opts.offline, log: opts.log, allowUrl: renderUrlPolicy(userSources), userSources }));
  const cache = () => ({ hits: host.stats.hits, misses: host.stats.misses, failures: [...host.stats.failures], cacheWarnings: [...host.stats.cacheWarnings] });
  try {
    await host.fresh();
    if (input.kind === "strudel") {
      const banks = resolveBanks([...(opts.samples ?? []), ...directiveBanks(input.code)]);
      let cps = opts.cps;
      if (cps === undefined && opts.bpm !== undefined) {
        const meter = opts.meter ?? [4, 4];
        cps = opts.bpm / 60 / ((meter[0] * 4) / meter[1]);
      }
      const request = { code: input.code, cps, seconds: opts.seconds, cycles: opts.cycles, start: startSeconds(opts, cps), tail: opts.tail ?? 0, sampleRate, seed, banks, maxPolyphony: opts.maxPolyphony };
      const r = await withWatchdog(host.page.evaluate((o) => window.omnisynthRender.renderStrudel(o), { id: "main", ...request }) as Promise<StrudelResult>, opts, "render", host);
      if (!r.ok) return { ok: false, error: r.error ? explainError(r.error, input.code) : r.error, engine: "strudel", input: input.source, seed, cache: cache(), logs: r.logs, renderMs: Date.now() - started };
      let mix = await fetchChannels(host.page, "main", r.frames);
      // Free the page-side PCM now: a shared host keeps the page for later checks.
      await host.page.evaluate((i) => window.omnisynthRender.release(i), "main");
      const logs = [...r.logs];
      const mixConfig = opts.mix ?? directiveMix(input.code);
      const mixSource: "--mix" | "@mix" | "--mono-below" = opts.mix ? "--mix" : mixConfig ? "@mix" : "--mono-below";
      const mixDone: NonNullable<RenderReport["mix"]> = { source: mixSource, orbits: {}, master: [] };
      for (const k of Object.keys(mixConfig?.orbits ?? {})) if (!r.orbits.includes(Number(k))) logs.push(`mix chain: orbit ${k} has no events in this render; its settings were skipped`);
      // Orbit settings and --stems both need each orbit rendered on its own. Each renders in a
      // fresh page (no audio nodes shared across contexts) with the same voice indexes and
      // random streams as the mix.
      const stemAudio: Array<{ orbit: number; channels: Float32Array[]; events: number }> = [];
      // Per-orbit passes apply a voice limit on their own, so with a finite limit their sum would
      // keep voices the main render stole.
      if (hasOrbitFx(mixConfig) && r.maxPolyphony != null && Number.isFinite(r.maxPolyphony) && r.maxPolyphony > 0 && r.maxPolyphony < 1e9) throw new Error("orbit mix-chain settings cannot be combined with --max-polyphony / setMaxPolyphony(): each orbit would apply the voice limit on its own; use master settings, or render without a voice limit");
      if (opts.stems || hasOrbitFx(mixConfig)) {
        for (const orbit of r.orbits) {
          await host.fresh();
          const s = await withWatchdog(host.page.evaluate((o) => window.omnisynthRender.renderStrudel(o), { id: "stem", ...request, orbit }) as Promise<StrudelResult>, opts, `stem ${orbit}`, host);
          if (!s.ok) throw new Error(`stem for orbit ${orbit} failed: ${s.error}`);
          const channels = await fetchChannels(host.page, "stem", s.frames);
          await host.page.evaluate((i) => window.omnisynthRender.release(i), "stem");
          stemAudio.push({ orbit, channels, events: s.events });
          logs.push(...s.logs.filter((l) => !logs.includes(l)));
        }
      }
      if (hasOrbitFx(mixConfig)) {
        // Process each orbit, then the mix is the sum of the processed stems.
        for (const st of stemAudio) {
          const fx = mixConfig!.orbits![String(st.orbit)];
          if (fx) mixDone.orbits[String(st.orbit)] = applyFx(st.channels, sampleRate, fx);
        }
        mix = mix.map((c, ch) => {
          const sum = new Float32Array(c.length);
          for (const st of stemAudio) {
            const src = st.channels[ch] ?? st.channels[0];
            for (let i = 0; i < sum.length && i < src.length; i++) sum[i] += src[i];
          }
          return sum;
        });
      }
      if (mixConfig?.master) mixDone.master.push(...applyFx(mix, sampleRate, mixConfig.master));
      if (opts.monoBelow) {
        monoBelow(mix, sampleRate, opts.monoBelow);
        mixDone.master.push(`mono below ${opts.monoBelow} Hz (--mono-below)`);
      }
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
        writeFileSync(
          stemManifestPath(opts.out),
          JSON.stringify({ mix: basename(opts.out), source: basename(input.source), seed, sampleRate, intent: directiveIntent(input.code), masterProcessing: mixDone.master.length > 0, stems: stems.map((st) => ({ orbit: st.orbit, file: basename(st.path), events: st.events, lufs: st.lufs, bitDepth: st.bitDepth })) }, null, 2) + "\n",
        );
      } else if (existsSync(stemManifestPath(opts.out))) {
        // Only clean up stems an earlier render recorded in its manifest; never delete
        // look-alike files this renderer has no record of writing.
        const removed = removeStaleStems(opts.out, []);
        if (removed.length) logs.push(`removed stems from an earlier render that this one did not produce: ${removed.join(", ")}`);
        rmSync(stemManifestPath(opts.out), { force: true });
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
        ...(r.stolenVoices ? { stolenVoices: r.stolenVoices } : {}),
        ...{ ...(r.skippedVoices ? { skippedVoices: r.skippedVoices } : {}), ...(r.skippedVoices || droppedSummary(logs).length ? { dropped: droppedSummary(logs) } : {}) },
        output,
        ...(opts.stems ? { stems } : {}),
        ...(mixConfig || opts.monoBelow ? { mix: mixDone } : {}),
        cache: cache(),
        logs,
        renderMs: Date.now() - started,
      };
    }
    // Tone song
    if (opts.cycles !== undefined) throw new Error("--cycles applies to Strudel; use --seconds (or omit it to render the whole arrangement) for Tone songs");
    if (opts.stems) throw new Error("--stems is supported for Strudel orbits only");
    if (hasOrbitFx(opts.mix)) throw new Error("mix-chain orbit settings apply to Strudel orbits only; use \"master\" settings for Tone songs");
    let song = input.song;
    if (opts.bpm !== undefined) song = withSongTempo(song, opts.bpm);
    if (opts.meter) song = withSongMeter(song, opts.meter);
    const length = songLength(song);
    const seconds = opts.seconds ?? length.seconds;
    if (opts.fromCycle !== undefined) throw new Error("--from-cycle applies to Strudel; use --start <seconds> for Tone songs");
    const start = Math.max(0, opts.start ?? 0);
    const total = start + seconds + (opts.tail ?? 0);
    const r = await withWatchdog(
      host.page.evaluate((o) => window.omnisynthRender.renderTone(o), { id: "tone", song, seconds: total, sampleRate, seed }) as Promise<{ ok: boolean; error: string | null; frames: number; totalBars: number; logs: string[] }>,
      { ...opts, seconds: total },
      "Tone render",
      host,
    );
    if (!r.ok) return { ok: false, error: r.error, engine: "tone", input: input.source, seed, cache: cache(), logs: r.logs, renderMs: Date.now() - started };
    let mix = await fetchChannels(host.page, "tone", r.frames);
    await host.page.evaluate(() => window.omnisynthRender.release("tone"));
    // The Tone engine cannot seek, so a range renders from the top and is trimmed.
    const skip = Math.round(start * sampleRate);
    if (skip) mix = mix.map((c) => c.slice(skip));
    const toneMix: RenderReport["mix"] = opts.mix?.master || opts.monoBelow ? { source: opts.mix ? "--mix" : "--mono-below", orbits: {}, master: [] } : undefined;
    if (opts.mix?.master) toneMix!.master.push(...applyFx(mix, sampleRate, opts.mix.master));
    if (opts.monoBelow) {
      monoBelow(mix, sampleRate, opts.monoBelow);
      toneMix!.master.push(`mono below ${opts.monoBelow} Hz (--mono-below)`);
    }
    const output = finish(mix, sampleRate, opts.out, opts).report;
    return { ok: true, engine: "tone", input: input.source, seed, bpm: song.bpm, ...(start ? { start } : {}), sections: length.sections, output, ...(toneMix ? { mix: toneMix } : {}), cache: cache(), logs: r.logs, renderMs: Date.now() - started };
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
export function validateSong(song: SongFile, instruments: string[]): { ok: boolean; errors: string[]; warnings: string[]; lengthSec: number; bars: number; tracks: number; sections: number; meters: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (typeof song !== "object" || !song) return { ok: false, errors: ["song is not an object"], warnings, lengthSec: 0, bars: 0, tracks: 0, sections: 0, meters: [] };
  if (song.customPatches != null && !Array.isArray(song.customPatches)) errors.push("customPatches must be an array");
  const patches = (Array.isArray(song.customPatches) ? song.customPatches : []) as unknown[];
  patches.forEach((p, i) => {
    if (!p || typeof p !== "object") errors.push(`customPatches[${i}]: patch must be an object`);
  });
  const known = new Set([...instruments, ...patches.flatMap((p) => (p && typeof p === "object" && typeof (p as { id?: unknown }).id === "string" ? [(p as { id: string }).id] : []))]);
  if (typeof song.bpm !== "number" || song.bpm < 40 || song.bpm > 300) errors.push(`bpm must be 40..300, got ${song.bpm}`);
  const m = meterError(song.timeSignature, "song");
  if (m) errors.push(m);
  if (!Array.isArray(song.tracks) || !song.tracks.length) errors.push("tracks must be a non-empty array");
  const ids = new Set<string>();
  for (const [i, t] of (Array.isArray(song.tracks) ? song.tracks : []).entries()) {
    const where = `tracks[${i}]${t?.id ? ` (${t.id})` : ""}`;
    if (!t?.id) errors.push(`${where}: id is required`);
    else if (ids.has(t.id)) errors.push(`${where}: duplicate id`);
    else ids.add(t.id);
    if (!known.has(t?.instrument)) errors.push(`${where}: unknown instrument "${t?.instrument}"`);
    if (!t?.pattern || !Array.isArray(t.pattern.notes)) errors.push(`${where}: pattern.notes must be an array`);
    else if (!t.pattern.notes.length) warnings.push(`${where}: empty pattern`);
    if (t?.pattern?.subdivision && !SUBDIVISIONS.has(t.pattern.subdivision)) errors.push(`${where}: subdivision must be 4n, 8n, 16n or 32n`);
  }
  const sections = Array.isArray(song.sections) ? song.sections : [];
  if (song.sections != null && !Array.isArray(song.sections)) errors.push("sections must be an array");
  const sectionIds = new Set<string>();
  for (const [i, s] of sections.entries()) {
    const where = `sections[${i}]${s?.id ? ` (${s.id})` : ""}`;
    if (!s?.id) errors.push(`${where}: id is required`);
    else if (sectionIds.has(s.id)) errors.push(`${where}: duplicate id`);
    else sectionIds.add(s.id);
    if (!Number.isInteger(s?.bars) || s.bars < 1) errors.push(`${where}: bars must be a positive integer`);
    const sm = meterError(s?.timeSignature, where);
    if (sm) errors.push(sm);
    if (s?.bpm !== undefined && s.bpm !== null && (typeof s.bpm !== "number" || s.bpm < 40 || s.bpm > 300)) errors.push(`${where}: bpm must be 40..300`);
    for (const key of Object.keys(s?.trackPatterns ?? {})) if (!ids.has(key)) warnings.push(`${where}: trackPatterns has unknown track "${key}"`);
  }
  const arrangementIds = Array.isArray(song.arrangement) ? song.arrangement : [];
  if (song.arrangement != null && !Array.isArray(song.arrangement)) errors.push("arrangement must be an array");
  for (const id of arrangementIds) if (!sectionIds.has(id)) errors.push(`arrangement references unknown section "${id}"`);
  if (sections.length && !(song.arrangement ?? []).length) warnings.push("sections exist but arrangement is empty; only the main patterns play");
  const length = errors.length ? { seconds: 0, bars: 0, sections: [] } : songLength(song);
  const meters = [...new Set([song.timeSignature, ...sections.map((s) => s.timeSignature)].filter(Boolean).map((t) => `${t![0]}/${t![1]}`))];
  return { ok: errors.length === 0, errors, warnings, lengthSec: round(length.seconds, 3), bars: length.bars, tracks: song.tracks?.length ?? 0, sections: sections.length, meters };
}
