/**
 * Mastering a whole song: render it with the changes asked of single parts,
 * place recorded voices on top, sharpen the hits that should snap, then run
 * the measured mastering chain. The desktop export and `omnisynth master
 * song.omnisynth` both come through here, so they produce the same file.
 */
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SongFile } from "../src/engine/engine.ts";
import { EXPORT_RATE, MAX_EXPORT_SECONDS, PLAY_DELAY_SECONDS } from "../shared/audio-track.ts";
import { describeMaster, MASTER_CEILING_DB, MAX_MASTER_VOICES, masterParts, moveFor, songForMaster, type MasterPart, type MasterSettings } from "../shared/mastering.ts";
import { masterLatency, RING_SECONDS, withEnding } from "../shared/song-ending.ts";
import { decodeAudioFile, decodedPcmBytes, maxDecodedBytes } from "./analyze.ts";
import { openRenderHost, type RenderHost } from "./browser.ts";
import { applyGain, clampFiniteSample, integratedLoudness, round } from "./dsp.ts";
import { applyEq, master, normalizeForExport, type EqBand } from "./master.ts";
import { applyFx } from "./mixchain.ts";
import { renderInput, songLength, validateSong } from "./render.ts";
import { applyFiltersChunk, butterworth, createFilterState } from "./spectrum.ts";

export interface Voice { id?: string; name: string; channels: Float32Array[] }

export interface SongMasterReport {
  lufs: number;
  truePeakDb: number;
  /** What was done, in plain words, most important first. */
  changes: string[];
  warnings: string[];
  /** Singing against the music while someone sings, in dB, before any change was made to it. */
  vocalBalanceDb?: number;
  /** The measured chain's own account, for people who want the numbers. */
  details: string[];
}

/**
 * Accumulate transient lift from `source` into `target` in place (O(1) extra memory).
 * Supports `target === source` because each sample `i` is read before it is updated.
 */
function addHitLiftInto(target: Float32Array[], source: Float32Array[], sampleRate: number, amount: number): void {
  const rise = (ms: number) => 1 - Math.exp(-1000 / (ms * sampleRate));
  const fastUp = rise(0.3), slowUp = rise(15), fall = rise(60), glide = rise(0.5);
  const frames = Math.min(target[0]?.length ?? 0, source[0]?.length ?? 0);
  let fast = 0, slow = 0, gain = 0;
  for (let i = 0; i < frames; i++) {
    let level = 0;
    for (const channel of source) level = Math.max(level, Math.abs(channel[i]));
    fast += (level - fast) * (level > fast ? fastUp : fall);
    slow += (level - slow) * (level > slow ? slowUp : fall);
    const ahead = fast > 1e-4 ? 20 * Math.log10(fast / Math.max(slow, fast / 16)) : 0;
    // Up to 7 dB, reached smoothly so the change of gain is not a click of its own.
    gain += (10 ** (Math.min(7, ahead * 0.7) * Math.max(0, Math.min(1, amount)) / 20) - 1 - gain) * glide;
    for (let c = 0; c < target.length; c++) {
      const from = source[c] ?? source[0];
      if (from) target[c][i] += from[i] * gain;
    }
  }
}

/**
 * Lift the start of every hit and leave its body alone: the gain follows how
 * far a fast envelope runs ahead of a slow one. Returns only what was added.
 */
export function hitLift(channels: Float32Array[], sampleRate: number, amount: number): Float32Array[] {
  const frames = channels[0]?.length ?? 0;
  const out = channels.map(() => new Float32Array(frames));
  addHitLiftInto(out, channels, sampleRate, amount);
  return out;
}

function mixMonoChunk(channels: Float32Array[], start: number, len: number, out: Float32Array): void {
  if (channels.length === 0 || len === 0) {
    out.fill(0, 0, len);
    return;
  }
  if (channels.length === 1) {
    const c = channels[0];
    for (let i = 0; i < len; i++) out[i] = clampFiniteSample(c[start + i]);
    return;
  }
  const inv = 1 / channels.length;
  for (let i = 0; i < len; i++) {
    let sum = 0;
    for (let ch = 0; ch < channels.length; ch++) sum += clampFiniteSample(channels[ch][start + i]);
    out[i] = sum * inv;
  }
}

/** How loud singing is against the music in the range where words live, only while someone sings. */
export function vocalBalance(voice: Float32Array[], music: Float32Array[], sampleRate: number): number | null {
  const total = Math.min(voice[0]?.length ?? 0, music[0]?.length ?? 0);
  const block = Math.round(sampleRate * 0.4);
  if (block <= 0 || total < block) return null;
  const band = [...butterworth("highpass", 300, sampleRate, 2), ...butterworth("lowpass", 5000, sampleRate, 2)];
  const voiceState = createFilterState(band);
  const musicState = createFilterState(band);
  const sung = new Float32Array(block);
  const played = new Float32Array(block);
  const levels: Array<[number, number]> = [];
  for (let from = 0; from + block <= total; from += block) {
    mixMonoChunk(voice, from, block, sung);
    applyFiltersChunk(sung, band, voiceState, block);
    mixMonoChunk(music, from, block, played);
    applyFiltersChunk(played, band, musicState, block);
    let v = 0, m = 0;
    for (let i = 0; i < block; i++) { v += sung[i] ** 2; m += played[i] ** 2; }
    levels.push([v / block, m / block]);
  }
  const loudest = levels.reduce((most, [v]) => Math.max(most, v), 0);
  if (loudest < 1e-7) return null;
  let v = 0, m = 0;
  for (const [a, b] of levels) if (a > loudest / 100) { v += a; m += b; }
  return m > 1e-9 ? round(10 * Math.log10(v / m), 1) : null;
}

/** Singing further under the music than this is hard to follow, so it is brought up unless the artist said otherwise. */
const BURIED_DB = -7;
const MAX_RESCUE_DB = 4;

function addInto(mix: Float32Array[], channels: Float32Array[], gain = 1): void {
  mix.forEach((target, side) => {
    const from = channels[side] ?? channels[0];
    for (let i = 0, end = Math.min(target.length, from.length); i < end; i++) target[i] += from[i] * gain;
  });
}

/** Exactly two channels of `frames` samples. */
function fit(channels: Float32Array[], frames: number): Float32Array[] {
  return [0, 1].map((side) => {
    const out = new Float32Array(frames);
    const from = channels[side] ?? channels[0];
    if (from) out.set(from.subarray(0, frames));
    return out;
  });
}

function fitInto(target: Float32Array[], channels: Float32Array[], frames: number): void {
  for (let side = 0; side < 2; side++) {
    const out = target[side];
    out.fill(0);
    const from = channels[side] ?? channels[0];
    if (from) out.set(from.subarray(0, frames));
  }
}

function fadeEnd(channels: Float32Array[], sampleRate: number, seconds: number): void {
  for (const channel of channels) {
    const fade = Math.min(channel.length, Math.round(seconds * sampleRate));
    for (let i = 1; i <= fade; i++) channel[channel.length - i] *= (i - 1) / fade;
  }
}

/** Whole-song settings and the measured chain. Works on any finished audio, in place. */
export function finishMix(channels: Float32Array[], sampleRate: number, settings: MasterSettings): Pick<SongMasterReport, "lufs" | "truePeakDb" | "warnings" | "details"> {
  if (settings.width !== 1) applyFx(channels, sampleRate, { width: settings.width });
  const tone: EqBand[] = [];
  if (settings.low) tone.push({ type: "lowshelf", hz: 120, db: settings.low });
  if (settings.high) tone.push({ type: "highshelf", hz: 5000, db: settings.high });
  const result = master(channels, sampleRate, {
    lufs: settings.lufs, // The limiter can land a few hundredths over, and the promise is a peak under the ceiling.
    ceilingDb: MASTER_CEILING_DB - 0.05, tone, recordPlan: false,
    preserveDynamics: settings.dynamics === "open",
    // Starter drums peak far above the music, so 2 dB leaves a song noticeably quieter than others on a playlist.
    // Someone who asks for a louder song accepts less punch, so that has no budget. Nobody else pays for it.
    ...(settings.dynamics === "open" ? { limitDb: 2 } : settings.lufs > -14 ? { loudnessFirst: true } : { limitDb: 6 }),
  });
  const warnings: string[] = [];
  if (settings.lufs - result.outputLufs > 1) warnings.push(`It stops at ${result.outputLufs} LUFS, short of ${settings.lufs}, because going louder would flatten the hits. Ask for “louder” to push it anyway.`);
  if (settings.lufs > -14 && result.limiterDb > 6) warnings.push("At this loudness the hits lose some of their punch.");
  return { lufs: result.outputLufs, truePeakDb: result.outputTruePeakDb, warnings, details: result.changes };
}

export interface SongMasterOptions {
  settings: MasterSettings;
  voices?: Voice[];
  /** Render exactly this long and add no ending. The app has already placed one. */
  seconds?: number;
  fade?: number;
  /** Also return the song as it is, unmastered but equally loud, to compare with. */
  before?: boolean;
  /** Never use the network, not even to fetch a missing browser. */
  offline?: boolean;
  log?: (message: string) => void;
}

const MAX_MASTER_SONG_TRACKS = 64;
const MAX_MASTER_AUDIO_TRACKS = 32;

/** Validate Tone song structure and resource bounds before running `withEnding()` or `masterParts()`. */
export function assertValidMasterSong(source: SongFile): void {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    throw new Error("invalid Tone song: expected a JSON object");
  }
  if (!Array.isArray(source.tracks)) {
    throw new Error("invalid Tone song: tracks must be an array");
  }
  if (source.tracks.length > MAX_MASTER_SONG_TRACKS) {
    throw new Error(`invalid Tone song: tracks exceeds maximum of ${MAX_MASTER_SONG_TRACKS}`);
  }
  if (source.audioTracks != null) {
    if (!Array.isArray(source.audioTracks)) {
      throw new Error("invalid Tone song: audioTracks must be an array");
    }
    if (source.audioTracks.length > MAX_MASTER_AUDIO_TRACKS) {
      throw new Error(`invalid Tone song: audioTracks exceeds maximum of ${MAX_MASTER_AUDIO_TRACKS}`);
    }
    for (let i = 0; i < source.audioTracks.length; i++) {
      const entry = source.audioTracks[i] as unknown;
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error(`invalid Tone song: audioTracks[${i}] must be an object`);
      }
    }
  }
  if (source.tracks.length > 0) {
    const instruments = source.tracks
      .map((track) => (track && typeof track === "object" && typeof track.instrument === "string" ? track.instrument : ""))
      .filter(Boolean);
    const checked = validateSong({ ...source, customPatches: [] }, instruments, { skipFxBudget: true });
    if (!checked.ok) {
      throw new Error(`invalid Tone song: ${checked.errors[0]}`);
    }
  } else {
    songLength(source, 16);
  }
}

export async function masterSong(source: SongFile, options: SongMasterOptions): Promise<{ channels: Float32Array[]; before?: Float32Array[]; sampleRate: number; parts: MasterPart[]; report: SongMasterReport }> {
  assertValidMasterSong(source);
  const { settings, voices = [], log = () => {} } = options;
  if (voices.length > MAX_MASTER_VOICES) {
    throw new Error(`too many voice recordings (maximum ${MAX_MASTER_VOICES})`);
  }
  const pcmBudget = maxDecodedBytes();
  let voiceBytes = 0;
  for (const voice of voices) {
    voiceBytes += decodedPcmBytes(voice.channels);
    if (voiceBytes > pcmBudget) {
      throw new Error(`decoded voice audio exceeds maximum budget (${Math.max(1, Math.round(pcmBudget / (1024 * 1024)))} MiB)`);
    }
  }
  const sampleRate = EXPORT_RATE;
  const ended = options.seconds === undefined ? withEnding(source, 0) : source;
  const seconds = options.seconds ?? Math.min(MAX_EXPORT_SECONDS, songLength(source, 16).seconds + (ended === source ? 0 : RING_SECONDS));
  if (!(seconds > 0) || seconds > MAX_EXPORT_SECONDS) throw new Error("Songs up to 15 minutes can be mastered.");
  const fade = options.fade ?? (ended === source ? 0.05 : 1);
  const frames = Math.round(seconds * sampleRate);
  const fittedStereoBytes = frames * 2 * Float32Array.BYTES_PER_ELEMENT;
  let retainedPcmBytes = voiceBytes;
  const reservePcm = (bytes: number): number => {
    const remaining = pcmBudget - retainedPcmBytes;
    if (bytes > remaining) {
      throw new Error(`decoded audio exceeds maximum budget (${Math.max(1, Math.round(pcmBudget / (1024 * 1024)))} MiB)`);
    }
    return remaining;
  };
  const { song, hits, punch } = songForMaster(ended, settings);
  const parts = masterParts(source, voices);
  const scratch = mkdtempSync(join(tmpdir(), "omnisynth-master-"));
  if (process.platform !== "win32") chmodSync(scratch, 0o700);
  let host: RenderHost | undefined;
  const render = async (what: SongFile, name: string, opts: { retain?: boolean } = {}): Promise<Float32Array[]> => {
    const retain = opts.retain ?? true;
    const remaining = reservePcm(fittedStereoBytes);
    if (!what.tracks.some((track) => !(track as { muted?: boolean }).muted)) {
      const silent = fit([], frames);
      if (retain) retainedPcmBytes += decodedPcmBytes(silent);
      return silent;
    }
    host ??= await openRenderHost({ seed: 11, offline: options.offline, log });
    const file = join(scratch, `${name}.wav`);
    const made = await renderInput({ kind: "tone", song: what, source: name }, { host, out: file, seconds, start: PLAY_DELAY_SECONDS + masterLatency(what), sampleRate, bitDepth: 32, seed: 11, offline: options.offline });
    if (!made.ok) throw new Error(made.error ?? "The song could not be rendered.");
    // A master with notes missing is not the song.
    if (made.skippedVoices) {
      const lost = (made.dropped ?? []).map(({ sound }) => String(what.tracks.find((track) => track.id === sound)?.name ?? sound).slice(0, 40));
      const shown = lost.slice(0, 3).join(", ") + (lost.length > 3 ? ` and ${lost.length - 3} more` : "");
      throw new Error(`This song is too big to master in one go: ${made.skippedVoices} notes would be missing${shown ? ` (${shown})` : ""}. Nothing was saved. Remove a reverb or a busy part, or shorten the song, then try again.`);
    }
    if (made.cache.failures.length) throw new Error("Some sounds in this song could not be loaded, so nothing was saved.");
    const decoded = decodeAudioFile(file, { mode: "normalize", maxBytes: remaining }).channels;
    let fitted: Float32Array[];
    if (decoded.length === 2 && decoded[0].length === frames && decoded[1].length === frames) {
      fitted = decoded;
    } else {
      reservePcm(decodedPcmBytes(decoded) + fittedStereoBytes);
      fitted = fit(decoded, frames);
    }
    if (retain) retainedPcmBytes += decodedPcmBytes(fitted);
    return fitted;
  };
  try {
    const changes = describeMaster(settings, parts);
    log("rendering the song…");
    const mix = await render(song, "song");
    let before: Float32Array[] | undefined;
    if (options.before) {
      if (song.tracks.some((track, i) => track !== ended.tracks[i])) {
        before = await render(ended, "before");
      } else {
        reservePcm(fittedStereoBytes);
        before = mix.map((channel) => channel.slice());
        retainedPcmBytes += decodedPcmBytes(before);
      }
      for (const voice of voices) addInto(before, voice.channels);
      fadeEnd(before, sampleRate, fade);
    }
    if (hits) {
      log("sharpening the hits…");
      addHitLiftInto(mix, await render(hits, "hits", { retain: false }), sampleRate, punch);
    }
    let balance: number | undefined;
    if (voices.length) {
      reservePcm(fittedStereoBytes);
      const all = fit([], frames);
      retainedPcmBytes += decodedPcmBytes(all);
      let sung: Float32Array[] | undefined;
      for (const voice of voices) {
        const move = moveFor(settings, { id: voice.id ?? voice.name, name: voice.name, group: "vocals" });
        if (!move.bright && !move.punch) {
          addInto(all, voice.channels, move.gain ? 10 ** (move.gain / 20) : 1);
          continue;
        }
        if (!sung) {
          reservePcm(fittedStereoBytes);
          sung = fit([], frames);
          retainedPcmBytes += decodedPcmBytes(sung);
        }
        fitInto(sung, voice.channels, frames);
        if (move.bright) applyEq(sung, sampleRate, [{ type: "highshelf", hz: 4500, db: move.bright }]);
        if (move.gain) applyGain(sung, 10 ** (move.gain / 20));
        if (move.punch) addHitLiftInto(sung, sung, sampleRate, move.punch);
        addInto(all, sung);
      }
      if (sung) retainedPcmBytes -= decodedPcmBytes(sung);
      const measured = vocalBalance(all, mix, sampleRate);
      const asked = settings.parts.some((move) => move.gain && (move.part === "vocals" || voices.some((voice) => move.part === voice.id || move.part === voice.name)));
      let lift = 0;
      if (measured !== null) {
        balance = measured;
        if (!asked && measured < BURIED_DB) {
          lift = round(Math.min(MAX_RESCUE_DB, BURIED_DB - measured), 1);
          changes.unshift(`Vocals: brought up ${lift} dB, because they sat under the music`);
        }
      }
      addInto(mix, all, 10 ** (lift / 20));
      retainedPcmBytes -= decodedPcmBytes(all);
    }
    fadeEnd(mix, sampleRate, fade);
    if (!Number.isFinite(integratedLoudness(mix, sampleRate))) throw new Error("There is nothing to hear in this song.");
    log("mastering…");
    const result = finishMix(mix, sampleRate, settings);
    if (before && Number.isFinite(integratedLoudness(before, sampleRate))) normalizeForExport(before, sampleRate, result.lufs, MASTER_CEILING_DB);
    return { channels: mix, before, sampleRate, parts, report: { ...result, changes, ...(balance === undefined ? {} : { vocalBalanceDb: balance }) } };
  } finally {
    await host?.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}
