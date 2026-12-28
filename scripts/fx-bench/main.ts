import * as Tone from "tone";
import { AudioEngine, type SongFile } from "../../src/engine/engine";
import type { EffectConfig } from "../../src/engine/presets";
import "../../src/library";

/**
 * Times the audio thread's own work: OfflineAudioContext.startRendering runs the
 * same graph as playback, flat out, with no interface or scheduling in the way.
 * `load` is render time over audio time, so 0.10 is a tenth of one core.
 */
const RATE = 48_000;
const nodes = { on: false, count: 0, kinds: {} as Record<string, number> };
for (const key of Object.getOwnPropertyNames(BaseAudioContext.prototype)) {
  if (!key.startsWith("create") || /Buffer$|PeriodicWave/.test(key)) continue;
  const proto = BaseAudioContext.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  const make = proto[key];
  proto[key] = function (this: BaseAudioContext, ...args: unknown[]) {
    if (nodes.on && this instanceof OfflineAudioContext && this.length > RATE * 5) {
      nodes.count++;
      nodes.kinds[key.slice(6)] = (nodes.kinds[key.slice(6)] ?? 0) + 1;
    }
    return make.apply(this, args);
  };
}

let seed = 1;
Math.random = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};

async function render(song: SongFile, seconds: number, prepare?: (engine: AudioEngine) => void) {
  seed = 1;
  const raw = new OfflineAudioContext(2, Math.ceil(seconds * RATE), RATE);
  const context = new Tone.OfflineContext(raw);
  Tone.setContext(context);
  const ready: Promise<unknown>[] = [];
  const generate = Tone.Reverb.prototype.generate;
  Tone.Reverb.prototype.generate = function (this: Tone.Reverb) {
    const done = generate.call(this);
    ready.push(done);
    return done;
  };
  let ms = 0;
  const start = raw.startRendering.bind(raw);
  raw.startRendering = async () => {
    const t = performance.now();
    const out = await start();
    ms = performance.now() - t;
    return out;
  };
  nodes.on = true;
  nodes.count = 0;
  nodes.kinds = {};
  const engine = new AudioEngine();
  try {
    await engine.importSong(structuredClone(song));
    prepare?.(engine);
    nodes.on = false;
    await Promise.all(ready);
    await new Promise((done) => setTimeout(done, 50));
    await engine.play();
    const buffer = await context.render();
    const channels = [buffer.getChannelData(0), buffer.getChannelData(1)];
    let peak = 0;
    for (const channel of channels) for (const v of channel) peak = Math.max(peak, Math.abs(v));
    return { load: ms / 1000 / seconds, nodes: nodes.count, kinds: nodes.kinds, peak, channels };
  } finally {
    Tone.Reverb.prototype.generate = generate;
    engine.clear();
    context.dispose();
  }
}

/** One held-note part per copy of the effect, so an effect's own cost is what differs. */
function rig(fx: EffectConfig[], copies: number): SongFile {
  return {
    version: 3, timestamp: 0, bpm: 120, timeSignature: [4, 4], key: "C", scale: "minor", sections: [], arrangement: [], customPatches: [],
    tracks: Array.from({ length: copies }, (_, i) => ({ id: `t${i}`, name: `t${i}`, instrument: "noise-sweep", volume: -30, fx, pattern: { subdivision: "4n" as const, notes: [{ hit: true, duration: "4n" }] } })),
  };
}

const results = new Map<string, Float32Array[]>();
Object.assign(window, {
  async benchFx(fx: EffectConfig[], copies: number, seconds: number, keep?: string) {
    const { channels, ...out } = await render(rig(fx, copies), seconds);
    if (keep) results.set(keep, channels);
    return out;
  },
  async benchSong(song: SongFile, seconds: number, keep?: string) {
    const { channels, ...out } = await render(song, seconds);
    if (keep) results.set(keep, channels);
    return out;
  },
  pcm: (key: string) => results.get(key)!.map((channel) => {
    const bytes = new Uint8Array(channel.buffer, channel.byteOffset, channel.byteLength);
    let text = "";
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
  }),
  effectTypes: AudioEngine.EFFECT_TYPES,
  benchReady: true,
});
