/**
 * `omnisynth listen`: audio to text through a multimodal listening model
 * (Gemini). Returns a producer's critique with timestamps and scores, so an
 * agent that cannot hear gets ears.
 *
 * Path 1, Ditto Router: OpenAI-format `input_audio` parts on the heyditto
 * login (cli/ditto.ts). Ditto-funded endpoints may answer 503
 * `managed_media_unavailable` for audio; then:
 * Path 2, Google's Gemini API directly with GEMINI_API_KEY or --key-file
 * (`generateContent`, `inline_data` audio). The key is read once, sent only
 * in the x-goog-api-key header, and redacted from every error.
 */
import { execFileSync } from "node:child_process";
import type { LookupAddress } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { validateServiceBaseUrl } from "../shared/http.ts";
import {
  isInternalHost,
  isInternalIp,
  maxWireBytesForEncoding,
  parseResponseContentEncoding,
  readBoundedIncomingBody,
} from "../shared/net.ts";
import { readDiscovery } from "./bridge-client.ts";
import { round } from "./dsp.ts";
import { redact, redactSnippet, resolveRouterCredential } from "./ditto.ts";
import { isPackagedBundledCli, resolveTrustedCliBinary, sanitizedChildEnv } from "./env.ts";
import { simulatePhone } from "./phone.ts";
import { applyFilters, butterworth } from "./spectrum.ts";
import { MAX_WAV_SAMPLE_RATE, MIN_WAV_SAMPLE_RATE, encodeWav } from "./wav.ts";

export const DEFAULT_LISTEN_MODEL = "gemini-4-neon";
export const MAX_LISTEN_SECONDS = 3600;
export const MAX_LISTEN_CLIP_BYTES = 20 * 1024 * 1024;
export const MAX_LISTEN_TEMP_WAV_BYTES = 256 * 1024 * 1024;
export const MAX_LISTEN_ROUTER_BODY_BYTES = 25 * 1024 * 1024;

export type Focus = "mix" | "arrangement" | "phone" | "all";

export interface Clip {
  label: string;
  description: string;
  data: Uint8Array;
  format: "mp3" | "wav";
}

export interface ListenIssue {
  start?: string;
  end?: string;
  category?: string;
  instruments?: string[];
  note: string;
  fix?: string;
}

export interface ListenReport {
  ok: true;
  file: string;
  model: string;
  via: "router" | "gemini";
  fallbackReason?: string;
  focus: Focus;
  clips: Array<{ label: string; description: string; format: string; bytes: number }>;
  critique: string;
  scores?: Record<string, number | null>;
  issues?: ListenIssue[];
  usage?: unknown;
}

// ---------------------------------------------------------------- audio encoding

function resolveFfmpegBin(): string | null {
  return resolveTrustedCliBinary("ffmpeg", "OMNISYNTH_FFMPEG");
}

function hasFfmpeg(): boolean {
  const ffmpegBin = resolveFfmpegBin();
  if (!ffmpegBin) return false;
  try {
    execFileSync(ffmpegBin, ["-version"], { stdio: "ignore", timeout: 5_000, killSignal: "SIGKILL", env: sanitizedChildEnv() });
    return true;
  } catch {
    return false;
  }
}

/** Read an encoded temporary clip safely without following symlinks and enforce a strict byte cap. */
function readBoundedClipFile(path: string, maxBytes: number): Uint8Array {
  const flags =
    constants.O_RDONLY |
    (process.platform === "win32" ? 0 : (constants.O_NONBLOCK ?? 0)) |
    (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);
  const fd = openSync(path, flags);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error("encoded listen clip is not a regular file");
    if (st.size > maxBytes) {
      throw new Error(`encoded listen clip exceeds ${(maxBytes / 1024 / 1024).toFixed(0)} MiB limit; use a smaller --max-seconds`);
    }
    const chunks: Buffer[] = [];
    const buf = Buffer.allocUnsafe(Math.min(65536, maxBytes + 1));
    let total = 0;
    while (true) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) {
        throw new Error(`encoded listen clip exceeds ${(maxBytes / 1024 / 1024).toFixed(0)} MiB limit; use a smaller --max-seconds`);
      }
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return new Uint8Array(Buffer.concat(chunks, total));
  } finally {
    closeSync(fd);
  }
}

/** 16-bit WAV at ≤ 24 kHz (low-passed, decimated) when ffmpeg is missing: small enough to send inline. */
function smallWav(channels: Float32Array[], sampleRate: number): Uint8Array {
  const factor = Math.max(1, Math.ceil(sampleRate / 24000));
  const outFrames = factor === 1 ? channels[0].length : Math.floor(channels[0].length / factor);
  const estimatedBytes = 44 + outFrames * channels.length * 2;
  if (estimatedBytes > MAX_LISTEN_CLIP_BYTES) {
    throw new Error(
      `uncompressed fallback clip would be ${(estimatedBytes / 1024 / 1024).toFixed(1)} MiB (limit ${(MAX_LISTEN_CLIP_BYTES / 1024 / 1024).toFixed(0)} MiB); install ffmpeg or pass a smaller --max-seconds`,
    );
  }
  if (factor === 1) return encodeWav(channels, sampleRate, 16);
  const out = channels.map((c) => {
    const lp = applyFilters(Float32Array.from(c), butterworth("lowpass", (sampleRate / factor) * 0.4, sampleRate, 8));
    const d = new Float32Array(Math.floor(lp.length / factor));
    for (let i = 0; i < d.length; i++) d[i] = lp[i * factor];
    return d;
  });
  return encodeWav(out, Math.round(sampleRate / factor), 16);
}

/** Encode PCM as mp3 (128 kb/s via ffmpeg) or, without ffmpeg, a small WAV. */
export function encodeClip(channels: Float32Array[], sampleRate: number, maxSeconds?: number): { data: Uint8Array; format: "mp3" | "wav" } {
  if (!channels.length) throw new Error("encodeClip: channels must not be empty");
  if (!Number.isFinite(sampleRate) || sampleRate < MIN_WAV_SAMPLE_RATE || sampleRate > MAX_WAV_SAMPLE_RATE) {
    throw new Error(`encodeClip: invalid sample rate ${sampleRate}`);
  }
  if (maxSeconds !== undefined && (!Number.isFinite(maxSeconds) || maxSeconds <= 0 || maxSeconds > MAX_LISTEN_SECONDS)) {
    throw new Error(`encodeClip: maxSeconds must be between 0 and ${MAX_LISTEN_SECONDS}`);
  }
  const effectiveMaxSeconds = maxSeconds ?? MAX_LISTEN_SECONDS;
  const frames = Math.min(channels[0].length, Math.round(effectiveMaxSeconds * sampleRate));
  const cut = channels.map((c) => c.subarray(0, frames));
  if (!hasFfmpeg()) return { data: smallWav(cut, sampleRate), format: "wav" };
  const tempWavBytes = 44 + frames * cut.length * 2;
  if (tempWavBytes > MAX_LISTEN_TEMP_WAV_BYTES) {
    throw new Error(
      `intermediate WAV would be ${(tempWavBytes / 1024 / 1024).toFixed(1)} MiB (limit ${(MAX_LISTEN_TEMP_WAV_BYTES / 1024 / 1024).toFixed(0)} MiB); pass a smaller --max-seconds`,
    );
  }
  const ffmpegBin = resolveFfmpegBin();
  if (!ffmpegBin) return { data: smallWav(cut, sampleRate), format: "wav" };
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-listen-"));
  try {
    const wav = join(dir, "in.wav");
    const mp3 = join(dir, "out.mp3");
    writeFileSync(wav, encodeWav(cut, sampleRate, 16));
    try {
      execFileSync(
        ffmpegBin,
        ["-v", "error", "-nostdin", "-y", "-protocol_whitelist", "file", "-format_whitelist", "wav", "-f", "wav", "-i", wav, "-vn", "-ac", "2", "-b:a", "128k", mp3],
        { stdio: ["ignore", "ignore", "pipe"], timeout: 120_000, killSignal: "SIGKILL", env: sanitizedChildEnv() },
      );
    } catch {
      return { data: smallWav(cut, sampleRate), format: "wav" };
    }
    return { data: readBoundedClipFile(mp3, MAX_LISTEN_CLIP_BYTES), format: "mp3" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function phoneClip(channels: Float32Array[], sampleRate: number, profile = "iphone", maxSeconds?: number): { data: Uint8Array; format: "mp3" | "wav" } {
  const sim = simulatePhone(channels, sampleRate, profile);
  const ch = sim.channels.length === 1 ? [sim.channels[0], sim.channels[0]] : sim.channels;
  return encodeClip(ch, sampleRate, maxSeconds);
}

// ---------------------------------------------------------------- prompt

const FOCUS: Record<Focus, string> = {
  mix: `Focus on the MIX:
1. Overlap and clutter: instruments that collide, double each other, or mask each other in frequency (low end especially); name each instrument and the frequency region.
2. Groove and timing: flams, doubled or smeared transients, layers out of sync; separate intentional swing from mistakes.
3. Low end: kick vs bass, boom, mud; does the kick punch?
4. Tone: harshness (2–5 kHz), dullness, sounds that read cheap or out of genre.
5. Dynamics, loudness and stereo: squashed, pumping, too wide, mono problems.`,
  arrangement: `Focus on the ARRANGEMENT:
1. Sections: where each starts and ends, and whether transitions land.
2. Build and release: too busy or too empty where; does energy arrive where it should?
3. Parts: which parts carry each section, which ones fight for the same role.
4. Harmony and melody: clashes, out-of-key notes, a hook that works or not.
5. Length and pacing: repetition that drags, moments that are too short.`,
  phone: `Focus on how this plays on a PHONE SPEAKER (mono, nothing below ~300 Hz, a 2–4 kHz resonance):
1. What disappears: bass line, kick, pads, low vocals.
2. What gets harsh or piercing.
3. Whether the groove and the hooks still read.
4. Concrete fixes: harmonics or saturation on the bass, a click on the kick, de-harsh 2–4 kHz, parts in 300 Hz–5 kHz, mono-compatible stereo.`,
  all: "",
};
FOCUS.all = `${FOCUS.mix}\n\nThen the arrangement:\n${FOCUS.arrangement.split("\n").slice(1).join("\n")}`;

export function buildPrompt(opts: { brief?: string; focus: Focus; durationSec: number; clips: Clip[] }): string {
  const clipLines = opts.clips.map((c) => `- Clip ${c.label}: ${c.description}`).join("\n");
  return `You are a senior music producer and mix engineer giving notes to a composer who cannot hear the track (an AI agent writing Strudel code). Listen carefully and be concrete.

Clips:
${clipLines}
Clip A is ${opts.durationSec.toFixed(1)} seconds long. Use mm:ss timestamps measured from the start of each clip.
${opts.brief ? `\nThe composer's intent: ${opts.brief}\n` : ""}
${FOCUS[opts.focus]}
${opts.clips.some((c) => c.label === "C" || /phone/i.test(c.description)) && opts.focus !== "phone" ? `\nPhone speakers: for the phone clip, say what disappears or gets harsh and whether the groove and hooks still read.\n` : ""}${opts.clips.some((c) => /compare|other version/i.test(c.description)) ? "\nCompare the versions: which is better and why, point by point.\n" : ""}
Then list the 5 highest-impact changes in order, each concrete enough to act on in code (e.g. "high-pass the Rhodes at 200 Hz", "drop the chopped break under the MPC snare from 1:13", "add .shape(0.3) to the bass for upper harmonics").

Plain prose and lists, no preamble. End with exactly one fenced JSON block:
\`\`\`json
{"scores": {"genre_authenticity": 1-10, "mix_clarity": 1-10, "arrangement": 1-10, "phone_translation": 1-10 or null, "overall": 1-10},
 "issues": [{"start": "m:ss", "end": "m:ss", "category": "masking|groove|low-end|tone|dynamics|stereo|arrangement|harmony|sound|phone", "instruments": ["…"], "note": "…", "fix": "…"}]}
\`\`\``;
}

const UNSAFE_SCORE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const BIDI_CONTROL_RE = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Strip C0/C1/BiDi terminal control sequences from single-line fields in `omnisynth listen` output. */
export function sanitizeListenInline(raw: string): string {
  return raw
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .replace(/[\x00-\x1f\x7f-\x9f]/g, "")
    .replace(BIDI_CONTROL_RE, "")
    .trim();
}

/** Strip C0/C1/BiDi terminal control sequences from multi-line critique text (preserving `\n` and `\t`). */
export function sanitizeListenBlock(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u2028\u2029]/g, "\n")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "")
    .replace(BIDI_CONTROL_RE, "")
    .trim();
}

/** Pull the trailing JSON block (scores and issues) out of the model's reply in linear O(N) time. */
export function parseCritique(text: string): { critique: string; scores?: Record<string, number | null>; issues?: ListenIssue[] } {
  const blocks: Array<{ full: string; body: string }> = [];
  let pos = 0;
  while (pos < text.length) {
    const open = text.indexOf("```", pos);
    if (open === -1) break;
    let bodyStart = open + 3;
    if (text.startsWith("json", bodyStart)) bodyStart += 4;
    while (bodyStart < text.length && /\s/.test(text[bodyStart])) bodyStart++;
    const close = text.indexOf("```", bodyStart);
    if (close === -1) break;
    blocks.push({ full: text.slice(open, close + 3), body: text.slice(bodyStart, close) });
    pos = close + 3;
  }
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    try {
      const j = JSON.parse(b.body) as { scores?: unknown; issues?: unknown };
      if (!j || typeof j !== "object" || Array.isArray(j)) continue;
      let scores: Record<string, number | null> | undefined;
      if (j.scores && typeof j.scores === "object" && !Array.isArray(j.scores)) {
        const clean: Record<string, number | null> = Object.create(null);
        for (const [k, v] of Object.entries(j.scores as Record<string, unknown>)) {
          const safeKey = sanitizeListenInline(k);
          if (!safeKey || UNSAFE_SCORE_KEYS.has(safeKey)) continue;
          if (v === null || (typeof v === "number" && Number.isFinite(v))) clean[safeKey] = v;
        }
        if (Object.keys(clean).length > 0) scores = clean;
      }
      let issues: ListenIssue[] | undefined;
      if (Array.isArray(j.issues)) {
        issues = j.issues
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item) && typeof (item as { note?: unknown }).note === "string")
          .map((item) => ({
            ...(typeof item.start === "string" ? { start: sanitizeListenInline(item.start) } : {}),
            ...(typeof item.end === "string" ? { end: sanitizeListenInline(item.end) } : {}),
            ...(typeof item.category === "string" ? { category: sanitizeListenInline(item.category) } : {}),
            ...(Array.isArray(item.instruments)
              ? { instruments: item.instruments.filter((x): x is string => typeof x === "string").map(sanitizeListenInline).filter(Boolean) }
              : {}),
            note: sanitizeListenInline(item.note as string),
            ...(typeof item.fix === "string" ? { fix: sanitizeListenInline(item.fix) } : {}),
          }));
      }
      if (scores || issues) return { critique: sanitizeListenBlock(text.replace(b.full, "")), scores, issues };
    } catch {
      /* not this block */
    }
  }
  return { critique: sanitizeListenBlock(text) };
}

// ---------------------------------------------------------------- transports

export class MediaUnavailable extends Error {}

const MAX_API_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_KEY_FILE_BYTES = 4096;

async function readBoundedText(res: Response, maxBytes = MAX_API_RESPONSE_BYTES): Promise<string> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`API response exceeds maximum size of ${maxBytes} bytes`);
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`API response exceeds maximum size of ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

export const DEFAULT_GEMINI_BASE = "https://generativelanguage.googleapis.com";

/** Validate OMNISYNTH_GEMINI_BASE: https on public hosts (or http/https on non-bridge loopback), ignored in packaged CLI mode. */
export function validateGeminiBase(raw: string | undefined): string {
  if (isPackagedBundledCli()) return DEFAULT_GEMINI_BASE;
  const normalized = validateServiceBaseUrl(raw || DEFAULT_GEMINI_BASE, "OMNISYNTH_GEMINI_BASE");
  const u = new URL(normalized);
  const host = u.hostname.toLowerCase();
  const isExplicitLoopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  if (!isExplicitLoopback && isInternalHost(host)) {
    throw new Error("OMNISYNTH_GEMINI_BASE must not target private, link-local, or internal hosts");
  }
  if (isExplicitLoopback) {
    const effectivePort = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    const bridgePort = readDiscovery()?.port;
    if (bridgePort !== undefined && effectivePort === bridgePort) {
      throw new Error("OMNISYNTH_GEMINI_BASE must not target OmniSynth's local bridge port");
    }
  }
  return normalized;
}

function b64(data: Uint8Array): string {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
}

async function viaRouter(model: string, prompt: string, clips: Clip[], log: (m: string) => void): Promise<{ text: string; usage?: unknown; model: string }> {
  // Bound aggregate inline audio payload BEFORE base64 encoding / JSON.stringify to avoid V8 OOM.
  let estimatedBytes = Buffer.byteLength(prompt, "utf8") + 1024;
  for (const c of clips) {
    estimatedBytes += Math.ceil(c.data.byteLength / 3) * 4 + Buffer.byteLength(c.description, "utf8") + 256;
  }
  if (estimatedBytes > MAX_LISTEN_ROUTER_BODY_BYTES) {
    throw new Error(
      `the clips are ~${(estimatedBytes / 1e6).toFixed(1)} MB inline, over the ${(MAX_LISTEN_ROUTER_BODY_BYTES / 1e6).toFixed(0)} MB Router request limit; use --max-seconds, or drop --compare/--with-phone`,
    );
  }
  // The endpoint key must be for this model: endpoints are reused only for the same model.
  const cred = await resolveRouterCredential(log, model);
  const content: unknown[] = [{ type: "text", text: prompt }];
  for (const c of clips) content.push({ type: "text", text: `Clip ${c.label} (${c.description}):` }, { type: "input_audio", input_audio: { data: b64(c.data), format: c.format } });
  const bodyJson = JSON.stringify({ model, messages: [{ role: "user", content }], temperature: 0.4, max_tokens: 32768 });
  if (Buffer.byteLength(bodyJson, "utf8") > MAX_LISTEN_ROUTER_BODY_BYTES) {
    throw new Error(
      `the clips are ${(Buffer.byteLength(bodyJson, "utf8") / 1e6).toFixed(1)} MB inline, over the ${(MAX_LISTEN_ROUTER_BODY_BYTES / 1e6).toFixed(0)} MB Router request limit; use --max-seconds, or drop --compare/--with-phone`,
    );
  }
  let res: Response;
  try {
    res = await fetch(`${cred.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cred.apiKey}`, "Content-Type": "application/json", Accept: "application/json", "User-Agent": "omnisynth-cli", "X-Title": "OmniSynth CLI" },
      body: bodyJson,
      redirect: "error",
      signal: AbortSignal.timeout(600_000),
    });
  } catch (error) {
    throw new Error(`Ditto Router request failed: ${redact((error as Error).message, cred.apiKey)}`);
  }
  const text = await readBoundedText(res);
  if (!res.ok) {
    const msg = `Ditto Router HTTP ${res.status}: ${redactSnippet(text, 400, cred.apiKey)}`;
    // Audio is not available on this endpoint (e.g. Ditto-funded media) or the model rejects audio parts.
    const unsupportedStatus = [400, 404, 413, 415, 422].includes(res.status);
    // 413: the Router will not take this much inline audio; the Gemini path has its own clear limit.
    if (res.status === 413 || /managed_media_unavailable/.test(text) || (unsupportedStatus && /input_audio|audio input|media/i.test(text))) throw new MediaUnavailable(msg);
    throw new Error(msg);
  }
  let j: { choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>; usage?: unknown; model?: string };
  try {
    j = JSON.parse(text) as typeof j;
  } catch {
    throw new Error(`Ditto Router returned a non-JSON reply (HTTP ${res.status}): ${redactSnippet(text, 300, cred.apiKey)}`);
  }
  const c = j.choices?.[0]?.message?.content;
  const out = typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p.text ?? "").join("") : "";
  if (!out.trim()) throw new Error(`Ditto Router returned an empty reply: ${redactSnippet(text, 300, cred.apiKey)}`);
  return { text: out, usage: j.usage, model: j.model ?? model };
}

export function readGeminiKey(keyFile?: string): string | undefined {
  if (keyFile) {
    let fd: number;
    try {
      fd = openSync(keyFile, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EISDIR") throw new Error(`--key-file ${keyFile} is not a regular file`);
      throw err;
    }
    let raw: string;
    try {
      const st = fstatSync(fd);
      if (!st.isFile()) throw new Error(`--key-file ${keyFile} is not a regular file`);
      if (st.size > MAX_KEY_FILE_BYTES) throw new Error(`--key-file ${keyFile} exceeds maximum key file size (${MAX_KEY_FILE_BYTES} bytes)`);
      const chunks: Buffer[] = [];
      let total = 0;
      const buf = Buffer.allocUnsafe(MAX_KEY_FILE_BYTES + 1);
      for (;;) {
        const n = readSync(fd, buf, 0, buf.length, null);
        if (n === 0) break;
        total += n;
        if (total > MAX_KEY_FILE_BYTES) throw new Error(`--key-file ${keyFile} exceeds maximum key file size (${MAX_KEY_FILE_BYTES} bytes)`);
        chunks.push(Buffer.from(buf.subarray(0, n)));
      }
      raw = Buffer.concat(chunks, total).toString("utf8");
    } finally {
      closeSync(fd);
    }
    const k = raw.trim();
    if (!k) throw new Error(`--key-file ${keyFile} is empty`);
    return k;
  }
  return process.env.GEMINI_API_KEY?.trim() || undefined;
}

type GeminiLookupFn = (hostname: string, opts: { all: true }) => Promise<LookupAddress[]>;
type GeminiRequestFn = typeof httpsRequest;

function isLoopbackLiteralIp(ip: string): boolean {
  const bare = ip.trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (bare === "::1" || bare === "0:0:0:0:0:0:0:1") return true;
  if (/^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(bare)) return true;
  if (bare.startsWith("::ffff:127.")) return true;
  return false;
}

/**
 * Resolve and validate the Gemini endpoint address(es) once, returning the pinned
 * addresses to pass directly into the socket lookup callback (preventing DNS rebinding
 * and private/link-local/loopback SSRF via public-looking hostnames).
 */
async function resolvePinnedGeminiAddresses(url: URL, lookupFn: GeminiLookupFn = dnsLookup): Promise<LookupAddress[]> {
  const host = url.hostname.toLowerCase();
  const bare = host.replace(/^\[|\]$/g, "");
  if (bare === "127.0.0.1") return [{ address: "127.0.0.1", family: 4 }];
  if (bare === "::1") return [{ address: "::1", family: 6 }];
  const addresses = await lookupFn(bare, { all: true });
  if (!addresses.length) {
    throw new Error(`OMNISYNTH_GEMINI_BASE failed to resolve host "${bare}"`);
  }
  if (bare === "localhost") {
    if (addresses.some((a) => !isLoopbackLiteralIp(a.address))) {
      throw new Error("OMNISYNTH_GEMINI_BASE localhost resolved to a non-loopback IP address");
    }
    return addresses;
  }
  if (addresses.some((a) => isInternalIp(a.address))) {
    throw new Error("OMNISYNTH_GEMINI_BASE resolved to a private, link-local, or internal IP address");
  }
  return addresses;
}

async function postPinnedGeminiJson(
  urlStr: string,
  key: string,
  bodyJson: string,
  opts: { lookup?: GeminiLookupFn; requestFn?: GeminiRequestFn; timeoutMs?: number } = {},
): Promise<{ status: number; text: string }> {
  const url = new URL(urlStr);
  const pinnedAddresses = await resolvePinnedGeminiAddresses(url, opts.lookup);
  const reqFn = opts.requestFn ?? (url.protocol === "https:" ? httpsRequest : httpRequest);
  const bodyBuf = Buffer.from(bodyJson, "utf8");
  const timeoutMs = opts.timeoutMs ?? 600_000;
  return await new Promise<{ status: number; text: string }>((resolveReq, rejectReq) => {
    let settled = false;
    let activeRes: { destroy: (err?: Error) => void } | undefined;
    let cleanupBody: (() => void) | undefined;
    const done = (err: Error | null, result?: { status: number; text: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) rejectReq(err);
      else resolveReq(result!);
    };

    const req = reqFn(
      url,
      {
        method: "POST",
        agent: false,
        servername: url.protocol === "https:" ? url.hostname.replace(/^\[|\]$/g, "") : undefined,
        headers: {
          "x-goog-api-key": key,
          "Content-Type": "application/json",
          "Content-Length": String(bodyBuf.byteLength),
          "Accept-Encoding": "gzip, deflate, br",
        },
        lookup: (_hostname, options, callback) => {
          const family = typeof options === "object" && options ? options.family : typeof options === "number" ? options : 0;
          const filtered = family === 4 || family === 6 ? pinnedAddresses.filter((a) => a.family === family) : pinnedAddresses;
          const chosen = filtered.length ? filtered : pinnedAddresses;
          if (typeof options === "object" && options?.all) {
            (callback as (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void)(null, chosen);
          } else {
            callback(null, chosen[0].address, chosen[0].family);
          }
        },
      },
      (res) => {
        activeRes = res;
        const status = res.statusCode ?? 0;
        if ((status >= 300 && status < 400) || (status >= 300 && res.headers.location)) {
          res.destroy();
          done(new Error(`Gemini endpoint redirected (HTTP ${status}); redirects are not allowed`));
          return;
        }
        const encoding = parseResponseContentEncoding(res.headers["content-encoding"]);
        if (encoding === "unsupported") {
          res.destroy();
          done(new Error("Gemini endpoint returned unsupported or stacked Content-Encoding"));
          return;
        }
        const declaredLength = Number(res.headers["content-length"]);
        const maxWireBytes = maxWireBytesForEncoding(MAX_API_RESPONSE_BYTES, encoding);
        if (Number.isFinite(declaredLength) && declaredLength > maxWireBytes) {
          res.destroy();
          done(new Error(`API response exceeds maximum size of ${MAX_API_RESPONSE_BYTES} bytes`));
          return;
        }
        readBoundedIncomingBody(res, {
          encoding,
          maxBytes: MAX_API_RESPONSE_BYTES,
          makeSizeError: () => new Error(`API response exceeds maximum size of ${MAX_API_RESPONSE_BYTES} bytes`),
          makeBudgetError: (e) => (e instanceof Error ? e : new Error(String(e))),
          makePrematureCloseError: () => new Error("Gemini response stream closed prematurely"),
          onCleanupHandle: (fn) => {
            cleanupBody = fn;
          },
          onDone: (err, body) => {
            if (err) {
              done(err);
              return;
            }
            done(null, { status, text: body!.toString("utf8") });
          },
        });
      },
    );

    const timer = setTimeout(() => {
      const err = new Error(`Gemini request timed out after ${timeoutMs} ms`);
      err.name = "TimeoutError";
      req.destroy(err);
      activeRes?.destroy(err);
      cleanupBody?.();
      done(err);
    }, timeoutMs);

    req.on("error", (err) => done(err));
    req.end(bodyBuf);
  });
}

async function viaGemini(
  key: string,
  model: string,
  prompt: string,
  clips: Clip[],
  opts: { fromKeyFile?: boolean; lookup?: GeminiLookupFn; requestFn?: GeminiRequestFn } = {},
): Promise<{ text: string; usage?: unknown; model: string }> {
  let estimatedBytes = Buffer.byteLength(prompt, "utf8") + 1024;
  for (const c of clips) {
    estimatedBytes += Math.ceil(c.data.byteLength / 3) * 4 + Buffer.byteLength(c.description, "utf8") + 256;
  }
  if (estimatedBytes > 19_000_000) {
    throw new Error(`the clips are ~${(estimatedBytes / 1e6).toFixed(1)} MB inline, over the Gemini API's ~20 MB request limit; use --max-seconds, or drop --compare/--with-phone`);
  }
  const parts: unknown[] = [{ text: prompt }];
  for (const c of clips) parts.push({ text: `Clip ${c.label} (${c.description}):` }, { inline_data: { mime_type: c.format === "mp3" ? "audio/mp3" : "audio/wav", data: b64(c.data) } });
  // Thinking tokens count against maxOutputTokens; a small budget returns an empty reply.
  const body = { contents: [{ role: "user", parts }], generationConfig: { temperature: 0.4, maxOutputTokens: 32768 } };
  const bodyJson = JSON.stringify(body);
  // The Gemini API caps inline requests at 20 MB; fail clearly instead of with an opaque 400.
  if (Buffer.byteLength(bodyJson, "utf8") > 19_000_000) throw new Error(`the clips are ${(Buffer.byteLength(bodyJson, "utf8") / 1e6).toFixed(1)} MB inline, over the Gemini API's ~20 MB request limit; use --max-seconds, or drop --compare/--with-phone`);
  const base = isPackagedBundledCli() ? DEFAULT_GEMINI_BASE : validateGeminiBase(process.env.OMNISYNTH_GEMINI_BASE);
  if (opts.fromKeyFile && base !== DEFAULT_GEMINI_BASE) {
    throw new Error("Refusing to send --key-file credential to a non-default OMNISYNTH_GEMINI_BASE. Unset OMNISYNTH_GEMINI_BASE to use the default Gemini API.");
  }
  let res: { status: number; text: string };
  try {
    res = await postPinnedGeminiJson(
      `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      key,
      bodyJson,
      { lookup: opts.lookup, requestFn: opts.requestFn },
    );
  } catch (error) {
    throw new Error(`Gemini request failed: ${redact((error as Error).message, key)}`);
  }
  const text = res.text;
  if (res.status < 200 || res.status >= 300) throw new Error(`Gemini HTTP ${res.status}: ${redactSnippet(text, 500, key)}`);
  let j: { candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> }; finishReason?: string }>; usageMetadata?: unknown; promptFeedback?: unknown };
  try {
    j = JSON.parse(text) as typeof j;
  } catch {
    throw new Error(`Gemini returned a non-JSON reply (HTTP ${res.status}): ${redactSnippet(text, 300, key)}`);
  }
  const out = (j.candidates ?? []).flatMap((c) => c.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("");
  if (!out.trim()) {
    const finish = redact(String(j.candidates?.[0]?.finishReason ?? "?"), key).slice(0, 64);
    const usageStr = redact(String(JSON.stringify(j.usageMetadata) ?? "undefined"), key).slice(0, 300);
    const feedbackStr = redact(String(JSON.stringify(j.promptFeedback) ?? "undefined"), key).slice(0, 300);
    throw new Error(`Gemini returned no text (finish ${finish}, usage ${usageStr}, feedback ${feedbackStr})`);
  }
  return { text: out, usage: j.usageMetadata, model };
}

export interface ListenOptions {
  file: string;
  durationSec: number;
  clips: Clip[];
  brief?: string;
  focus?: Focus;
  model?: string;
  via?: "auto" | "router" | "gemini";
  keyFile?: string;
  log?: (m: string) => void;
  /** Optional DNS lookup override for deterministic testing of pinned Gemini resolution. */
  geminiLookup?: GeminiLookupFn;
  /** Optional HTTP/HTTPS request override for deterministic testing of pinned Gemini calls. */
  geminiRequestFn?: GeminiRequestFn;
}

export async function listen(o: ListenOptions): Promise<ListenReport> {
  const log = o.log ?? (() => {});
  const focus = o.focus ?? "all";
  const model = o.model ?? DEFAULT_LISTEN_MODEL;
  const routerModel = model.includes("/") ? model : `google/${model}`;
  const geminiModel = model.replace(/^google\//, "");
  const prompt = buildPrompt({ brief: o.brief, focus, durationSec: o.durationSec, clips: o.clips });
  const via = o.via ?? "auto";
  let reply: { text: string; usage?: unknown; model: string } | undefined;
  let used: "router" | "gemini" = "router";
  let fallbackReason: string | undefined;
  if (via !== "gemini") {
    try {
      log(`listening with ${routerModel} on Ditto Router…`);
      reply = await viaRouter(routerModel, prompt, o.clips, log);
    } catch (error) {
      // Fall back only when the Router cannot take audio, or there is no Ditto login at all;
      // authentication and other Router errors surface instead of silently going elsewhere.
      const fallback = error instanceof MediaUnavailable || /^No Ditto credential/.test((error as Error).message);
      if (via === "router" || !fallback) throw error;
      fallbackReason = (error as Error).message;
      log(`Ditto Router could not take the audio (${sanitizeListenInline(fallbackReason).slice(0, 160)}); falling back to the Gemini API`);
    }
  }
  if (!reply) {
    const key = readGeminiKey(o.keyFile);
    if (!key) throw new Error(`${fallbackReason ? `Ditto Router could not take the audio (${fallbackReason}). ` : ""}Set GEMINI_API_KEY or pass --key-file to use the Gemini API directly.`);
    log(`listening with ${geminiModel} on the Gemini API…`);
    reply = await viaGemini(key, geminiModel, prompt, o.clips, {
      fromKeyFile: Boolean(o.keyFile),
      lookup: o.geminiLookup,
      requestFn: o.geminiRequestFn,
    });
    used = "gemini";
  }
  const parsed = parseCritique(reply.text);
  return {
    ok: true,
    file: o.file,
    model: sanitizeListenInline(reply.model),
    via: used,
    ...(fallbackReason ? { fallbackReason: sanitizeListenInline(fallbackReason) } : {}),
    focus,
    clips: o.clips.map((c) => ({ label: c.label, description: c.description, format: c.format, bytes: c.data.byteLength })),
    ...parsed,
    usage: reply.usage,
  };
}

export function formatListen(r: ListenReport): string {
  const safeFile = sanitizeListenInline(basename(r.file));
  const safeModel = sanitizeListenInline(r.model);
  const safeFocus = sanitizeListenInline(r.focus);
  const L = [`listen ${safeFile} · ${safeModel} via ${r.via === "router" ? "Ditto Router" : "Gemini API"}${r.fallbackReason ? " (Router fallback)" : ""} · focus ${safeFocus} · clips ${r.clips.map((c) => `${sanitizeListenInline(c.label)} ${round(c.bytes / 1e6, 1)} MB ${sanitizeListenInline(c.format)}`).join(", ")}`];
  if (r.scores) L.push(`scores: ${Object.entries(r.scores).map(([k, v]) => `${sanitizeListenInline(k).replace(/_/g, " ")} ${v ?? "n/a"}`).join(" · ")}`);
  L.push("", sanitizeListenBlock(r.critique));
  if (r.issues?.length) {
    L.push("", "ISSUES (timestamped)");
    for (const i of r.issues) {
      const start = i.start ? sanitizeListenInline(i.start) : "?";
      const end = i.end ? `–${sanitizeListenInline(i.end)}` : "";
      const category = i.category ? sanitizeListenInline(i.category) : "?";
      const instruments = i.instruments?.length ? `${i.instruments.map(sanitizeListenInline).filter(Boolean).join(", ")}: ` : "";
      const note = sanitizeListenInline(i.note);
      const fix = i.fix ? ` → ${sanitizeListenInline(i.fix)}` : "";
      L.push(`  ${start}${end} [${category}] ${instruments}${note}${fix}`);
    }
  }
  return L.join("\n");
}
