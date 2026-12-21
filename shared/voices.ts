// Voice changes keep the underlying notes, clip gates and orbit routing intact.
export const instruments = ["bass", "keys", "hook"] as const;
export type Instrument = typeof instruments[number];
export const controls = {
  bass: ["weight", "bite", "pulse"], keys: ["width", "bloom", "drift"], hook: ["strike", "echo", "reply", "sweep"],
} as const;
export const patches = {
  bass: ["rubber", "reese", "hollow", "coil"],
  keys: ["velvet", "tines", "choir", "halo"],
  hook: ["prism", "reed", "ember", "alloy"],
};
export const defaults = { weight: 55, bite: 48, width: 65, bloom: 45, strike: 50, echo: 35, reply: 0, pulse: 0, drift: 0, sweep: 0 };
export type Knob = keyof typeof defaults;
export type Sounds = Partial<Record<Instrument, string> & Record<Knob, number>>;

export function readSounds(input: Sounds): Sounds {
  const result: Sounds = {};
  for (const part of instruments) {
    const knobs = controls[part];
    const name = input[part] === undefined && knobs.some(k => input[k] !== undefined) ? patches[part][0] : input[part];
    if (name === undefined) continue;
    if (!patches[part].includes(name)) throw Error("Choose " + part + " from " + patches[part].join(", "));
    result[part] = name;
    for (const k of knobs) {
      const v = input[k] === undefined ? defaults[k] : input[k];
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100) throw Error(k + " must be 0–100.");
      // Existing scores are verified byte-for-byte when reopened.
      if (v === 0 && (k === "pulse" || k === "drift" || k === "sweep")) continue;
      result[k] = v;
    }
  }
  return result;
}

const round = (v: number) => Math.round(v * 1000) / 1000;
export function design(voices: string[], s: Sounds, chords: string, melody: string, bpm: number, cutoff: number) {
  const knob = (key: Knob) => (s[key] ?? defaults[key]) / 100;
  // SuperDough runs this LFO on the filter AudioParam between note attacks.
  // Sync follows the scheduler, including tempo changes. Leave the sub dry.
  const motion = (key: Knob, cycles: number) => knob(key)
    ? `.lpsync(${cycles}).lpdepth(${round(1.86 * knob(key))})` : "";
  const beat = 60 / bpm;
  if (s.bass) {
    const bite = knob("bite"), weight = knob("weight");
    // Plain oscillators need fractional MIDI intervals for detuning.
    // Keep the fundamental centered. Only the higher partials spread.
    const sub = `root.s("sine").gain(${round(.27 + .26 * weight)})`;
    const body = 'root.add(note(12))';
    const filter = `.hpf(78).lpf(${Math.round(135 + cutoff * .066 + 180 * knob("pulse"))}).lpenv(${round((1 + 3 * bite) * (1 - .84 * knob("pulse")))}).lpa(.003).lpd(${round(beat * .25)}).lps(.08).lpq(1.4)${motion("pulse", 8)}`;
    const color = s.bass === "reese"
      ? `stack(root.add(note(11.84)).s("sawtooth").pan(.24),root.add(note(12.16)).s("sawtooth").pan(.76))${filter}.gain(.225)`
      : s.bass === "coil"
      ? `stack(${body}.s("sawtooth").gain(.205),${body}.s("sine").fm(${round(1 + 4 * bite)}).fmh(.5).fmdecay(.13).fmsustain(.18).gain(.23))${filter}`
      : s.bass === "hollow"
      ? `${body}.s("square")${filter}.gain(.22)`
      : `${body}.s("triangle").fm(${round(.35 + 3.3 * bite)}).fmh(2).fmdecay(.075).fmsustain(.07)${filter}.gain(.34)`;
    voices[3] = `stack(${sub},${color}).attack(.005).decay(${round(beat * .32)}).sustain(.57).release(.046)`;
  }
  if (s.keys) {
    const spread = knob("width"), swell = knob("bloom");
    const tine = s.keys === "tines";
    const layer = (sign: number) => {
      const voice = tine ? '.s("sine").fm(2.6).fmh(3).fmdecay(.085).fmsustain(.085)'
        : s.keys === "halo" ? (sign < 0 ? '.s("triangle").fm(.74).fmh(2).fmsustain(.3)' : '.s("sine").fm(1.1).fmh(2.01).fmdecay(.4).fmsustain(.23)')
        : s.keys === "choir" ? '.s("triangle").fm(.85).fmh(1).vib(4.3).vibmod(.09)' : '.s("sawtooth")';
      return `${chords}.add(note(${sign * round(spread * .13)}))${voice}.pan(${round(.5 + sign * spread * .45)})`;
    };
    voices[4] = `stack(${layer(-1)},${layer(1)}).hpf(195).lpf(${Math.round(cutoff * (.58 - .32 * knob("drift")))}).lpenv(1.5).lpa(${round(.01 + swell * beat)}).lpd(.35).lps(.2)${motion("drift", .5)}.attack(${tine ? .004 : round(.008 + swell * beat * .24)}).decay(.38).sustain(${tine ? .13 : .48}).release(${round(.16 + swell * beat * 2.5)}).room(${round(.08 + .46 * swell)}).gain(${tine ? .12 : .106})`;
  }
  if (s.hook) {
    const strike = knob("strike"), echo = knob("echo");
    const body = s.hook === "reed"
      ? `stack(${melody}.s("square").gain(.14),${melody}.add(note(-12)).s("triangle").gain(.17)).vib(4.5).vibmod(.11)`
      : s.hook === "alloy"
      ? `stack(${melody}.s("triangle").gain(.19),${melody}.add(note(12)).s("sine").fm(1.8).fmh(1.41).fmdecay(.09).fmsustain(.025).gain(.092))`
      : s.hook === "ember"
      ? `stack(${melody}.add(note(-.08)).s("sawtooth").pan(.19),${melody}.add(note(.08)).s("sawtooth").pan(.81)).gain(.155)`
      : `${melody}.s("sine").fm(1.3).fmh(2).fmdecay(.17).fmsustain(.12).gain(.28)`;
    const attack = `${melody}.s("sine").fm(${round(.8 + 2.8 * strike)}).fmh(${s.hook === "prism" ? 3.01 : 2}).fmdecay(.042).fmsustain(0).attack(.002).decay(.085).sustain(0).release(.04).gain(${round(.19 * strike)})`;
    voices[5] = `stack(${body}.attack(${round(.003 + .032 * (1 - strike))}).decay(.26).sustain(.39).release(.24),${attack}).hpf(175).lpf(${Math.round(cutoff * (1 - .58 * knob("sweep")))})${motion("sweep", 3)}.delay(${round(.52 * echo)}).delaytime(${round(.75 * beat)}).delayfeedback(${round(.18 + .42 * echo)}).room(.22)`;
  }
}

export function reshape<T extends Sounds>(current: T, change: Record<string, unknown>): T {
  const part = change.part as Instrument;
  if (!instruments.includes(part)) throw Error("Choose bass, keys or hook.");
  const knobs: readonly string[] = controls[part];
  const next = { ...current };
  for (const key of Object.keys(change)) {
    if (key === "part" || key === "patch") continue;
    if (!knobs.includes(key) || change.patch === "original") throw Error("Unexpected control: " + key);
    const value = change[key];
    if (typeof value !== "number") throw Error("Expected a number for " + key);
    next[key as Knob] = value;
  }
  if (change.patch === "original") {
    delete next[part];
    for (const k of controls[part]) delete next[k];
  } else if (change.patch !== undefined) {
    if (typeof change.patch !== "string") throw Error("Expected a patch name.");
    next[part] = change.patch;
  }
  return next;
}
