import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import * as Tone from "tone";
import { AudioEngine } from "./engine";
import type { Subdivision } from "./patterns";

type Part = { config: { id: string; pattern: { subdivision: Subdivision; notes: unknown[] } }; current: { notes: unknown[] }; rules: unknown[]; stepIndex: number; nextTick?: number };
type Inner = {
  tracks: Map<string, Part>;
  arrive(tick: number, time: number): void;
  advanceBarClock(track: Part, subdivision: Subdivision, time?: number): void;
};

const context = Tone.getContext();
before(() => {
  Tone.setContext({ isOffline: false, sampleRate: 48_000, transport: { bpm: { value: 120 }, PPQ: 192, timeSignature: 4 } } as unknown as Tone.BaseContext);
});
after(() => { Tone.setContext(context); });

/** Run the parts tick by tick, the way their loops do, and note which section and step each one plays. */
function play(order: [string, Subdivision][], bars: number) {
  const engine = new AudioEngine();
  const inner = engine as unknown as Inner;
  const ticks = (subdivision: Subdivision) => Math.round(Tone.Time(subdivision).toTicks());
  for (const [id, subdivision] of order) {
    const pattern = { subdivision, notes: [{}] };
    inner.tracks.set(id, { config: { id, pattern }, current: pattern, rules: [], stepIndex: 0, nextTick: 0 });
  }
  const sections = (engine as unknown as { sections: Map<string, unknown> }).sections;
  for (const id of ["a", "b"]) sections.set(id, { id, name: id, bars: 1, trackPatterns: {} });
  engine.setArrangement(["a", "b"]);
  const played: Record<string, string[]> = Object.fromEntries(order.map(([id]) => [id, []]));
  const bar = ticks("4n") * 4, finest = ticks("32n");
  for (let tick = 0; tick < bar * bars; tick += finest) {
    for (const [id, track] of inner.tracks) {
      const subdivision = track.config.pattern.subdivision;
      if (tick % ticks(subdivision)) continue;
      inner.arrive(tick, 0);
      track.nextTick = tick + ticks(subdivision);
      played[id].push(`${engine.getCurrentSection()?.id}${track.stepIndex}`);
      track.stepIndex++;
      inner.advanceBarClock(track, subdivision, 0);
    }
  }
  return played;
}

const expected = (steps: number) => ["a", "b", "a"].flatMap((id) => Array.from({ length: steps }, (_, i) => `${id}${i}`));

for (const order of [
  [["slow", "4n"], ["fast", "16n"]],
  [["fast", "16n"], ["slow", "4n"]],
  [["middle", "8n"], ["fast", "32n"], ["slow", "4n"]],
] as [string, Subdivision][][]) {
  test(`every part changes section on the bar line with ${order.map(([, s]) => s).join(", ")} parts`, () => {
    const played = play(order, 3);
    const steps: Record<string, number> = { "4n": 4, "8n": 8, "16n": 16, "32n": 32 };
    for (const [id, subdivision] of order) assert.deepEqual(played[id], expected(steps[subdivision]), id);
  });
}
