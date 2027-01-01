/**
 * Post-render mix chain for `render`: per-orbit and master processing that
 * Strudel itself lacks (peaking and shelf EQ, compression, a harmonic bass
 * exciter, saturation, mono below a frequency, width), configured from a
 * `--mix mix.json` file or an `@mix` comment in the Strudel file:
 *
 *   /* @mix {
 *     "orbits": {
 *       "2": { "eq": [{ "type": "peak", "hz": 2600, "db": -3, "q": 1.2 }, { "type": "hpf", "hz": 200 }] },
 *       "3": { "exciter": { "from": 40, "to": 150, "amount": 0.6, "mix": 0.7 }, "monoBelow": 150 }
 *     },
 *     "master": { "monoBelow": 150, "eq": [{ "type": "peak", "hz": 200, "db": -1.5 }] }
 *   } *\/
 *
 * or a single line: `// @mix {"master": {"monoBelow": 150}}`.
 * With orbit settings, render renders every orbit as a stem, processes each,
 * and sums them into the mix before --normalize.
 */
import { applyGain, clampFiniteSample, round } from "./dsp.ts";
import { compress } from "./phone.ts";
import { applyEq, type EqBand, exciter, type ExciterOptions, MAX_BUTTERWORTH_ORDER, MAX_EQ_BANDS, monoBelow, saturate } from "./master.ts";
import { stripDirectiveBanks } from "./samples.ts";
import { sanitizeCliText } from "../shared/sanitize.ts";

export interface FxSettings {
  /** dB. */
  gain?: number;
  eq?: EqBand[];
  /** Shorthands for one hpf/lpf band (Hz). */
  hpf?: number;
  lpf?: number;
  exciter?: ExciterOptions;
  /** tanh saturation drive 0..1. */
  saturate?: number;
  compress?: { thresholdDb: number; ratio: number; attackMs?: number; releaseMs?: number; makeupDb?: number };
  /** Hz below which this signal is mono. */
  monoBelow?: number;
  /** Stereo width: 0 = mono, 1 = unchanged, up to 2. */
  width?: number;
}

export interface MixConfig {
  orbits?: Record<string, FxSettings>;
  master?: FxSettings;
}

const FX_KEYS = new Set(["gain", "eq", "hpf", "lpf", "exciter", "saturate", "compress", "monoBelow", "width"]);

function validateFx(where: string, fx: unknown): FxSettings {
  if (typeof fx !== "object" || fx === null || Array.isArray(fx)) throw new Error(`${where}: expected an object`);
  for (const k of Object.keys(fx)) if (!FX_KEYS.has(k)) throw new Error(`${where}: unknown setting "${sanitizeCliText(k, 128)}" (${[...FX_KEYS].join(", ")})`);
  const f = fx as FxSettings;
  const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  for (const k of ["gain", "hpf", "lpf", "saturate", "monoBelow", "width"] as const) if (f[k] !== undefined && !isNum(f[k])) throw new Error(`${where}.${k}: expected a number`);
  for (const k of ["hpf", "lpf"] as const) if (f[k] !== undefined && f[k]! <= 0) throw new Error(`${where}.${k} must be a positive number (Hz)`);
  if (f.gain !== undefined && (f.gain < -120 || f.gain > 24)) throw new Error(`${where}.gain must be between -120 and 24 dB`);
  if (f.saturate !== undefined && (f.saturate < 0 || f.saturate > 1)) throw new Error(`${where}.saturate must be 0..1`);
  if (f.eq !== undefined) {
    if (!Array.isArray(f.eq)) throw new Error(`${where}.eq: expected an array of bands`);
    const shorthandCount = (f.hpf !== undefined ? 1 : 0) + (f.lpf !== undefined ? 1 : 0);
    if (f.eq.length + shorthandCount > MAX_EQ_BANDS) throw new Error(`${where}.eq exceeds maximum of ${MAX_EQ_BANDS} bands`);
    f.eq.forEach((b, i) => {
      if (!b || typeof b !== "object" || !["peak", "lowshelf", "highshelf", "hpf", "lpf", "notch"].includes(b.type)) throw new Error(`${where}.eq[${i}].type must be peak, lowshelf, highshelf, hpf, lpf or notch`);
      if (!isNum(b.hz) || b.hz <= 0) throw new Error(`${where}.eq[${i}].hz must be a positive number`);
      if (b.db !== undefined && (!isNum(b.db) || b.db < -48 || b.db > 48)) throw new Error(`${where}.eq[${i}].db must be between -48 and 48`);
      if (b.q !== undefined && (!isNum(b.q) || b.q < 0.05 || b.q > 100)) throw new Error(`${where}.eq[${i}].q must be between 0.05 and 100`);
      if (b.order !== undefined && (!isNum(b.order) || b.order <= 0 || b.order > MAX_BUTTERWORTH_ORDER)) throw new Error(`${where}.eq[${i}].order must be between 1 and ${MAX_BUTTERWORTH_ORDER}`);
    });
  }
  if (f.exciter !== undefined) {
    if (!f.exciter || typeof f.exciter !== "object" || Array.isArray(f.exciter)) throw new Error(`${where}.exciter: expected an object`);
    const exciterKeys = ["from", "to", "amount", "mix", "lo", "hi"];
    for (const k of Object.keys(f.exciter)) if (!exciterKeys.includes(k)) throw new Error(`${where}.exciter: unknown setting "${sanitizeCliText(k, 128)}" (${exciterKeys.join(", ")})`);
    for (const k of ["from", "to", "amount", "mix", "lo", "hi"] as const) if (f.exciter[k] !== undefined && !isNum(f.exciter[k])) throw new Error(`${where}.exciter.${k}: expected a number`);
    if (f.exciter.from !== undefined && f.exciter.from <= 0) throw new Error(`${where}.exciter.from must be > 0`);
    if ((f.exciter.to ?? 150) <= (f.exciter.from ?? 40)) throw new Error(`${where}.exciter.to must be above from`);
    if (f.exciter.lo !== undefined && f.exciter.lo <= 0) throw new Error(`${where}.exciter.lo must be > 0`);
    if ((f.exciter.hi ?? 1200) <= (f.exciter.lo ?? 280)) throw new Error(`${where}.exciter.hi must be above lo`);
    if (f.exciter.amount !== undefined && (f.exciter.amount < 0 || f.exciter.amount > 1)) throw new Error(`${where}.exciter.amount must be 0..1`);
    if (f.exciter.mix !== undefined && (f.exciter.mix < 0 || f.exciter.mix > 2)) throw new Error(`${where}.exciter.mix must be 0..2`);
  }
  if (f.compress !== undefined) {
    if (!f.compress || typeof f.compress !== "object" || Array.isArray(f.compress)) throw new Error(`${where}.compress: expected an object`);
    const compressKeys = ["thresholdDb", "ratio", "attackMs", "releaseMs", "makeupDb"];
    for (const k of Object.keys(f.compress)) if (!compressKeys.includes(k)) throw new Error(`${where}.compress: unknown setting "${sanitizeCliText(k, 128)}" (${compressKeys.join(", ")})`);
    if (!isNum(f.compress.thresholdDb) || f.compress.thresholdDb < -120 || f.compress.thresholdDb > 0 || !isNum(f.compress.ratio) || f.compress.ratio < 1 || f.compress.ratio > 100) {
      throw new Error(`${where}.compress needs thresholdDb in -120..0 and ratio in 1..100`);
    }
    for (const k of ["attackMs", "releaseMs", "makeupDb"] as const) if (f.compress[k] !== undefined && !isNum(f.compress[k])) throw new Error(`${where}.compress.${k}: expected a number`);
    if ((f.compress.attackMs ?? 10) <= 0 || (f.compress.attackMs ?? 10) > 5000) throw new Error(`${where}.compress.attackMs must be in (0, 5000]`);
    if ((f.compress.releaseMs ?? 120) <= 0 || (f.compress.releaseMs ?? 120) > 10000) throw new Error(`${where}.compress.releaseMs must be in (0, 10000]`);
    if (f.compress.makeupDb !== undefined && (f.compress.makeupDb < -24 || f.compress.makeupDb > 48)) throw new Error(`${where}.compress.makeupDb must be between -24 and 48`);
  }
  if (f.monoBelow !== undefined && f.monoBelow < 0) throw new Error(`${where}.monoBelow must be >= 0`);
  if (f.width !== undefined && (f.width < 0 || f.width > 2)) throw new Error(`${where}.width must be 0..2`);
  return f;
}

const MAX_MIX_ORBITS = 64;
const MAX_MIX_ORBIT_INDEX = 255;

export function parseMixConfig(raw: unknown, source = "mix config"): MixConfig {
  const safeSource = sanitizeCliText(source, 128);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error(`${safeSource}: expected a JSON object with "orbits" and/or "master"`);
  for (const k of Object.keys(raw)) if (k !== "orbits" && k !== "master") throw new Error(`${safeSource}: unknown key "${sanitizeCliText(k, 128)}" (orbits, master)`);
  const r = raw as MixConfig;
  const orbits: Record<string, FxSettings> = {};
  if (r.orbits !== undefined) {
    if (typeof r.orbits !== "object" || r.orbits === null || Array.isArray(r.orbits)) throw new Error(`${safeSource}.orbits: expected an object keyed by orbit number`);
    const entries = Object.entries(r.orbits);
    if (entries.length > MAX_MIX_ORBITS) throw new Error(`${safeSource}.orbits exceeds maximum of ${MAX_MIX_ORBITS} orbits`);
    for (const [k, v] of entries) {
      if (!/^\d+$/.test(k)) throw new Error(`${safeSource}.orbits: keys are orbit numbers, got "${sanitizeCliText(k, 128)}"`);
      const orbit = Number(k);
      if (!Number.isSafeInteger(orbit) || orbit < 0 || orbit > MAX_MIX_ORBIT_INDEX) {
        throw new Error(`${safeSource}.orbits: key "${sanitizeCliText(k, 128)}" must be an integer between 0 and ${MAX_MIX_ORBIT_INDEX}`);
      }
      const normalizedKey = String(orbit);
      if (Object.prototype.hasOwnProperty.call(orbits, normalizedKey)) throw new Error(`${safeSource}.orbits: duplicate orbit number "${normalizedKey}"`);
      orbits[normalizedKey] = validateFx(`${safeSource}.orbits.${normalizedKey}`, v);
    }
  }
  return { ...(r.orbits !== undefined ? { orbits } : {}), ...(r.master !== undefined ? { master: validateFx(`${safeSource}.master`, r.master) } : {}) };
}

/** Extract the JSON body of the first `/* @mix ... *\/` block comment in strictly linear O(N) time. */
function findBlockMixDirective(code: string): string | undefined {
  let pos = 0;
  while (pos < code.length) {
    const start = code.indexOf("/*", pos);
    if (start < 0) return undefined;
    let i = start + 2;
    while (i < code.length && /\s/.test(code[i])) i++;
    if (code.startsWith("@mix", i)) {
      const afterTag = i + 4;
      const sep = code[afterTag];
      if (sep !== undefined && /\s/.test(sep)) {
        let bodyStart = afterTag + 1;
        while (bodyStart < code.length && /\s/.test(code[bodyStart])) {
          bodyStart++;
        }
        const end = code.indexOf("*/", bodyStart);
        // No closing delimiter exists anywhere in the remainder of the file, so no later `/*` can match either.
        if (end < 0) return undefined;
        return code.slice(bodyStart, end);
      }
    }
    pos = start + 2;
  }
  return undefined;
}

const MIX_TAG = "@mix";
const SAMPLES_TAG = "@samples";
const LINE_MIX_RE = /(?:^|[ \t])\/\/[ \t]*@mix[ \t]+[^\r\n\u2028\u2029]*/gm;

/**
 * Strip `/* @mix ... *\/` block directives, `// @mix ...` line directives, and
 * (when `stripSamples` is true) `// @samples ...` line directives—including
 * arbitrarily nested and interleaved reconstructions such as
 * `/*\n///* @mix {} *\/ @mix x\n@mix {} *\/`—in strictly linear O(N) worst-case
 * time using a single-pass character stack.
 */
function stripDirectivesSinglePass(src: string, stripSamples: boolean): string {
  const chars: string[] = [];
  const newlines: number[] = [];
  const nonWs: number[] = [];
  const openStack: Array<{ start: number; wsEnd: number; stage: number }> = [];
  const slashStack: Array<{
    mixStart: number;
    samplesStart: number;
    slashEnd: number;
    wsEnd: number;
    stage: number; // 0 = horiz ws, 1 = "@", 2..4 = "@mix", 12..18 = "@samples", -1 = failed
  }> = [];
  let activeMixStart = -1;
  let activeLineKind: 0 | 1 | 2 = 0; // 1 = // @mix, 2 = // @samples
  let activeLineStart = -1;

  const isWs = (ch: string): boolean => /\s/.test(ch);
  const isHorizWs = (ch: string): boolean => ch === " " || ch === "\t";
  // Match JavaScript / RegExp `/m` line terminators (`\n`, `\r`, U+2028 LS, U+2029 PS).
  const isLineTerm = (ch: string): boolean => ch === "\n" || ch === "\r" || ch === "\u2028" || ch === "\u2029";

  const truncateChars = (targetLen: number): void => {
    chars.length = targetLen;
    while (newlines.length > 0 && newlines[newlines.length - 1] >= targetLen) newlines.pop();
    while (nonWs.length > 0 && nonWs[nonWs.length - 1] >= targetLen) nonWs.pop();
    while (openStack.length > 0 && openStack[openStack.length - 1].start >= targetLen) openStack.pop();
    while (slashStack.length > 0 && slashStack[slashStack.length - 1].slashEnd > targetLen) slashStack.pop();
  };

  const recomputeTopOpen = (): void => {
    if (openStack.length === 0) return;
    const top = openStack[openStack.length - 1];
    if (top.wsEnd > chars.length) top.wsEnd = chars.length;
    if (top.wsEnd < top.start + 2) top.wsEnd = top.start + 2;
    let i = top.wsEnd;
    while (i < chars.length && isWs(chars[i])) i++;
    top.wsEnd = i;
    if (i === chars.length) {
      top.stage = 0;
      return;
    }
    let stage = 0;
    while (stage < 4 && i < chars.length) {
      if (chars[i] !== MIX_TAG[stage]) {
        top.stage = -1;
        return;
      }
      stage++;
      i++;
    }
    if (stage < 4) {
      top.stage = stage;
      return;
    }
    if (i === chars.length) {
      top.stage = 4;
      return;
    }
    if (isWs(chars[i])) {
      activeMixStart = top.start;
      openStack.pop();
    } else {
      top.stage = -1;
    }
  };

  const recomputeTopSlash = (): void => {
    if (slashStack.length === 0) return;
    const top = slashStack[slashStack.length - 1];
    if (top.wsEnd > chars.length) top.wsEnd = chars.length;
    if (top.wsEnd < top.slashEnd) top.wsEnd = top.slashEnd;
    let i = top.wsEnd;
    while (i < chars.length && isHorizWs(chars[i])) i++;
    top.wsEnd = i;
    if (i === chars.length) {
      top.stage = 0;
      return;
    }
    if (chars[i] !== "@") {
      top.stage = -1;
      return;
    }
    i++;
    if (i === chars.length) {
      top.stage = 1;
      return;
    }
    if (chars[i] === "m") {
      let stage = 2;
      i++;
      while (stage < 4 && i < chars.length) {
        if (chars[i] !== MIX_TAG[stage]) {
          top.stage = -1;
          return;
        }
        stage++;
        i++;
      }
      if (stage < 4) {
        top.stage = stage;
        return;
      }
      if (i === chars.length) {
        top.stage = 4;
        return;
      }
      if (isHorizWs(chars[i])) {
        activeLineKind = 1;
        activeLineStart = top.mixStart;
        slashStack.pop();
      } else {
        top.stage = -1;
      }
      return;
    }
    if (stripSamples && top.samplesStart >= 0 && chars[i] === "s") {
      let stage = 2;
      i++;
      while (stage < 8 && i < chars.length) {
        if (chars[i] !== SAMPLES_TAG[stage]) {
          top.stage = -1;
          return;
        }
        stage++;
        i++;
      }
      if (stage < 8) {
        top.stage = 10 + stage;
        return;
      }
      if (i === chars.length) {
        top.stage = 18;
        return;
      }
      if (isHorizWs(chars[i])) {
        activeLineKind = 2;
        activeLineStart = top.samplesStart;
        slashStack.pop();
      } else {
        top.stage = -1;
      }
      return;
    }
    top.stage = -1;
  };

  for (let idx = 0; idx < src.length; idx++) {
    const ch = src[idx];

    if (activeLineKind !== 0) {
      if (!isLineTerm(ch)) continue;
      const kind = activeLineKind;
      truncateChars(activeLineStart);
      activeLineKind = 0;
      activeLineStart = -1;
      recomputeTopOpen();
      if (activeMixStart === -1) recomputeTopSlash();
      if (kind === 2) {
        // Match `(?:\r?\n|[\u2028\u2029]|$)` for `// @samples`: consume `\n`, `\r\n`, `\u2028`, `\u2029`; leave bare `\r`.
        if (ch === "\n" || ch === "\u2028" || ch === "\u2029") continue;
        if (ch === "\r" && idx + 1 < src.length && src[idx + 1] === "\n") {
          idx++;
          continue;
        }
      }
      // Fall through so preserved line terminator is processed against the truncated prefix.
    }

    const prev = chars.length > 0 ? chars[chars.length - 1] : "";
    const pos = chars.length;
    chars.push(ch);
    const len = chars.length;
    if (isLineTerm(ch)) {
      newlines.push(pos);
    } else if (!isHorizWs(ch)) {
      nonWs.push(pos);
    }

    if (activeMixStart !== -1) {
      if (prev === "*" && ch === "/" && len >= activeMixStart + 4) {
        truncateChars(activeMixStart);
        activeMixStart = -1;
        recomputeTopOpen();
        if (activeMixStart === -1) recomputeTopSlash();
      }
      continue;
    }

    if (prev === "/" && ch === "*") {
      // If `/*/` occurred, the previous `*` was not an opener; pushing `len - 2` handles `/*` cleanly.
      openStack.push({ start: len - 2, wsEnd: len, stage: 0 });
      if (slashStack.length > 0) slashStack[slashStack.length - 1].stage = -1;
      continue;
    }

    if (prev === "*" && ch === "/" && openStack.length > 0) {
      const top = openStack[openStack.length - 1];
      if (len >= top.start + 4) {
        openStack.pop();
        recomputeTopOpen();
        if (activeMixStart === -1 && slashStack.length > 0) slashStack[slashStack.length - 1].stage = -1;
        continue;
      }
    }

    if (prev === "/" && ch === "/") {
      const beforeSlash = len >= 3 ? chars[len - 3] : "";
      const validLinePrefix = len === 2 || isLineTerm(beforeSlash) || isHorizWs(beforeSlash);
      if (validLinePrefix) {
        const mixStart = len >= 3 && isHorizWs(beforeSlash) ? len - 3 : len - 2;
        const lineStart = newlines.length > 0 ? newlines[newlines.length - 1] + 1 : 0;
        // Exclude the two slashes just pushed onto `nonWs` at `len - 2` and `len - 1`.
        const prevNonWs = nonWs.length >= 3 ? nonWs[nonWs.length - 3] : -1;
        const samplesStart = stripSamples && prevNonWs < lineStart ? lineStart : -1;
        if (slashStack.length > 0) slashStack[slashStack.length - 1].stage = -1;
        slashStack.push({ mixStart, samplesStart, slashEnd: len, wsEnd: len, stage: 0 });
        if (openStack.length > 0) openStack[openStack.length - 1].stage = -1;
        continue;
      }
    }

    if (openStack.length > 0) {
      const top = openStack[openStack.length - 1];
      if (top.stage === 0) {
        if (isWs(ch)) {
          top.wsEnd = len;
        } else if (ch === "@") {
          top.stage = 1;
        } else {
          top.stage = -1;
        }
      } else if (top.stage > 0 && top.stage < 4) {
        top.stage = ch === MIX_TAG[top.stage] ? top.stage + 1 : -1;
      } else if (top.stage === 4) {
        if (isWs(ch)) {
          activeMixStart = top.start;
          openStack.pop();
        } else {
          top.stage = -1;
        }
      }
    }

    if (activeMixStart === -1 && slashStack.length > 0) {
      const top = slashStack[slashStack.length - 1];
      if (top.stage === 0) {
        if (isHorizWs(ch)) {
          top.wsEnd = len;
        } else if (ch === "@") {
          top.stage = 1;
        } else {
          top.stage = -1;
        }
      } else if (top.stage === 1) {
        if (ch === "m") {
          top.stage = 2;
        } else if (stripSamples && top.samplesStart >= 0 && ch === "s") {
          top.stage = 12;
        } else {
          top.stage = -1;
        }
      } else if (top.stage >= 2 && top.stage < 4) {
        top.stage = ch === MIX_TAG[top.stage] ? top.stage + 1 : -1;
      } else if (top.stage === 4) {
        if (isHorizWs(ch)) {
          activeLineKind = 1;
          activeLineStart = top.mixStart;
          slashStack.pop();
        } else {
          top.stage = -1;
        }
      } else if (top.stage >= 12 && top.stage < 18) {
        top.stage = ch === SAMPLES_TAG[top.stage - 10] ? top.stage + 1 : -1;
      } else if (top.stage === 18) {
        if (isHorizWs(ch)) {
          activeLineKind = 2;
          activeLineStart = top.samplesStart;
          slashStack.pop();
        } else {
          top.stage = -1;
        }
      }
    }
  }

  if (activeLineKind !== 0) {
    truncateChars(activeLineStart);
  }
  if (activeMixStart !== -1) {
    // An unclosed `/* @mix ...` reached EOF without `*/`, so no block directive can exist inside
    // its tail; strip any line directives inside the unclosed tail in a single linear pass.
    const head = chars.slice(0, activeMixStart).join("");
    let tail = chars.slice(activeMixStart).join("");
    if (stripSamples) tail = stripDirectiveBanks(tail);
    tail = tail.replace(LINE_MIX_RE, "");
    return head + tail;
  }

  return chars.join("");
}

/**
 * Remove all `/* @mix ... *\/` block directives and `// @mix ...` line directives
 * from untrusted Strudel code in strictly linear O(N) worst-case time, including
 * arbitrarily nested or interleaved block/line reconstructions.
 */
export function stripDirectiveMix(code: string): string {
  return stripDirectivesSinglePass(code, false);
}

/**
 * Strip both `// @samples ...` and `// @mix ...` / `/* @mix ... *\/` directives
 * together in strictly linear O(N) worst-case time so interleaved directives
 * cannot reconstruct one directive after the other is removed or trigger O(N^2) work.
 */
export function stripComposeDirectives(code: string): string {
  return stripDirectivesSinglePass(code, true);
}

/** `// @mix {json}` on one line, or a `/* @mix {json} *\/` block. */
export function directiveMix(code: string): MixConfig | undefined {
  const blockText = findBlockMixDirective(code);
  const line = blockText === undefined ? /(?:^|[ \t])\/\/[ \t]*@mix[ \t]+(.+)$/m.exec(code) : null;
  const text = blockText ?? line?.[1];
  if (!text) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`@mix directive is not valid JSON: ${(error as Error).message}`);
  }
  return parseMixConfig(raw, "@mix");
}

/** Apply settings in place: gain, EQ, exciter, saturation, compression, mono-below, width. Returns what was done. */
export function applyFx(channels: Float32Array[], sampleRate: number, fx: FxSettings): string[] {
  const done: string[] = [];
  if (fx.gain) {
    const g = Math.pow(10, fx.gain / 20);
    applyGain(channels, g);
    done.push(`gain ${fx.gain} dB`);
  }
  const bands: EqBand[] = [...(fx.hpf ? [{ type: "hpf" as const, hz: fx.hpf }] : []), ...(fx.lpf ? [{ type: "lpf" as const, hz: fx.lpf }] : []), ...(fx.eq ?? [])];
  if (bands.length) {
    applyEq(channels, sampleRate, bands);
    done.push(`eq ${bands.map((b) => `${b.type} ${b.hz} Hz${b.db !== undefined ? ` ${b.db} dB` : ""}`).join(", ")}`);
  }
  if (fx.exciter) {
    const r = exciter(channels, sampleRate, fx.exciter);
    done.push(`exciter ${fx.exciter.from ?? 40}–${fx.exciter.to ?? 150} Hz → harmonics at ${r.addedDb} dB`);
  }
  if (fx.saturate) {
    saturate(channels, fx.saturate);
    done.push(`saturate ${fx.saturate}`);
  }
  if (fx.compress) {
    const gr = compress(channels, sampleRate, { attackMs: 10, releaseMs: 120, ...fx.compress });
    done.push(`compress ${fx.compress.ratio}:1 at ${fx.compress.thresholdDb} dB (max ${round(gr, 1)} dB)`);
  }
  if (fx.monoBelow) {
    monoBelow(channels, sampleRate, fx.monoBelow);
    done.push(`mono below ${fx.monoBelow} Hz`);
  }
  if (fx.width !== undefined && fx.width !== 1 && channels.length > 1) {
    const [L, R] = channels;
    for (let i = 0; i < L.length; i++) {
      const l = clampFiniteSample(L[i]);
      const r = clampFiniteSample(R[i]);
      const m = (l + r) / 2;
      const s = ((l - r) / 2) * fx.width;
      L[i] = clampFiniteSample(m + s);
      R[i] = clampFiniteSample(m - s);
    }
    done.push(`width ${fx.width}`);
  }
  return done;
}

export function hasOrbitFx(mix: MixConfig | undefined): boolean {
  return !!mix?.orbits && Object.keys(mix.orbits).length > 0;
}
