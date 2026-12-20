import { z } from "zod";
import type { SongFile } from "../src/engine/engine";

export const PROJECT = "music.omnisynth.project";
export const LOOP = "music.omnisynth.loop";
/** Use the same JSON representation as a local project. Electron IPC keeps
 * optional undefined properties that the Files SDK cannot accept as JSON. */
export function privateProjectData(data: unknown) {
  if (!data || typeof data !== "object" || !("version" in data) || data.version !== 3) {
    throw Error("Unsupported project.");
  }
  const json = JSON.stringify(data);
  if (new TextEncoder().encode(json).length > 1048576) throw Error("Project exceeds 1 MB.");
  return JSON.parse(json);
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
    const preferred = names.find((n) => track.id === n) ?? names.find((n) => track.instrument.includes(n));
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
