/**
 * The studio palette: finished drum hits and playable instruments, designed here
 * as code. Each sound is rendered once into memory and then played back like a
 * recording, so a seven-voice supersaw costs the audio thread as much as a hi-hat
 * and nothing has to be downloaded or licensed.
 *
 * The recipe they share: a centred low end, detuned pairs panned apart above it,
 * a separate short attack, and nothing below the fundamental.
 *
 * Pure number crunching: no audio context, so the same code runs in tests.
 */

export interface Rendered {
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
  /** Seconds. A held note repeats this stretch, which lines up with itself exactly. */
  loop?: [number, number];
}

export interface StudioSound {
  /** MIDI notes that are rendered. A note in between plays the nearest one. Drums have none. */
  zones?: number[];
  /** How many strengths are rendered, softest first. */
  layers: number;
  /** Different hits per strength, so a repeated drum never sounds typed. */
  takes: number;
  /** One note at a time: a new note ends the last one. */
  mono?: boolean;
  /** Seconds to fade out after a note ends. */
  release?: number;
  /** Loudness the finished sound is set to, as RMS over its first moments (dB). */
  level: number;
  render(rate: number, note: number, strength: number, random: () => number): Rendered;
}

const TAU = Math.PI * 2;
/** Sine read from a table: many times faster than Math.sin and exact to -140 dB. Takes turns, not radians. */
const SINE = Float64Array.from({ length: 8193 }, (_, i) => Math.sin((TAU * i) / 8192));
function sine(turns: number): number {
  const at = (turns - Math.floor(turns)) * 8192, i = at | 0;
  return SINE[i] + (SINE[i + 1] - SINE[i]) * (at - i);
}
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const cents = (value: number) => 2 ** (value / 1200);
const make = (rate: number, seconds: number): Rendered => {
  const length = Math.max(1, Math.round(rate * seconds));
  return { left: new Float32Array(length), right: new Float32Array(length) };
};
/** Falls to about a third every `time` seconds. */
const fall = (t: number, time: number) => Math.exp(-t / time);
const rise = (t: number, time: number) => t >= time ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * t) / time);

/** Repeatable noise: the same sound every time, on every computer. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rounds off the corner of a saw or pulse so it does not alias. `step` is cycles per sample. */
function corner(phase: number, step: number): number {
  if (phase < step) { const x = phase / step; return x + x - x * x - 1; }
  if (phase > 1 - step) { const x = (phase - 1) / step; return x * x + x + x + 1; }
  return 0;
}
const wrap = (phase: number) => phase - Math.floor(phase);
const saw = (phase: number, step: number) => 2 * phase - 1 - corner(phase, step);
const pulse = (phase: number, step: number, width: number) =>
  saw(phase, step) - saw(wrap(phase + 1 - width), step);

/** State-variable filter that stays stable while its cutoff moves. */
class Filter {
  private a = 0;
  private b = 0;
  private k: number;
  private g = 0;
  private a1 = 0;
  low = 0;
  band = 0;
  high = 0;
  private rate: number;
  constructor(rate: number, cutoff: number, q = 0.707) {
    this.rate = rate;
    this.k = 1 / q;
    this.tune(cutoff);
  }
  tune(cutoff: number): void {
    this.g = Math.tan((Math.PI * Math.min(cutoff, this.rate * 0.45)) / this.rate);
    this.a1 = 1 / (1 + this.g * (this.g + this.k));
  }
  run(input: number): this {
    const v3 = input - this.b;
    const v1 = this.a1 * (this.a + this.g * v3);
    const v2 = this.b + this.g * v1;
    this.a = 2 * v1 - this.a;
    this.b = 2 * v2 - this.b;
    this.band = v1 * this.k;
    this.low = v2;
    this.high = input - this.k * v1 - v2;
    return this;
  }
}

/** Four-pole low-pass, for the steep analogue sound. */
class Steep {
  private one: Filter;
  private two: Filter;
  constructor(rate: number, cutoff: number, resonance = 0) {
    this.one = new Filter(rate, cutoff, 0.54);
    this.two = new Filter(rate, cutoff, 1.3 + resonance);
  }
  tune(cutoff: number): void { this.one.tune(cutoff); this.two.tune(cutoff); }
  run(input: number): number { return this.two.run(this.one.run(input).low).low; }
}

/** Run a finished sound through something, once per side. */
function through(sound: Rendered, stage: () => (value: number, i: number) => number): Rendered {
  for (const side of [sound.left, sound.right]) {
    const run = stage();
    for (let i = 0; i < side.length; i++) side[i] = run(side[i], i);
  }
  return sound;
}
const highPass = (rate: number, cutoff: number, q = 0.707) => () => { const f = new Filter(rate, cutoff, q); return (value: number) => f.run(value).high; };
const drive = (amount: number) => () => { const top = Math.tanh(amount); return (value: number) => Math.tanh(value * amount) / top; };

/** A few early reflections, different on each side: the size of a good small room. */
function room(sound: Rendered, rate: number, amount: number, random: () => number, size = 1): Rendered {
  const dry = [sound.left.slice(), sound.right.slice()];
  [sound.left, sound.right].forEach((side, s) => {
    const damp = new Filter(rate, 6500), clear = new Filter(rate, 320);
    const taps = Array.from({ length: 14 }, (_, n) => ({
      at: Math.round(rate * size * (0.004 + 0.0052 * n + 0.003 * random())),
      gain: amount * 0.42 * Math.exp(-n / 5.5) * (random() < 0.5 ? -1 : 1),
      from: dry[(n + s) % 2],
    }));
    for (let i = 0; i < side.length; i++) {
      let wet = 0;
      for (const tap of taps) if (i >= tap.at) wet += tap.from[i - tap.at] * tap.gain;
      side[i] += clear.run(damp.run(wet).low).high;
    }
  });
  return sound;
}

function fadeEnd(sound: Rendered, rate: number, seconds: number): Rendered {
  const length = sound.left.length, n = Math.min(length, Math.round(rate * seconds));
  for (let i = 0; i < n; i++) {
    const gain = (i / n) ** 2;
    sound.left[length - 1 - i] *= gain;
    sound.right[length - 1 - i] *= gain;
  }
  return sound;
}

// ───────────────────────── Drums ─────────────────────────

interface KickShape { floor: number; sweep: number; sweepTime: number; snap: number; hold: number; tail: number; drive: number; click: number; seconds: number }
function kick(shape: KickShape) {
  return (rate: number, _note: number, strength: number, random: () => number): Rendered => {
    const out = make(rate, shape.seconds);
    const click = new Filter(rate, 3600, 0.8), body = new Filter(rate, 24);
    let phase = 0;
    for (let i = 0; i < out.left.length; i++) {
      const t = i / rate;
      phase += (shape.floor + shape.sweep * fall(t, shape.sweepTime) + shape.snap * strength * fall(t, 0.0032)) / rate;
      const gain = rise(t, 0.0006) * (t < shape.hold ? 1 : fall(t - shape.hold, shape.tail));
      const tone = Math.tanh(sine(phase) * gain * shape.drive) / Math.tanh(shape.drive);
      const tick = click.run((random() * 2 - 1) * fall(t, 0.0018)).band * shape.click * (0.35 + 0.65 * strength);
      out.left[i] = out.right[i] = body.run(tone * 0.92 + tick).high;
    }
    return fadeEnd(out, rate, 0.04);
  };
}

interface SnareShape { tone: number; body: number; bodyTime: number; noise: number; noiseTime: number; low: number; crack: number; room: number; seconds: number }
function snare(shape: SnareShape) {
  return (rate: number, _note: number, strength: number, random: () => number): Rendered => {
    const out = make(rate, shape.seconds);
    const wobble = 1 + (random() - 0.5) * 0.015;
    const sides = [0, 1].map(() => ({ cut: new Filter(rate, shape.low), top: new Filter(rate, 5200 + 6800 * strength, 0.6), snap: new Filter(rate, 4200, 0.9) }));
    let one = 0, two = 0;
    for (let i = 0; i < out.left.length; i++) {
      const t = i / rate;
      const bend = 1 + 0.75 * fall(t, 0.007);
      one += (shape.tone * wobble * bend) / rate;
      two += (shape.tone * 1.78 * wobble * bend) / rate;
      const body = (sine(one) + 0.55 * sine(two) * fall(t, 0.03)) * fall(t, shape.bodyTime) * shape.body;
      // The rattle blooms just after the stick, then dies in two stages like real wires.
      const wires = rise(t, 0.0015) * (0.72 * fall(t, shape.noiseTime * 0.42) + 0.28 * fall(t, shape.noiseTime * 1.35)) * shape.noise * (0.45 + 0.55 * strength);
      const hit = fall(t, 0.0022) * shape.crack * strength;
      const shared = random() * 2 - 1;
      sides.forEach((side, s) => {
        const hiss = shared * 0.72 + (random() * 2 - 1) * 0.62;
        const value = body + side.top.run(side.cut.run(hiss).high).low * wires + side.snap.run(hiss).band * hit;
        (s ? out.right : out.left)[i] = Math.tanh(value * 1.35);
      });
    }
    return fadeEnd(room(out, rate, shape.room, random), rate, 0.08);
  };
}

/** Snare and clap as one hit: a short tuned body, three quick hands and a burst that is gone in an eighth of a second. */
function backbeat(rate: number, _note: number, strength: number, random: () => number): Rendered {
  const out = make(rate, 0.5);
  const tone = 147 * (1 + (random() - 0.5) * 0.01);
  const shared = Float32Array.from({ length: out.left.length }, () => random() * 2 - 1);
  [out.left, out.right].forEach((side) => {
    const cut = new Filter(rate, 980), top = new Filter(rate, 4800 + 3200 * strength), hands = new Filter(rate, 1600, 1.15);
    let phase = 0;
    for (let i = 0; i < side.length; i++) {
      const t = i / rate;
      phase += (tone * (1 + 0.35 * fall(t, 0.006))) / rate;
      const body = (sine(phase) - 0.11 * sine(3 * phase)) * rise(t, 0.0008) * fall(t, 0.038) * 0.55;
      const hiss = shared[i] * 0.88 + (random() * 2 - 1) * 0.42;
      const burst = top.run(cut.run(hiss).high).low * rise(t, 0.0006) * fall(t, 0.052) * (0.5 + 0.5 * strength);
      const clapped = t < 0.039 ? fall(t % 0.013, 0.006) : fall(t - 0.039, 0.022) * 0.6;
      side[i] = Math.tanh((body + burst * 1.25 + hands.run(hiss).band * clapped * 0.6) * 1.1);
    }
  });
  return fadeEnd(room(out, rate, 0.4, random, 1.3), rate, 0.1);
}

function clap(rate: number, _note: number, strength: number, random: () => number): Rendered {
  const out = make(rate, 0.55);
  const hands = [0, 0.0095, 0.0205, 0.031].map((at) => at + random() * 0.0022);
  const shared = Float32Array.from({ length: out.left.length }, () => random() * 2 - 1);
  [out.left, out.right].forEach((side, s) => {
    const mid = new Filter(rate, 1250 + s * 90, 1.5), high = new Filter(rate, 2600, 0.7), cut = new Filter(rate, 480), top = new Filter(rate, 11500, 0.6);
    // Each side hears the hands a hair apart, which is most of a clap's width.
    const shift = s ? 0.0007 : 0;
    for (let i = 0; i < side.length; i++) {
      const t = i / rate;
      let gain = 0;
      for (let h = 0; h < hands.length; h++) {
        const since = t - hands[h] - shift * h;
        if (since >= 0) gain += h === 3 ? 0.95 * fall(since, 0.017) + 0.34 * fall(since, 0.085) : 0.8 * fall(since, 0.0032);
      }
      const hiss = shared[i] * 0.8 + (random() * 2 - 1) * 0.55;
      const value = cut.run(mid.run(hiss).band * 1.7 + high.run(hiss).high * (0.18 + 0.32 * strength)).high * gain;
      side[i] = top.run(Math.tanh(value * 1.8)).low;
    }
  });
  return fadeEnd(room(out, rate, 0.55, random, 1.25), rate, 0.12);
}

/** Struck metal: many unrelated tones that each fade at their own speed, and a hiss on top. */
function metal(shape: { from: number; to: number; tones: number; time: number; hiss: number; hissTime: number; seconds: number; cut: number; attack?: number; ping?: number }) {
  return (rate: number, _note: number, strength: number, random: () => number): Rendered => {
    const out = make(rate, shape.seconds);
    const bright = 0.55 + 0.45 * strength;
    const attack = shape.attack ?? 0.0004;
    for (let n = 0; n < shape.tones; n++) {
      const place = (n + random()) / shape.tones;
      const frequency = shape.from * (shape.to / shape.from) ** place;
      if (frequency > rate * 0.44) continue;
      const step = (TAU * frequency) / rate;
      const time = shape.time * (0.45 + 1.1 * random()) * (1.25 - 0.75 * place);
      const gain = (0.35 + random()) * (place > 0.6 ? bright : 1) / Math.sqrt(shape.tones);
      const pan = random();
      const toLeft = gain * Math.cos((0.18 + pan * 0.64) * Math.PI / 2), toRight = gain * Math.sin((0.18 + pan * 0.64) * Math.PI / 2);
      // A turning point instead of Math.sin: the same tone, several times faster.
      const start = random() * TAU, keep = Math.exp(-1 / (time * rate));
      let re = Math.cos(start), im = Math.sin(start);
      const cos = Math.cos(step) * keep, sin = Math.sin(step) * keep;
      const length = Math.min(out.left.length, Math.round(time * 8 * rate));
      for (let i = 0; i < length; i++) {
        out.left[i] += im * toLeft;
        out.right[i] += im * toRight;
        const next = re * cos - im * sin;
        im = re * sin + im * cos;
        re = next;
      }
    }
    const ping = shape.ping ?? 0;
    [out.left, out.right].forEach((side) => {
      const cut = new Filter(rate, shape.cut, 0.8), again = new Filter(rate, shape.cut * 0.8);
      for (let i = 0; i < side.length; i++) {
        const t = i / rate;
        const hiss = (random() * 2 - 1) * shape.hiss * bright * (fall(t, shape.hissTime) + 0.9 * fall(t, 0.0025));
        const bell = ping ? ping * (sine(3170 * t) + 0.6 * sine(4630 * t)) * fall(t, 0.05) : 0;
        side[i] = again.run(cut.run(side[i] + hiss + bell).high).high * rise(t, attack);
      }
    });
    return fadeEnd(out, rate, shape.seconds * 0.3);
  };
}

function shaker(rate: number, _note: number, strength: number, random: () => number): Rendered {
  const out = make(rate, 0.16);
  const lead = 0.014 + random() * 0.006;
  const shared = Float32Array.from({ length: out.left.length }, () => random() * 2 - 1);
  [out.left, out.right].forEach((side) => {
    const cut = new Filter(rate, 5200, 0.9), top = new Filter(rate, 9800, 1.1);
    let grain = 0;
    for (let i = 0; i < side.length; i++) {
      const t = i / rate;
      // Beads, not steam: the level jumps at random as they land.
      if (random() < 0.09) grain = 0.35 + random();
      grain *= 0.996;
      const hiss = (shared[i] * 0.85 + (random() * 2 - 1) * 0.5) * (0.35 + grain);
      cut.run(hiss);
      const gain = t < lead ? (t / lead) ** 2 : fall(t - lead, 0.022 + 0.018 * strength);
      side[i] = (cut.high * 0.7 + top.run(hiss).band * (0.3 + 0.4 * strength)) * gain;
    }
  });
  return fadeEnd(out, rate, 0.03);
}

function snap(rate: number, _note: number, strength: number, random: () => number): Rendered {
  const out = make(rate, 0.3);
  const pitch = 1850 * (1 + (random() - 0.5) * 0.06);
  const shared = Float32Array.from({ length: out.left.length }, () => random() * 2 - 1);
  [out.left, out.right].forEach((side, s) => {
    const one = new Filter(rate, pitch * (1 + s * 0.02), 5), two = new Filter(rate, pitch * 2.4, 3), cut = new Filter(rate, 700);
    for (let i = 0; i < side.length; i++) {
      const t = i / rate;
      const hiss = (shared[i] * 0.85 + (random() * 2 - 1) * 0.5) * (fall(t, 0.0035) + (t > 0.011 ? 0.7 * fall(t - 0.011, 0.011) : 0));
      side[i] = Math.tanh(cut.run(one.run(hiss).band * 3 + two.run(hiss).band * (0.8 + strength)).high * 1.6);
    }
  });
  return fadeEnd(room(out, rate, 0.7, random, 1.1), rate, 0.08);
}

function handDrum(rate: number, note: number, strength: number, random: () => number): Rendered {
  const out = make(rate, 0.6);
  const base = hz(note);
  const modes = [[1, 1, 0.15], [1.59, 0.4, 0.07], [2.14, 0.28, 0.05], [2.65, 0.16, 0.035]];
  const phases = modes.map(() => 0);
  const slap = new Filter(rate, 2300, 1.1), cut = new Filter(rate, base * 0.6);
  for (let i = 0; i < out.left.length; i++) {
    const t = i / rate;
    const bend = 1 + 0.16 * fall(t, 0.018);
    let value = 0;
    modes.forEach(([ratio, gain, time], m) => {
      phases[m] += (base * ratio * bend) / rate;
      value += Math.sin(TAU * phases[m]) * gain * fall(t, time * (0.8 + 0.4 * strength));
    });
    value += slap.run((random() * 2 - 1) * fall(t, 0.006)).band * (0.3 + 0.9 * strength);
    out.left[i] = out.right[i] = Math.tanh(cut.run(value * rise(t, 0.0005)).high * 1.2);
  }
  return fadeEnd(room(out, rate, 0.4, random), rate, 0.1);
}

interface EightShape { drive: number; lean: number; grit: number; top: number; punch: number; time: number; seconds: number }
/**
 * A tuned 808. The sine is pushed into a clipper, so it stays level while it
 * rings and grows the harmonics that phones and laptops can play. The grit is a
 * second, much harder clip with the low end taken out, laid over a clean sub.
 */
function eight(shape: EightShape) {
  return (rate: number, note: number, strength: number, random: () => number): Rendered => {
    const out = make(rate, shape.seconds), base = hz(note);
    const click = new Filter(rate, 2800, 0.8), warm = new Steep(rate, shape.top), cut = new Filter(rate, 22);
    const over = new Filter(rate, 190), smooth = new Steep(rate, shape.top * 1.5);
    const push = shape.drive * (0.6 + 0.4 * strength);
    let phase = 0;
    for (let i = 0; i < out.left.length; i++) {
      const t = i / rate;
      phase += (base * (1 + shape.punch * fall(t, 0.011) + 0.35 * fall(t, 0.045))) / rate;
      const gain = rise(t, 0.0008) * (0.2 * fall(t, 0.09) + 0.8 * fall(t, shape.time));
      const pure = sine(phase) * gain;
      // Leaning on one side of the curve adds the even harmonics that carry the pitch.
      const lean = shape.lean * gain;
      const warmed = warm.run((Math.tanh(pure * push + lean) - Math.tanh(lean)) / Math.tanh(push));
      const torn = shape.grit ? smooth.run(over.run(Math.max(-1, Math.min(1, pure * push * 4 + lean))).high) * shape.grit * (0.5 + 0.5 * strength) * Math.min(1, gain * 3) : 0;
      out.left[i] = out.right[i] = cut.run(pure * 0.3 + warmed * 0.75 + torn + click.run((random() * 2 - 1) * fall(t, 0.0016)).band * 0.45 * strength).high;
    }
    return fadeEnd(out, rate, 0.5);
  };
}

/** Rap snare: a knock, a crack and a short dry clap, clipped together so they land as one hit. */
function trapSnare(rate: number, _note: number, strength: number, random: () => number): Rendered {
  const out = make(rate, 0.42), tone = 196 * (1 + (random() - 0.5) * 0.01);
  const shared = Float32Array.from({ length: out.left.length }, () => random() * 2 - 1);
  [out.left, out.right].forEach((side) => {
    const wires = new Filter(rate, 1500), top = new Filter(rate, 7000 + 5000 * strength, 0.6), crack = new Filter(rate, 3100, 1.1), hands = new Filter(rate, 1500, 1.3);
    let one = 0, two = 0;
    for (let i = 0; i < side.length; i++) {
      const t = i / rate, bend = 1 + 0.9 * fall(t, 0.006);
      one += (tone * bend) / rate;
      two += (tone * 1.72 * bend) / rate;
      const knock = (sine(one) * fall(t, 0.04) + 0.5 * sine(two) * fall(t, 0.022)) * rise(t, 0.0005) * 0.68;
      const hiss = shared[i] * 0.85 + (random() * 2 - 1) * 0.45;
      const rattle = top.run(wires.run(hiss).high).low * (0.75 * fall(t, 0.028) + 0.25 * fall(t, 0.095)) * (0.45 + 0.55 * strength);
      const clapped = t < 0.022 ? fall(t % 0.011, 0.004) : fall(t - 0.022, 0.03) * 0.8;
      const value = knock + rattle * 0.95 + crack.run(hiss).band * fall(t, 0.012) * 1.5 * strength + hands.run(hiss).band * clapped * 1.25;
      side[i] = Math.tanh(value * 1.9);
    }
  });
  return fadeEnd(room(out, rate, 0.22, random, 0.8), rate, 0.1);
}

/** Dry rap clap: three quick hands and almost no room, clipped until it is all front. */
function dryClap(rate: number, _note: number, strength: number, random: () => number): Rendered {
  const out = make(rate, 0.35), gap = 0.0085 + random() * 0.001;
  const shared = Float32Array.from({ length: out.left.length }, () => random() * 2 - 1);
  [out.left, out.right].forEach((side) => {
    const mid = new Filter(rate, 1350, 1.7), high = new Filter(rate, 3000, 0.8), cut = new Filter(rate, 600), top = new Filter(rate, 9500, 0.6);
    for (let i = 0; i < side.length; i++) {
      const t = i / rate, last = t - gap * 2;
      const gain = last < 0 ? 0.8 * fall(t % gap, 0.003) : 0.9 * fall(last, 0.02) + 0.2 * fall(last, 0.06);
      const hiss = shared[i] * 0.9 + (random() * 2 - 1) * 0.4;
      side[i] = top.run(Math.tanh(cut.run(mid.run(hiss).band * 1.8 + high.run(hiss).band * (0.35 + 0.35 * strength)).high * gain * 3)).low;
    }
  });
  return fadeEnd(room(out, rate, 0.15, random, 0.7), rate, 0.1);
}

/** Rap hat: the six square waves of a drum machine hat, kept only at the top. Hits barely differ, so fast rolls stay even. */
function trapHat(rate: number, _note: number, strength: number, random: () => number): Rendered {
  const out = make(rate, 0.12);
  const tones = [205.3, 304.4, 369.6, 522.7, 800, 1053].map((frequency) => ({ step: (frequency * 4.1) / rate, phase: random() }));
  const metal = Float32Array.from({ length: out.left.length }, () => tones.reduce((sum, tone) => {
    tone.phase = wrap(tone.phase + tone.step);
    return sum + pulse(tone.phase, tone.step, 0.5);
  }, 0) / 6);
  [out.left, out.right].forEach((side) => {
    const cut = new Filter(rate, 7600, 0.9), again = new Filter(rate, 6400), top = new Filter(rate, 12500 + 3500 * strength, 0.6);
    for (let i = 0; i < side.length; i++) {
      const t = i / rate;
      const value = metal[i] * 0.95 + (random() * 2 - 1) * 0.32;
      side[i] = top.run(again.run(cut.run(value).high).high).low * rise(t, 0.0003) * (0.7 * fall(t, 0.011) + 0.3 * fall(t, 0.026));
    }
  });
  return fadeEnd(out, rate, 0.04);
}

function impact(rate: number, _note: number, _strength: number, random: () => number): Rendered {
  const out = make(rate, 4);
  let phase = 0;
  const sub = new Float32Array(out.left.length);
  for (let i = 0; i < sub.length; i++) {
    const t = i / rate;
    phase += (34 + 90 * fall(t, 0.09)) / rate;
    sub[i] = Math.tanh(sine(phase) * 2.2 * rise(t, 0.001) * fall(t, 0.75)) * 0.8;
  }
  [out.left, out.right].forEach((side) => {
    const wash = new Filter(rate, 6000, 0.6), cut = new Filter(rate, 140);
    for (let i = 0; i < side.length; i++) {
      const t = i / rate;
      if (i % 64 === 0) wash.tune(500 + 9500 * fall(t, 0.35));
      side[i] = sub[i] + cut.run(wash.run(random() * 2 - 1).low).high * (0.75 * fall(t, 0.05) + 0.34 * fall(t, 1));
    }
  });
  return fadeEnd(room(out, rate, 0.7, random, 2.4), rate, 1.5);
}

// ───────────────────────── Held notes ─────────────────────────

/**
 * Lets a held note repeat without a seam: the loop is a whole number of cycles,
 * and everything that drifts (detuning, slow movement) completes whole turns in it.
 */
export class Seam {
  readonly base: number;
  readonly start: number;
  readonly length: number;
  private rate: number;
  constructor(rate: number, note: number, lead: number, seconds: number) {
    this.rate = rate;
    const wanted = hz(note);
    const turns = Math.round(wanted * seconds);
    this.length = Math.round((turns * rate) / wanted);
    this.base = (turns * rate) / this.length;
    this.start = Math.round(lead * rate);
  }
  /** The closest pitch to `ratio` times the note that fits the loop. */
  pitch(ratio: number): number { return this.pitches([ratio])[0]; }
  /**
   * The same for voices from low to high, kept apart so that low notes stay as thick as high ones.
   * On the deepest notes the next pitch along is too far away to be in tune, so there voices may meet.
   */
  pitches(ratios: number[]): number[] {
    const turns = ratios.map((ratio) => Math.round((this.base * ratio * this.length) / this.rate));
    if (1200 * Math.log2(1 + 1 / Math.min(...turns)) > 10) return turns.map((turn) => (turn * this.rate) / this.length);
    const middle = turns.length >> 1;
    for (let n = middle; n < turns.length; n++) if (n) turns[n] = Math.max(turns[n], turns[n - 1] + (n === middle ? 0 : 1));
    for (let n = middle - 1; n >= 0; n--) turns[n] = Math.min(turns[n], turns[n + 1] - 1);
    return turns.map((turn) => (turn * this.rate) / this.length);
  }
  /** A slow movement that turns `count` times in the loop. */
  slow(count: number): number { return (count * this.rate) / this.length; }
  make(): Rendered {
    const total = this.start + this.length;
    return { left: new Float32Array(total), right: new Float32Array(total), loop: [this.start / this.rate, total / this.rate] };
  }
}

interface Voice { step: number; phase: number; left: number; right: number }
/** Detuned copies spread evenly from left to right. `detune` and `width` are the outermost ones. */
function spread(seam: Seam, rate: number, count: number, detune: number, width: number, random: () => number, ratio = 1): Voice[] {
  const places = Array.from({ length: count }, (_, n) => count === 1 ? 0 : (2 * n) / (count - 1) - 1);
  const ratios = places.map((place) => ratio * cents(detune * place));
  const pitches = detune > 0 ? seam.pitches(ratios) : ratios.map((one) => seam.pitch(one));
  return places.map((place, n) => {
    // Outer voices alternate sides, so neither ear gets all the sharp ones.
    const pan = 0.5 + 0.5 * width * place * (n % 2 ? -1 : 1);
    return {
      step: pitches[n] / rate, phase: random(),
      left: Math.cos((pan * Math.PI) / 2), right: Math.sin((pan * Math.PI) / 2),
    };
  });
}

/** How many samples pass between filter moves. */
const CONTROL = 16;

interface AnalogShape {
  lead: number; loop: number; voices: number; detune: number; width: number;
  /** Second bank an octave (or any ratio) away. */
  second?: { ratio: number; gain: number; voices: number; detune: number };
  pulse?: number;
  sub?: number;
  attack: number;
  /** Where the level settles and how fast. */
  sustain: number; decay: number;
  /** Cutoff in Hz at rest, how many times higher it starts, and how fast it closes. */
  cutoff: number; open: number; close: number; track?: number; resonance?: number;
  /** How far a slow sweep moves the cutoff, in octaves, and turns per loop. */
  drift?: number; turns?: number;
  drive?: number; cut?: number; tick?: number; air?: number;
}
function analog(shape: AnalogShape) {
  return (rate: number, note: number, strength: number, random: () => number): Rendered => {
    const seam = new Seam(rate, note, shape.lead, shape.loop), out = seam.make(), base = seam.base;
    const first = spread(seam, rate, shape.voices, shape.detune, shape.width, random);
    const second = shape.second ? spread(seam, rate, shape.second.voices, shape.second.detune, shape.width, random, shape.second.ratio) : [];
    const secondGain = (shape.second?.gain ?? 0) / Math.sqrt(second.length || 1), gain = 1 / Math.sqrt(shape.voices);
    const top = [new Steep(rate, 1000, shape.resonance), new Steep(rate, 1000, shape.resonance)];
    const follow = (base / 261.6) ** (shape.track ?? 0.4);
    const cut = shape.cut ?? base * 0.72;
    const under = [new Filter(rate, cut), new Filter(rate, cut)], tick = new Filter(rate, 3400, 0.9);
    const sweep = seam.slow(shape.turns ?? 1), push = shape.drive ?? 0;
    const hiss = shape.air ? new Filter(rate, 7000) : null;
    let subPhase = 0;
    for (let i = 0; i < out.left.length; i++) {
      const t = i / rate;
      if (i % CONTROL === 0) {
        const move = shape.drift ? 2 ** (shape.drift * sine(sweep * (t - shape.lead))) : 1;
        const cutoff = Math.min(rate * 0.42, shape.cutoff * follow * move * (0.55 + 0.45 * strength) * (1 + (shape.open - 1) * strength * fall(t, shape.close)));
        top[0].tune(cutoff);
        top[1].tune(cutoff * 1.04);
      }
      let left = 0, right = 0;
      for (const voice of first) {
        voice.phase = wrap(voice.phase + voice.step);
        const value = shape.pulse ? pulse(voice.phase, voice.step, shape.pulse) * 0.8 : saw(voice.phase, voice.step);
        left += value * voice.left * gain;
        right += value * voice.right * gain;
      }
      for (const voice of second) {
        voice.phase = wrap(voice.phase + voice.step);
        const value = saw(voice.phase, voice.step) * secondGain;
        left += value * voice.left;
        right += value * voice.right;
      }
      const level = rise(t, shape.attack) * (shape.sustain + (1 - shape.sustain) * fall(Math.max(0, t - shape.attack), shape.decay));
      left = top[0].run(left);
      right = top[1].run(right);
      if (push) { left = Math.tanh(left * push) / Math.tanh(push); right = Math.tanh(right * push) / Math.tanh(push); }
      left = under[0].run(left).high * level;
      right = under[1].run(right).high * level;
      if (shape.sub) {
        subPhase = wrap(subPhase + base / rate);
        const low = sine(subPhase) * shape.sub * level;
        left += low;
        right += low;
      }
      if (shape.tick) {
        const hit = tick.run((random() * 2 - 1) * fall(t, 0.0025)).band * shape.tick * strength;
        left += hit;
        right += hit;
      }
      if (hiss) {
        const breath = hiss.run(random() * 2 - 1).high * shape.air! * level;
        left += breath;
        right -= breath * 0.6;
      }
      out.left[i] = left;
      out.right[i] = right;
    }
    return closeSeam(out, rate);
  };
}

/** What has not fully settled by the loop (a closing filter, noise) is blended across its last moments. */
function closeSeam(sound: Rendered, rate: number): Rendered {
  const [start, end] = sound.loop!.map((at) => Math.round(at * rate));
  const n = Math.min(Math.round(0.12 * rate), start, end - start);
  for (const side of [sound.left, sound.right]) {
    for (let i = 0; i < n; i++) {
      const mix = (i + 1) / n;
      side[end - n + i] = side[end - n + i] * (1 - mix) + side[start - n + i] * mix;
    }
  }
  return sound;
}

interface Partial { ratio: number; gain: number; time?: number; detune?: number; wobble?: number }
/** Steady tones added together: organs, glass and soft basses. Those with a `time` fade away. */
function additive(shape: { lead: number; loop: number; partials: Partial[]; attack: number; width: number; click?: number; swirl?: number; turns?: number; drive?: number; bloom?: number }) {
  return (rate: number, note: number, strength: number, random: () => number): Rendered => {
    const seam = new Seam(rate, note, shape.lead, shape.loop), out = seam.make();
    for (const partial of shape.partials) {
      for (const sign of partial.detune ? [-1, 1] : [0]) {
        const frequency = seam.pitch(partial.ratio * cents(sign * (partial.detune ?? 0)));
        if (frequency > rate * 0.4) continue;
        const step = frequency / rate, start = partial.detune ? random() : 0;
        const pan = 0.5 + 0.5 * shape.width * sign, turn = random(), slow = seam.slow(1 + Math.floor(random() * 3)) / rate;
        const gain = partial.gain * (sign ? Math.SQRT1_2 : 1) * (partial.ratio > 2 ? 0.55 + 0.45 * strength : 1);
        const left = Math.cos((pan * Math.PI) / 2) * gain, right = Math.sin((pan * Math.PI) / 2) * gain;
        const keep = partial.time ? Math.exp(-1 / (partial.time * rate)) : 1;
        let fading = 1;
        for (let i = 0; i < out.left.length; i++) {
          const level = fading * (partial.wobble ? 1 - partial.wobble * (0.5 + 0.5 * sine(slow * (i - seam.start) + turn)) : 1);
          fading *= keep;
          const value = sine(step * i + start) * level;
          out.left[i] += value * left;
          out.right[i] += value * right;
        }
      }
    }
    const swirl = seam.slow(shape.turns ?? 1), knock = new Filter(rate, 2600, 0.8);
    for (let i = 0; i < out.left.length; i++) {
      const t = i / rate, level = rise(t, shape.attack);
      const turn = shape.swirl ? shape.swirl * sine(swirl * (t - shape.lead)) : 0;
      const hit = shape.click ? knock.run((random() * 2 - 1) * fall(t, 0.003)).band * shape.click : 0;
      let left = (out.left[i] * (1 + turn)) * level + hit, right = (out.right[i] * (1 - turn)) * level + hit;
      if (shape.drive) { left = Math.tanh(left * shape.drive) / shape.drive; right = Math.tanh(right * shape.drive) / shape.drive; }
      out.left[i] = left;
      out.right[i] = right;
    }
    return closeSeam(out, rate);
  };
}

/** One tone bending another: electric pianos, bells, plucks and rubbery basses. Rings out by itself. */
interface Operator { ratio: number; index: number; indexTime: number; indexRest?: number; modulator: number; gain: number; time: number; detune?: number }
function struck(shape: { seconds: number; operators: Operator[]; width: number; attack?: number; click?: number; cut?: number; drive?: number; sway?: number; scale?: number }) {
  return (rate: number, note: number, strength: number, random: () => number): Rendered => {
    const base = hz(note);
    // Low strings ring longer than high ones.
    const ring = (261.6 / base) ** (shape.scale ?? 0.35);
    const out = make(rate, Math.min(5, shape.seconds * Math.max(0.7, ring)));
    for (const operator of shape.operators) {
      for (const sign of operator.detune ? [-1, 1] : [0]) {
        const carrier = (base * operator.ratio * cents(sign * (operator.detune ?? 0))) / rate;
        if (carrier > 0.4) continue;
        const modulator = (base * operator.modulator) / rate;
        // Fewer sidebands up high, where they would fold back.
        const room = Math.max(0, Math.min(1, (rate * 0.42 - base * operator.ratio) / (base * operator.modulator * 4)));
        const index = (operator.index * (0.3 + 0.7 * strength) * room) / TAU, rest = operator.indexRest ?? 0;
        const pan = 0.5 + 0.5 * shape.width * sign;
        const gain = operator.gain * (sign ? Math.SQRT1_2 : 1);
        const left = Math.cos((pan * Math.PI) / 2) * gain, right = Math.sin((pan * Math.PI) / 2) * gain;
        const keep = Math.exp(-1 / (operator.time * ring * rate)), dull = Math.exp(-1 / (operator.indexTime * rate));
        // Nothing is left to hear long before the end of the short parts.
        const length = Math.min(out.left.length, Math.round(operator.time * ring * rate * 9));
        let level = 1, bite = 1;
        for (let i = 0; i < length; i++) {
          const value = sine(carrier * i + index * (rest + (1 - rest) * bite) * sine(modulator * i)) * level;
          level *= keep;
          bite *= dull;
          out.left[i] += value * left;
          out.right[i] += value * right;
        }
      }
    }
    const knock = new Filter(rate, 3000, 0.8);
    for (let i = 0; i < out.left.length; i++) {
      const t = i / rate, level = rise(t, shape.attack ?? 0.001);
      const sway = shape.sway ? shape.sway * sine(4.6 * t) * rise(t, 0.4) : 0;
      const hit = shape.click ? knock.run((random() * 2 - 1) * fall(t, 0.0025)).band * shape.click * strength : 0;
      out.left[i] = out.left[i] * level * (1 + sway) + hit;
      out.right[i] = out.right[i] * level * (1 - sway) + hit;
    }
    if (shape.drive) through(out, drive(shape.drive));
    through(out, highPass(rate, shape.cut ?? base * 0.7));
    return fadeEnd(out, rate, out.left.length / rate * 0.35);
  };
}

/**
 * A choir that breathes: men below and women above, each singer with their own
 * vibrato and swell, all moving slowly between a closed "oo" and an open "oh".
 */
function choir(rate: number, note: number, strength: number, random: () => number): Rendered {
  const seam = new Seam(rate, note, 1, 4), out = seam.make();
  const vowel = (formants: number[][], floor: number) => (f: number) => formants.reduce((sum, [at, width, gain]) => sum + gain / (1 + ((f - at) / width) ** 2), floor);
  const closed = vowel([[330, 130, 1], [760, 130, 0.3], [2500, 280, 0.08]], 0.018), open = vowel([[520, 170, 1], [980, 170, 0.5], [2650, 320, 0.34], [3400, 380, 0.22]], 0.045);
  const size = 2048, singers = 10;
  for (let singer = 0; singer < singers; singer++) {
    // Every third singer is an octave down, unless that would crowd the bass.
    const low = singer % 3 === 1 && seam.base > 150, ratio = low ? 0.5 : 1, pitch = seam.base * ratio, mouth = (low ? 1.12 : 0.93) + 0.02 * (singer % 4);
    const shapes = [closed, open].map((shape) => {
      const cycle = new Float64Array(size + 1);
      for (let h = 1; h <= 40 && h * pitch < 7500; h++) {
        const gain = (shape(h * pitch * mouth) + (h === 1 ? 0.22 : 0)) / h ** 0.62 * (h * pitch > 1800 ? 0.4 + 0.6 * strength : 1), start = (h * h * 0.31 + singer * 0.17) % 1;
        for (let i = 0; i <= size; i++) cycle[i] += sine((h * i) / size + start) * gain;
      }
      return cycle;
    });
    const pan = 0.04 + 0.92 * (((singer * 7) % singers) / (singers - 1)), left = Math.cos((pan * Math.PI) / 2), right = Math.sin((pan * Math.PI) / 2);
    const step = seam.pitch(ratio * cents((random() - 0.5) * 24)) / rate, slow = seam.slow(17 + (singer % 7)) / rate, turning = seam.slow(1 + (singer % 2)) / rate;
    const depth = (pitch / (TAU * 5)) * 0.004 * (0.5 + random()), turn = random(), begin = random(), swell = random(), when = random() * 0.25;
    let level = 1, morph = 0;
    for (let i = 0; i < out.left.length; i++) {
      const from = i - seam.start;
      if (i % CONTROL === 0) {
        // The section opens and closes together, with each singer a little early or late.
        morph = 0.42 + 0.38 * sine(turning * from + when);
        level = (low ? 0.6 : 1) * (0.78 + 0.22 * sine(seam.slow(2 + (singer % 3)) / rate * from + swell));
      }
      const at = wrap(step * i + begin + depth * sine(slow * from + turn)) * size, k = at | 0, part = at - k;
      const one = shapes[0][k] + (shapes[0][k + 1] - shapes[0][k]) * part, two = shapes[1][k] + (shapes[1][k + 1] - shapes[1][k]) * part;
      const value = (one * (1 - morph) + two * morph) * level;
      out.left[i] += value * left;
      out.right[i] += value * right;
    }
  }
  const breath = [new Filter(rate, 3000, 0.6), new Filter(rate, 3700, 0.6)];
  for (let i = 0; i < out.left.length; i++) {
    const level = rise(i / rate, 0.28);
    out.left[i] = (out.left[i] + breath[0].run(random() * 2 - 1).band * 0.07) * level;
    out.right[i] = (out.right[i] + breath[1].run(random() * 2 - 1).band * 0.07) * level;
  }
  return closeSeam(out, rate);
}

/** A bass that talks: its overtones move from "oh" to "ee" while it is held. */
function growl(rate: number, note: number, strength: number, random: () => number): Rendered {
  const out = make(rate, 1.1), base = hz(note);
  const banks = [0, 1].map((s) => ({ one: new Filter(rate, 400, 4), two: new Filter(rate, 900, 5), three: new Filter(rate, 2600, 3), cut: new Filter(rate, 110), top: new Filter(rate, 7500, 0.6), phase: random(), step: (base * cents(s ? 7 : -7)) / rate }));
  let sub = 0, mod = 0;
  for (let i = 0; i < out.left.length; i++) {
    const t = i / rate;
    const talk = Math.sin(Math.PI * Math.min(1, t / 0.42)) ** 1.5;
    if (i % CONTROL === 0) for (const bank of banks) {
      bank.one.tune(320 + 330 * talk);
      bank.two.tune(760 + 1500 * talk * (0.6 + 0.4 * strength));
      bank.three.tune(2300 + 900 * talk);
    }
    sub += base / rate;
    mod += (base * 2) / rate;
    const level = rise(t, 0.003) * (t < 0.45 ? 1 : fall(t - 0.45, 0.13));
    const bend = (0.9 + 1.5 * talk) * sine(mod) / TAU;
    const low = sine(sub) * 0.75;
    banks.forEach((bank, s) => {
      bank.phase = wrap(bank.phase + bank.step);
      const source = saw(wrap(bank.phase + bend), Math.min(0.2, bank.step * 3)) * 0.9;
      const voiced = bank.one.run(source).band * 1.2 + bank.two.run(source).band * 1.1 + bank.three.run(source).band * 0.5;
      const upper = bank.cut.run(bank.top.run(Math.tanh(voiced * (2.4 + 1.6 * strength))).low).high;
      (s ? out.right : out.left)[i] = (low + upper * 0.55) * level;
    });
  }
  return fadeEnd(out, rate, 0.15);
}

// ───────────────────────── Night voices ─────────────────────────

/** Straight lines between points, the way a synth's envelope moves. `points` are [seconds, value]. */
function line(points: [number, number][]) {
  return (t: number): number => {
    for (let n = 1; n < points.length; n++) {
      const [from, a] = points[n - 1], [to, b] = points[n];
      if (t < to) return a + ((b - a) * Math.max(0, t - from)) / (to - from);
    }
    return points[points.length - 1][1];
  };
}

interface Layer {
  wave: "sine" | "saw" | "triangle" | "square";
  ratio: number; cents: number;
  /** 0 is left, 1 is right. */
  pan: number; gain: number;
  /** One tone bending this one: how far, at what multiple of the note, and how it calms down. */
  bend?: { amount: number; ratio: number; time: number; rest: number };
  /** Leaves the filters alone, so a sub stays whole. */
  clean?: boolean;
  level?: [number, number][];
}
interface LayeredShape {
  lead: number; loop: number;
  layers: Layer[];
  level: [number, number][];
  cut: number;
  /** Vibrato: speed in Hz and depth in cents. */
  sway?: { speed: number; cents: number };
  /** The low-pass: where it rests, how far it opens (octaves), and how it moves. */
  top: { cutoff: number; open: number; shape: [number, number][]; q: number; track: number; from: number };
}
/**
 * A few plain waves, each with its own place in the stereo field, behind one soft filter.
 * These are the voices of the app's own Afterglow sketch: warm, uncluttered, and quiet up top.
 */
function layered(shape: LayeredShape) {
  return (rate: number, note: number, strength: number, random: () => number): Rendered => {
    const seam = new Seam(rate, note, shape.lead, shape.loop), out = seam.make();
    const level = line(shape.level), open = line(shape.top.shape);
    const under = [new Filter(rate, shape.cut), new Filter(rate, shape.cut)];
    const top = [new Filter(rate, 1000, shape.top.q), new Filter(rate, 1000, shape.top.q)];
    const rest = shape.top.cutoff * 2 ** (((note - shape.top.from) / 12) * shape.top.track);
    const sway = shape.sway ? seam.slow(Math.max(1, Math.round(shape.sway.speed * shape.loop))) : 0, bendBy = shape.sway ? cents(shape.sway.cents) - 1 : 0;
    const wide = 2 ** (shape.top.open * (0.55 + 0.45 * strength)) - 1;
    const voices = shape.layers.map((layer) => ({
      ...layer, step: seam.pitch(layer.ratio * cents(layer.cents)) / rate, phase: layer.clean ? 0 : random(), turn: 0,
      other: layer.bend ? seam.pitch(layer.ratio * layer.bend.ratio * cents(layer.cents)) / rate : 0,
      left: Math.cos((layer.pan * Math.PI) / 2) * layer.gain, right: Math.sin((layer.pan * Math.PI) / 2) * layer.gain,
      own: layer.level ? line(layer.level) : null,
    }));
    for (let i = 0; i < out.left.length; i++) {
      const t = i / rate;
      if (i % CONTROL === 0) for (const filter of top) filter.tune(rest * (1 + wide * open(t)));
      const gain = level(t);
      const lean = sway ? 1 + bendBy * sine(sway * (t - shape.lead)) * rise(t, 0.35) : 1;
      let left = 0, right = 0, clean = 0;
      for (const voice of voices) {
        voice.phase = wrap(voice.phase + voice.step * lean);
        const own = voice.own ? voice.own(t) : gain;
        let value: number;
        if (voice.bend) {
          voice.turn = wrap(voice.turn + voice.other * lean);
          const { amount, time, rest: calm } = voice.bend;
          const depth = amount * (0.4 + 0.6 * strength) * (t < time ? 1 - ((1 - calm) * t) / time : calm);
          const at = wrap(voice.phase + (depth * sine(voice.turn)) / TAU);
          value = voice.wave === "triangle" ? 1 - 4 * Math.abs(at - 0.5) : sine(at);
        } else if (voice.wave === "saw") value = saw(voice.phase, voice.step);
        else if (voice.wave === "square") value = pulse(voice.phase, voice.step, 0.5);
        else if (voice.wave === "triangle") value = 1 - 4 * Math.abs(voice.phase - 0.5);
        else value = sine(voice.phase);
        value *= own;
        if (voice.clean) clean += value * voice.gain;
        else { left += value * voice.left; right += value * voice.right; }
      }
      out.left[i] = top[0].run(under[0].run(left).high).low + clean;
      out.right[i] = top[1].run(under[1].run(right).high).low + clean;
    }
    return closeSeam(out, rate);
  };
}

// ───────────────────────── The palette ─────────────────────────

const steps = (from: number, to: number, by: number) => Array.from({ length: Math.floor((to - from) / by) + 1 }, (_, i) => from + i * by);
const LOW = steps(26, 56, 5), MIDDLE = steps(38, 80, 6), HIGH = steps(50, 92, 6);
const held = (level: number, release: number, zones: number[], render: StudioSound["render"], extra: { layers?: number; mono?: boolean } = {}): StudioSound => ({ zones, layers: 1, takes: 1, release, level, render, ...extra });
const hit = (level: number, layers: number, takes: number, render: StudioSound["render"]): StudioSound => ({ layers, takes, level, render });

export const STUDIO_SOUNDS = {
  // Drums
  "studio-kick-punch": hit(-5, 2, 1, kick({ floor: 45, sweep: 175, sweepTime: 0.024, snap: 420, hold: 0.045, tail: 0.075, drive: 1.1, click: 0.32, seconds: 0.5 })),
  "studio-kick-deep": hit(-5.5, 2, 1, kick({ floor: 44, sweep: 95, sweepTime: 0.03, snap: 700, hold: 0.05, tail: 0.15, drive: 1.5, click: 0.6, seconds: 0.75 })),
  "studio-kick-hard": hit(-5, 2, 1, kick({ floor: 50, sweep: 260, sweepTime: 0.026, snap: 2600, hold: 0.09, tail: 0.1, drive: 5.5, click: 1.7, seconds: 0.6 })),
  "studio-kick-tight": hit(-5.5, 2, 1, kick({ floor: 56, sweep: 190, sweepTime: 0.014, snap: 2200, hold: 0.03, tail: 0.045, drive: 2.3, click: 1.7, seconds: 0.3 })),
  "studio-808": { zones: steps(24, 49, 5), layers: 2, takes: 1, mono: true, release: 0.3, level: -8, render: eight({ drive: 4.2, lean: 0.45, grit: 0.13, top: 3200, punch: 2.6, time: 0.95, seconds: 2.6 }) },
  "studio-808-hard": { zones: steps(24, 49, 5), layers: 2, takes: 1, mono: true, release: 0.16, level: -6.5, render: eight({ drive: 9, lean: 0.6, grit: 0.75, top: 4600, punch: 3.2, time: 0.8, seconds: 2.2 }) },
  "studio-kick-trap": hit(-5, 2, 1, kick({ floor: 54, sweep: 250, sweepTime: 0.017, snap: 2400, hold: 0.035, tail: 0.06, drive: 4, click: 1.3, seconds: 0.35 })),
  "studio-snare-crack": hit(-11, 3, 2, backbeat),
  "studio-snare-fat": hit(-11, 3, 2, snare({ tone: 158, body: 1.15, bodyTime: 0.095, noise: 1.15, noiseTime: 0.19, low: 850, crack: 1.4, room: 0.75, seconds: 0.75 })),
  "studio-snare-trap": hit(-10, 3, 2, trapSnare),
  "studio-clap-dry": hit(-12.5, 2, 2, dryClap),
  "studio-hat-trap": hit(-20, 3, 2, trapHat),
  "studio-clap": hit(-14, 2, 3, clap),
  "studio-snap": hit(-15, 1, 3, snap),
  "studio-hat": hit(-21, 3, 3, metal({ from: 7400, to: 16500, tones: 30, time: 0.012, hiss: 0.8, hissTime: 0.011, seconds: 0.09, cut: 7900 })),
  "studio-open-hat": hit(-18, 2, 2, metal({ from: 6800, to: 16500, tones: 44, time: 0.055, hiss: 0.7, hissTime: 0.05, seconds: 0.35, cut: 7700 })),
  "studio-ride": hit(-19, 2, 2, metal({ from: 2500, to: 14500, tones: 60, time: 0.42, hiss: 0.09, hissTime: 0.1, seconds: 1.6, cut: 2700, ping: 0.4 })),
  "studio-crash": hit(-17, 1, 2, metal({ from: 1900, to: 16500, tones: 110, time: 0.8, hiss: 0.42, hissTime: 0.7, seconds: 3.4, cut: 2300, attack: 0.004 })),
  "studio-shaker": hit(-22, 2, 4, shaker),
  "studio-hand-drum": { zones: steps(48, 72, 6), layers: 2, takes: 1, release: 0.4, level: -13, render: handDrum },
  "studio-impact": hit(-12, 1, 1, impact),

  // Bass
  "studio-bass-sub": held(-10, 0.05, LOW, additive({ lead: 0.4, loop: 0.6, attack: 0.006, width: 0, drive: 1.1, partials: [{ ratio: 1, gain: 1 }, { ratio: 2, gain: 0.13 }, { ratio: 3, gain: 0.06 }, { ratio: 2, gain: 0.3, time: 0.05 }] }), { mono: true }),
  "studio-bass-round": held(-10, 0.05, LOW, layered({ lead: 0.6, loop: 1, cut: 78, level: [[0, 0], [0.005, 1], [0.157, 0.57]], layers: [
    { wave: "sine", ratio: 1, cents: 0, pan: 0.5, gain: 0.413, clean: true },
    { wave: "triangle", ratio: 2, cents: 0, pan: 0.5, gain: 0.48, bend: { amount: 1.95, ratio: 2, time: 0.075, rest: 0.12 } },
  ], top: { cutoff: 480, open: 2.44, shape: [[0, 0], [0.003, 1], [0.122, 0.12]], q: 1.17, track: 0.3, from: 32 } }), { layers: 2, mono: true }),
  "studio-bass-pluck": held(-10, 0.05, LOW, analog({ lead: 0.9, loop: 1, voices: 2, detune: 7, width: 0.4, second: { ratio: 2, gain: 0.3, voices: 2, detune: 9 }, sub: 0.62, attack: 0.003, sustain: 0.42, decay: 0.17, cutoff: 620, open: 9, close: 0.085, track: 0.3, resonance: 0.9, cut: 95, tick: 0.25, drive: 1.5 }), { layers: 2, mono: true }),
  "studio-bass-reese": held(-10, 0.05, LOW, layered({ lead: 0.7, loop: 3.2, cut: 78, level: [[0, 0], [0.005, 1], [0.157, 0.57]], layers: [
    { wave: "sine", ratio: 1, cents: 0, pan: 0.5, gain: 0.413, clean: true },
    { wave: "saw", ratio: 2, cents: -16, pan: 0.24, gain: 0.225 }, { wave: "saw", ratio: 2, cents: 16, pan: 0.76, gain: 0.225 },
  ], top: { cutoff: 384, open: 2.44, shape: [[0, 0], [0.003, 1], [0.122, 0.08]], q: 1.17, track: 0.3, from: 32 } }), { layers: 2, mono: true }),
  "studio-bass-growl": held(-10, 0.05, LOW, growl, { layers: 2, mono: true }),

  // Keys
  "studio-keys-tines": held(-17, 0.5, MIDDLE, layered({ lead: 0.8, loop: 2.4, cut: 195, level: [[0, 0], [0.004, 1], [0.384, 0.13]], layers: [
    { wave: "sine", ratio: 1, cents: -8.5, pan: 0.2, gain: 0.7, bend: { amount: 2.5, ratio: 3, time: 0.055, rest: 0.07 } },
    { wave: "sine", ratio: 1, cents: 8.5, pan: 0.8, gain: 0.7, bend: { amount: 2.5, ratio: 3, time: 0.055, rest: 0.07 } },
  ], top: { cutoff: 1500, open: 0.7, shape: [[0, 0], [0.224, 1], [0.574, 0.2]], q: 0.9, track: 0.4, from: 60 } }), { layers: 2 }),
  "studio-keys-velvet": held(-17, 0.45, MIDDLE, layered({ lead: 0.9, loop: 2.4, cut: 195, level: [[0, 0], [0.03, 1], [0.41, 0.48]], layers: [
    { wave: "saw", ratio: 1, cents: -8.5, pan: 0.2, gain: 0.5 }, { wave: "saw", ratio: 1, cents: 8.5, pan: 0.8, gain: 0.5 },
  ], top: { cutoff: 1300, open: 1.4, shape: [[0, 0], [0.12, 1], [0.47, 0.25]], q: 0.9, track: 0.4, from: 60 } }), { layers: 2 }),
  "studio-keys-organ": held(-18, 0.06, MIDDLE, additive({ lead: 0.5, loop: 1.6, attack: 0.004, width: 0.7, click: 0.22, swirl: 0.2, turns: 10, drive: 0.7, partials: [
    { ratio: 0.5, gain: 0.42 }, { ratio: 1, gain: 0.8, detune: 2 }, { ratio: 1.5, gain: 0.36 }, { ratio: 2, gain: 0.42, detune: 3 }, { ratio: 3, gain: 0.2, detune: 3 }, { ratio: 4, gain: 0.17, detune: 3 }, { ratio: 6, gain: 0.08 }, { ratio: 8, gain: 0.09, detune: 3 }, { ratio: 3, gain: 0.5, time: 0.14 },
  ] })),
  "studio-chord-stab": held(-17, 0.14, MIDDLE, analog({ lead: 0.8, loop: 1.5, voices: 4, detune: 11, width: 0.9, second: { ratio: 0.5, gain: 0.35, voices: 2, detune: 5 }, attack: 0.003, sustain: 0.16, decay: 0.2, cutoff: 1500, open: 6, close: 0.12, track: 0.3, resonance: 0.5, tick: 0.12, cut: 150 }), { layers: 2 }),
  "studio-supersaw": held(-17, 0.24, MIDDLE, analog({ lead: 0.45, loop: 2.4, voices: 7, detune: 19, width: 1, second: { ratio: 2, gain: 0.4, voices: 3, detune: 13 }, attack: 0.007, sustain: 0.84, decay: 0.2, cutoff: 9000, open: 1.6, close: 0.12, track: 0.15, cut: 170, tick: 0.12 })),
  "studio-brass": held(-17, 0.16, MIDDLE, analog({ lead: 0.7, loop: 2, voices: 4, detune: 8, width: 0.75, second: { ratio: 0.5, gain: 0.3, voices: 1, detune: 0 }, attack: 0.035, sustain: 0.74, decay: 0.3, cutoff: 1900, open: 3.4, close: 0.24, track: 0.35, drift: 0.12, cut: 130, drive: 1.2 })),

  // Pads
  "studio-pad-warm": held(-19, 0.9, MIDDLE, analog({ lead: 1.3, loop: 4, voices: 5, detune: 10, width: 1, second: { ratio: 2, gain: 0.28, voices: 2, detune: 8 }, sub: 0.16, attack: 0.4, sustain: 1, decay: 1, cutoff: 1750, open: 1, close: 1, track: 0.4, drift: 0.5, turns: 1, air: 0.012, cut: 120 })),
  "studio-pad-choir": held(-19, 0.7, MIDDLE, choir),
  "studio-pad-dusk": held(-19, 0.6, MIDDLE, analog({ lead: 0.9, loop: 4, voices: 5, detune: 15, width: 1, second: { ratio: 0.5, gain: 0.5, voices: 2, detune: 7 }, attack: 0.14, sustain: 0.85, decay: 0.5, cutoff: 900, open: 1.7, close: 0.35, track: 0.35, resonance: 0.5, drift: 0.85, turns: 1, drive: 1.3, air: 0.02, cut: 110 })),
  "studio-pad-glass": held(-19, 1.1, HIGH, additive({ lead: 1.1, loop: 4, attack: 0.3, width: 0.7, swirl: 0.08, partials: [
    { ratio: 1, gain: 0.7, detune: 5 }, { ratio: 2, gain: 0.34, detune: 6, wobble: 0.5 }, { ratio: 3, gain: 0.17, detune: 5, wobble: 0.8 }, { ratio: 4, gain: 0.13, detune: 7, wobble: 0.9 }, { ratio: 6, gain: 0.13, detune: 6, wobble: 1 }, { ratio: 8, gain: 0.11, detune: 6, wobble: 1 }, { ratio: 12, gain: 0.09, detune: 5, wobble: 1 }, { ratio: 16, gain: 0.07, detune: 4, wobble: 1 }, { ratio: 24, gain: 0.05, detune: 3, wobble: 1 },
  ] })),

  // Leads, plucks and bells
  "studio-lead-ember": held(-17, 0.2, HIGH, layered({ lead: 0.6, loop: 1.6, cut: 175, level: [[0, 0], [0.019, 1], [0.279, 0.39]], layers: [
    { wave: "saw", ratio: 1, cents: -8, pan: 0.19, gain: 0.155 }, { wave: "saw", ratio: 1, cents: 8, pan: 0.81, gain: 0.155 },
    { wave: "sine", ratio: 1, cents: 0, pan: 0.5, gain: 0.134, level: [[0, 0], [0.002, 1], [0.087, 0]], bend: { amount: 2.2, ratio: 2, time: 0.042, rest: 0 } },
  ], top: { cutoff: 3778, open: 0, shape: [[0, 0], [1, 0]], q: 1.1, track: 0.3, from: 70 } }), { layers: 2 }),
  "studio-lead-reed": held(-17, 0.22, HIGH, layered({ lead: 0.7, loop: 2, cut: 175, sway: { speed: 4.5, cents: 9 }, level: [[0, 0], [0.019, 1], [0.279, 0.45]], layers: [
    { wave: "square", ratio: 1, cents: -3, pan: 0.32, gain: 0.105 }, { wave: "square", ratio: 1, cents: 3, pan: 0.68, gain: 0.105 },
    { wave: "triangle", ratio: 0.5, cents: 0, pan: 0.5, gain: 0.24 },
    { wave: "sine", ratio: 1, cents: 0, pan: 0.5, gain: 0.134, level: [[0, 0], [0.002, 1], [0.087, 0]], bend: { amount: 2.2, ratio: 2, time: 0.042, rest: 0 } },
  ], top: { cutoff: 3400, open: 0, shape: [[0, 0], [1, 0]], q: 0.9, track: 0.3, from: 70 } }), { layers: 2 }),
  "studio-pluck-prism": held(-18, 0.3, HIGH, layered({ lead: 0.9, loop: 0.9, cut: 175, level: [[0, 0], [0.004, 1], [0.264, 0.3], [0.8, 0.1]], layers: [
    { wave: "sine", ratio: 1, cents: -4, pan: 0.24, gain: 0.28, bend: { amount: 1.5, ratio: 2, time: 0.17, rest: 0.12 } },
    { wave: "sine", ratio: 1, cents: 4, pan: 0.76, gain: 0.28, bend: { amount: 1.5, ratio: 2, time: 0.17, rest: 0.12 } },
    { wave: "sine", ratio: 1, cents: 0, pan: 0.5, gain: 0.16, level: [[0, 0], [0.002, 1], [0.087, 0]], bend: { amount: 2.4, ratio: 3, time: 0.042, rest: 0 } },
  ], top: { cutoff: 4200, open: 0, shape: [[0, 0], [1, 0]], q: 0.8, track: 0.3, from: 70 } }), { layers: 2 }),
  "studio-pluck-saw": held(-17, 0.16, HIGH, analog({ lead: 0.9, loop: 1, voices: 5, detune: 13, width: 1, second: { ratio: 2, gain: 0.35, voices: 2, detune: 10 }, attack: 0.002, sustain: 0.05, decay: 0.15, cutoff: 1300, open: 9, close: 0.075, track: 0.45, resonance: 0.4, tick: 0.2, cut: 180 }), { layers: 2 }),
  "studio-lead-rage": held(-15, 0.09, MIDDLE.concat([86, 92]), analog({ lead: 0.4, loop: 1.6, voices: 6, detune: 24, width: 0.9, second: { ratio: 2, gain: 0.55, voices: 4, detune: 17 }, attack: 0.003, sustain: 0.9, decay: 0.15, cutoff: 5200, open: 1.5, close: 0.14, track: 0.2, resonance: 0.5, drive: 3.6, cut: 210 })),
  "studio-bell-dark": held(-18, 0.6, HIGH, struck({ seconds: 2.4, width: 0.6, click: 0.08, operators: [
    { ratio: 1, modulator: 2, index: 1.7, indexTime: 0.12, indexRest: 0.12, gain: 0.7, time: 0.75, detune: 9 },
    { ratio: 0.5, modulator: 1, index: 0.5, indexTime: 0.2, gain: 0.26, time: 0.9, detune: 6 },
    { ratio: 3.01, modulator: 1, index: 0.6, indexTime: 0.05, gain: 0.12, time: 0.2, detune: 8 },
  ] }), { layers: 2 }),
  "studio-bell-glass": held(-19, 0.9, HIGH, struck({ seconds: 3, width: 0.7, click: 0.05, operators: [
    { ratio: 1, modulator: 3.5, index: 1.25, indexTime: 0.4, indexRest: 0.05, gain: 0.62, time: 1.3, detune: 3 },
    { ratio: 2.76, modulator: 1, index: 0.4, indexTime: 0.2, gain: 0.2, time: 0.62, detune: 5 },
    { ratio: 5.4, modulator: 1, index: 0.3, indexTime: 0.1, gain: 0.11, time: 0.28, detune: 6 },
    { ratio: 2, modulator: 1, index: 0.1, indexTime: 0.3, gain: 0.16, time: 0.9 },
  ] }), { layers: 2 }),
} satisfies Record<string, StudioSound>;

export type StudioName = keyof typeof STUDIO_SOUNDS;
export const isStudioName = (value: unknown): value is StudioName => typeof value === "string" && Object.hasOwn(STUDIO_SOUNDS, value);

const PEAK = 0.95;

/** Every note arrives at the sound's own loudness, whatever its pitch, and never clips. */
function settle(sound: Rendered, rate: number, target: number, strength: number, pitched: boolean): Rendered {
  const window = Math.min(sound.left.length, Math.round(rate * (pitched ? 0.5 : 0.12)));
  let sum = 0, peak = 0;
  for (let i = 0; i < sound.left.length; i++) {
    const left = sound.left[i], right = sound.right[i];
    peak = Math.max(peak, Math.abs(left), Math.abs(right));
    if (i < window) sum += left * left + right * right;
  }
  const level = Math.sqrt(sum / (2 * window));
  if (!(level > 0) || !Number.isFinite(peak)) throw new Error("rendered silence");
  const wanted = 10 ** ((target + (strength < 1 ? -1.5 * (1 - strength) : 0)) / 20);
  // Sharp hits keep their snap: the very tip is rounded rather than the whole sound turned down.
  const gain = Math.min(wanted / level, (PEAK / peak) * 1.4);
  const knee = 0.72;
  const round = (value: number) => {
    const size = Math.abs(value);
    return size <= knee ? value : Math.sign(value) * (knee + (PEAK - knee) * Math.tanh((size - knee) / (PEAK - knee)));
  };
  for (let i = 0; i < sound.left.length; i++) {
    sound.left[i] = round(sound.left[i] * gain);
    sound.right[i] = round(sound.right[i] * gain);
  }
  return sound;
}

export interface StudioTake { note?: number; layer: number; take: number }
export function studioTakes(name: StudioName): StudioTake[] {
  const { zones, layers, takes } = STUDIO_SOUNDS[name] as StudioSound;
  return (zones ?? [undefined]).flatMap((note) => Array.from({ length: layers }, (_, layer) => Array.from({ length: takes }, (_, take) => ({ note, layer, take })))).flat();
}

const MIN_STUDIO_SAMPLE_RATE = 8_000;
const MAX_STUDIO_SAMPLE_RATE = 192_000;

export function renderStudio(name: StudioName, { note, layer, take }: StudioTake, rate: number): Rendered {
  const safeRate = Number.isFinite(rate)
    ? Math.max(MIN_STUDIO_SAMPLE_RATE, Math.min(MAX_STUDIO_SAMPLE_RATE, Math.round(rate)))
    : 48_000;
  const sound = STUDIO_SOUNDS[name] as StudioSound;
  const strength = (layer + 1) / sound.layers;
  let seed = 7 + layer * 101 + take * 977 + (note ?? 0) * 13;
  for (const letter of name) seed = (Math.imul(seed, 31) + letter.charCodeAt(0)) >>> 0;
  return settle(sound.render(safeRate, note ?? 60, strength, seeded(seed)), safeRate, sound.level, strength, note !== undefined);
}
