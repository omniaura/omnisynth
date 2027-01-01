import { z } from "zod";
import type { SongFile } from "../src/engine/engine";

export const PROJECT = "music.omnisynth.project";
export const LOOP = "music.omnisynth.loop";
export const MAX_PRIVATE_PROJECT_BYTES = 1_048_576;
const MAX_PRIVATE_PROJECT_DEPTH = 32;
/** Bound total visited nodes/elements/keys (including skipped undefined keys) to prevent pre-stringify DAG CPU DoS. */
const MAX_PRIVATE_PROJECT_STEPS = 524_288;

function consumeJsonStringBytes(str: string, budget: { remaining: number }): boolean {
  budget.remaining -= 2;
  if (budget.remaining < 0) return true;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    let cost: number;
    if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) {
      cost = 2;
    } else if (code < 0x20) {
      cost = 6;
    } else if (code < 0x80) {
      cost = 1;
    } else if (code < 0x800) {
      cost = 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          cost = 4;
          i++;
        } else {
          cost = 6;
        }
      } else {
        cost = 6;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      cost = 6;
    } else {
      cost = 3;
    }
    budget.remaining -= cost;
    if (budget.remaining < 0) return true;
  }
  return false;
}

function measureJsonValue(
  value: unknown,
  budget: { remaining: number; steps: number },
  ancestors: Set<object>,
  depth = 0,
): "ok" | "too-large" | "too-complex" | "unsupported" {
  if (depth > MAX_PRIVATE_PROJECT_DEPTH) return "unsupported";
  if (--budget.steps < 0) return "too-complex";
  if (value === null || value === undefined) {
    budget.remaining -= 4;
    return budget.remaining < 0 ? "too-large" : "ok";
  }
  const t = typeof value;
  if (t === "string") {
    return consumeJsonStringBytes(value as string, budget) ? "too-large" : "ok";
  }
  if (t === "number") {
    budget.remaining -= Number.isFinite(value) ? String(value).length : 4;
    return budget.remaining < 0 ? "too-large" : "ok";
  }
  if (t === "boolean") {
    budget.remaining -= value ? 4 : 5;
    return budget.remaining < 0 ? "too-large" : "ok";
  }
  if (t === "bigint") return "unsupported";
  if (t !== "object") {
    budget.remaining -= 4;
    return budget.remaining < 0 ? "too-large" : "ok";
  }
  const obj = value as object;
  if (ArrayBuffer.isView(obj)) return "unsupported";
  if (ancestors.has(obj)) return "unsupported";
  if (typeof (obj as { toJSON?: unknown }).toJSON === "function") {
    if (obj instanceof Date) {
      budget.remaining -= 26;
      return budget.remaining < 0 ? "too-large" : "ok";
    }
    return "unsupported";
  }
  ancestors.add(obj);
  try {
    if (Array.isArray(obj)) {
      budget.remaining -= 2;
      if (budget.remaining < 0) return "too-large";
      for (let i = 0; i < obj.length; i++) {
        if (--budget.steps < 0) return "too-complex";
        if (i > 0) {
          budget.remaining -= 1;
          if (budget.remaining < 0) return "too-large";
        }
        const elem = obj[i];
        if (elem === undefined || typeof elem === "function" || typeof elem === "symbol") {
          budget.remaining -= 4;
          if (budget.remaining < 0) return "too-large";
          continue;
        }
        const res = measureJsonValue(elem, budget, ancestors, depth + 1);
        if (res !== "ok") return res;
      }
      return "ok";
    }
    const proto = Object.getPrototypeOf(obj);
    if (proto !== Object.prototype && proto !== null) return "unsupported";
    budget.remaining -= 2;
    if (budget.remaining < 0) return "too-large";
    let first = true;
    const rec = obj as Record<string, unknown>;
    for (const k in rec) {
      if (--budget.steps < 0) return "too-complex";
      if (!Object.hasOwn(rec, k)) continue;
      const v = rec[k];
      if (v === undefined || typeof v === "function" || typeof v === "symbol") continue;
      if (!first) {
        budget.remaining -= 1;
        if (budget.remaining < 0) return "too-large";
      }
      first = false;
      if (consumeJsonStringBytes(k, budget)) return "too-large";
      budget.remaining -= 1;
      if (budget.remaining < 0) return "too-large";
      const res = measureJsonValue(v, budget, ancestors, depth + 1);
      if (res !== "ok") return res;
    }
    return "ok";
  } finally {
    ancestors.delete(obj);
  }
}

export function measureJsonBounds(
  value: unknown,
  maxBytes: number,
  maxSteps = 2_000_000,
): "ok" | "too-large" | "too-complex" | "unsupported" {
  const budget = { remaining: maxBytes, steps: maxSteps };
  return measureJsonValue(value, budget, new Set<object>());
}

export function assertBoundedJsonValue(value: unknown, maxBytes: number, maxSteps = 2_000_000): void {
  const measured = measureJsonBounds(value, maxBytes, maxSteps);
  if (measured === "too-large") throw Error(`JSON payload exceeds ${maxBytes} bytes.`);
  if (measured === "too-complex") throw Error(`JSON payload exceeds maximum traversal complexity (${maxSteps} steps).`);
  if (measured === "unsupported") throw Error("Unsupported JSON payload.");
}

/** Use the same JSON representation as a local project, stripped of local-only `audioTracks`
 * metadata/IndexedDB take UUIDs before cloud persistence. Electron IPC keeps optional undefined
 * properties that the Files SDK cannot accept as JSON. Bounds serialized UTF-8 byte cost BEFORE
 * calling JSON.stringify so DAG or control-character amplification cannot OOM the main process. */
export function privateProjectData(data: unknown) {
  if (!data || typeof data !== "object" || Array.isArray(data) || !Object.hasOwn(data, "version") || (data as { version?: unknown }).version !== 3) {
    throw Error("Unsupported project.");
  }
  const budget = { remaining: MAX_PRIVATE_PROJECT_BYTES, steps: MAX_PRIVATE_PROJECT_STEPS };
  const measured = measureJsonValue(data, budget, new Set<object>());
  if (measured === "too-large" || measured === "too-complex") throw Error("Project exceeds 1 MB.");
  if (measured === "unsupported") throw Error("Unsupported project.");
  const json = JSON.stringify(data);
  if (new TextEncoder().encode(json).length > MAX_PRIVATE_PROJECT_BYTES) throw Error("Project exceeds 1 MB.");
  const parsed = JSON.parse(json);
  delete parsed.audioTracks;
  return parsed;
}

export const names = ["lead", "bass", "hat", "kick"] as const;
const steps = z.string().regex(/^[01]{16}$/);
export const loopSchema = z.strictObject({
  format: z.literal(LOOP),
  version: z.literal(1),
  bank: z.literal("glasshouse-v1"),
  bpm: z.number().int().min(65).max(160),
  rows: z.strictObject({ lead: steps, bass: steps, hat: steps, kick: steps }),
});
export type Loop = z.infer<typeof loopSchema>;

// Project the first bar of the base patterns onto the four-voice web kit.
// Never serialize a project, sample, note text or other track properties here.
export function projectLoop(file: SongFile): Loop {
  if (file.timeSignature[0] !== 4 || file.timeSignature[1] !== 4) throw Error("Use a 4/4 project for loop sharing.");
  const solo = file.tracks.some((t) => t.solo);
  const tracks = file.tracks.filter((t) => !t.muted && (!solo || t.solo));
  if (!tracks.length || tracks.length > 4) throw Error("Solo one to four tracks to make a loop.");
  if (!Number.isInteger(file.bpm) || file.bpm < 65 || file.bpm > 160)
    throw Error("Choose a whole tempo from 65 to 160 BPM.");
  const rows: Loop["rows"] = { lead: "0".repeat(16), bass: "0".repeat(16), hat: "0".repeat(16), kick: "0".repeat(16) };
  const available = new Set(names);
  for (const track of tracks) {
    const { subdivision, notes } = track.pattern;
    if (subdivision === "32n") throw Error("The web kit supports quarter, eighth and sixteenth notes.");
    const stride = { "4n": 4, "8n": 2, "16n": 1 }[subdivision];
    const instrument = typeof track.instrument === "string" ? track.instrument : "";
    const preferred = names.find((n) => track.id === n) ?? names.find((n) => instrument.includes(n));
    const row = preferred && available.has(preferred) ? preferred : names.find((n) => available.has(n))!;
    available.delete(row);
    rows[row] = Array.from({ length: 16 }, (_, i) => {
      const step = notes[(i / stride) % notes.length];
      if (step && ((step.prob !== undefined && step.prob !== 1) || step.cond !== undefined))
        throw Error("The web kit does not support conditional or probabilistic steps.");
      return i % stride === 0 && step && !step.rest && (step.hit || step.note) ? "1" : "0";
    }).join("");
  }
  if (!Object.values(rows).some((row) => row.includes("1"))) throw Error("Add some notes before sharing.");
  return loopSchema.parse({ format: LOOP, version: 1, bpm: file.bpm, bank: "glasshouse-v1", rows });
}

export function loopSong(input: unknown, title: string): SongFile {
  const loop = loopSchema.parse(input);
  const pitch = ["D4", "F4", "A4", "E5", "D5", "C5", "A4", "F4"];
  const bass = ["D2", "A1", "C2", "Bb1"];
  return {
    version: 3,
    name: title,
    timestamp: Date.now(),
    bpm: loop.bpm,
    timeSignature: [4, 4],
    key: "D",
    scale: "minor",
    sections: [],
    arrangement: [],
    customPatches: [],
    tracks: names.map((id, index) => ({
      id,
      name: id,
      instrument: ["synth", "sub-bass", "hihat", "kick"][index],
      volume: -10,
      pattern: {
        subdivision: "16n",
        notes: Array.from(loop.rows[id], (bit, i) =>
          bit === "0"
            ? { rest: true }
            : index < 2
              ? { note: index === 0 ? pitch[i % 8] : bass[i >> 2] }
              : { hit: true },
        ),
      },
    })),
  };
}
