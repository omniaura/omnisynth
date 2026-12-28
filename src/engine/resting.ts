import * as Tone from "tone";

/**
 * Tone drives every knob of an effect with its own always-running signal, and
 * wet/dry with five more nodes. The audio thread pays for them all the time, and
 * a filter whose cutoff has a signal attached recomputes itself for every single
 * sample, even when nobody is turning anything.
 *
 * A resting knob has its value written straight into the audio parameter and the
 * signal unplugged, which sounds the same and costs nothing. Anything that needs
 * the signal (an LFO, a long ramp) wakes the knob, which plugs Tone's own wiring
 * back in exactly as it was.
 */

type NumberSignal = Tone.Signal<"number">;
type AnySignal = Tone.Signal<any>;

interface Edge {
  source: Tone.OutputNode;
  output: number;
  param: Tone.Param<any>;
  /** What the parameter reads when the knob is at `value`. */
  at: (value: number) => number;
}

/** Long ramps follow Tone's exact curve, so only short smoothing is done at rest. */
const MAX_RESTING_RAMP = 0.1;
const resting = new WeakMap<object, Edge[]>();
const same = (value: number) => value;

const edge = (source: Tone.OutputNode, param: Tone.Param<any>, at: Edge["at"] = same, output = 0): Edge => ({ source, output, param, at });

function rest(signal: AnySignal, edges: Edge[]): void {
  const value = signal.value as number;
  if (typeof value !== "number" || !Number.isFinite(value)) return;
  for (const { source, output, param, at } of edges) {
    Tone.disconnect(source, param.input, output);
    param.cancelScheduledValues(0);
    param.setValueAtTime(at(value), 0);
  }
  resting.set(signal, edges);
}

/** Plug a resting knob's signal back in. Safe to call on any signal. */
export function wakeSignal(signal: unknown): void {
  const edges = signal && typeof signal === "object" ? resting.get(signal) : undefined;
  if (!edges) return;
  resting.delete(signal as object);
  for (const { source, output, param } of edges) {
    // The signal adds to the parameter, so the parameter itself goes back to zero.
    param.cancelScheduledValues(0);
    param.setValueAtTime(0, 0);
    Tone.connect(source, param.input as unknown as Tone.InputNode, output);
  }
}

/** Turn a resting knob. Returns false when the signal is awake (or the ramp needs it) and should be driven as usual. */
export function setResting(signal: NumberSignal, value: number, ramp = 0): boolean {
  const edges = resting.get(signal);
  if (!edges) return false;
  if (ramp > MAX_RESTING_RAMP) {
    wakeSignal(signal);
    return false;
  }
  signal.value = value;
  for (const { param, at } of edges) {
    if (ramp > 0) param.rampTo(at(value), ramp);
    else param.value = at(value);
  }
  return true;
}

export const isResting = (signal: object): boolean => resting.has(signal);

// The parts of Tone's effects this reaches into. `restEffect` leaves an effect alone if they ever move.
type Knobs = Record<"frequency" | "detune" | "Q" | "gain", AnySignal>;
type BiquadInside = Record<keyof Knobs, Tone.Param<any>>;
type FilterInside = Knobs & { _filters: BiquadInside[] };
type FadeInside = { fade: AnySignal; a: Tone.Gain; b: Tone.Gain; _split: ChannelSplitterNode };
type OscillatorInside = { frequency: AnySignal; detune: AnySignal; _oscillator: { frequency: Tone.Param<any>; detune: Tone.Param<any> } | null };
type LfoInside = { frequency: AnySignal; _oscillator: OscillatorInside; _zeros: Tone.ToneAudioNode; _stoppedSignal: AnySignal; _a2g: Tone.ToneAudioNode };
type Inside = {
  _dryWet?: FadeInside;
  filter?: FilterInside;
  _multibandSplit?: Knobs & { lowFrequency: AnySignal; highFrequency: AnySignal; low: FilterInside; _lowMidFilter: FilterInside; mid: FilterInside; high: FilterInside };
  _bandpass?: FilterInside;
  _peaking?: FilterInside;
  _lfo?: LfoInside;
  _lfoL?: LfoInside;
  _lfoR?: LfoInside;
  _filtersL?: BiquadFilterNode[];
  _filtersR?: BiquadFilterNode[];
  Q?: AnySignal;
  delayTime?: AnySignal;
  feedback?: AnySignal;
  width?: AnySignal;
  frequency?: AnySignal;
  _leftDelay?: Tone.Delay;
  _rightDelay?: Tone.Delay;
  _rightPreDelay?: Tone.Delay;
  _feedbackL?: Tone.Gain;
  _feedbackR?: Tone.Gain;
  _midMult?: { factor: Tone.Param<any> };
  _sideMult?: { factor: Tone.Param<any> };
  _twoTimesWidthMid?: Tone.ToneAudioNode;
  _twoTimesWidthSide?: Tone.ToneAudioNode;
};

/** Every stage of a filter that `knob` of these filters reaches, controlled from `signal`. */
const stages = (filters: FilterInside[], knob: keyof Knobs) =>
  filters.flatMap((filter) => filter._filters.map((stage) => edge(filter[knob], stage[knob])));

function restFilter(filter: FilterInside, knobs: (keyof Knobs)[] = ["frequency", "detune", "Q", "gain"]): void {
  for (const knob of knobs) rest(filter[knob], stages([filter], knob));
}

/** A pan knob: its signal bends through a curve into the level of each side. */
export function restPan(pan: AnySignal, ...sides: [curve: Tone.ToneAudioNode, side: Tone.Gain, at: Edge["at"]][]): void {
  rest(pan, sides.map(([curve, side, at]) => edge(curve.output as Tone.OutputNode, side.gain, at)));
}

/** Equal-power wet/dry: the same curve Tone reads off a stereo panner. */
function restFade(fade: FadeInside): void {
  rest(fade.fade, [
    edge(fade._split, fade.a.gain, (wet) => Math.cos((wet * Math.PI) / 2), 0),
    edge(fade._split, fade.b.gain, (wet) => Math.sin((wet * Math.PI) / 2), 1),
  ]);
}

/** The LFO keeps running; only the constants around it stop. Both only matter to an LFO that is not started. */
function trimLfo(lfo: LfoInside): void {
  Tone.disconnect(lfo._zeros, lfo._a2g);
  Tone.disconnect(lfo._stoppedSignal, lfo._a2g);
}

/** Rest one speed knob shared by these LFOs. */
function restRate(signal: AnySignal, lfos: LfoInside[]): void {
  const running = lfos.map((lfo) => lfo._oscillator).filter((oscillator) => oscillator._oscillator);
  if (running.length !== lfos.length) return;
  rest(signal, running.map((oscillator) => edge(oscillator.frequency, oscillator._oscillator!.frequency)));
  for (const oscillator of running) rest(oscillator.detune, [edge(oscillator.detune, oscillator._oscillator!.detune)]);
}

/** Unplug every signal in a newly built effect that is only holding a knob still. */
export function restEffect<T extends Tone.ToneAudioNode>(node: T): T {
  const inside = node as unknown as Inside;
  if (inside._dryWet) restFade(inside._dryWet);
  if (node instanceof Tone.Filter) restFilter(node as unknown as FilterInside);
  else if (node instanceof Tone.EQ3 && inside._multibandSplit) {
    const bands = inside._multibandSplit;
    const all = [bands.low, bands._lowMidFilter, bands.mid, bands.high];
    rest(bands.lowFrequency, stages([bands.low, bands._lowMidFilter], "frequency"));
    rest(bands.highFrequency, stages([bands.mid, bands.high], "frequency"));
    rest(bands.Q, stages(all, "Q"));
    for (const filter of all) restFilter(filter, ["detune", "gain"]);
  } else if (node instanceof Tone.AutoFilter) restFilter(inside.filter!, ["detune", "Q", "gain"]);
  else if (node instanceof Tone.AutoWah) {
    for (const filter of [inside._bandpass!, inside._peaking!]) restFilter(filter, ["detune", "Q", "gain"]);
  } else if (node instanceof Tone.PingPongDelay) {
    rest(inside.delayTime!, [inside._leftDelay!, inside._rightDelay!, inside._rightPreDelay!].map((delay) => edge(inside.delayTime!, delay.delayTime)));
    rest(inside.feedback!, [inside._feedbackL!, inside._feedbackR!].map((gain) => edge(inside.feedback!, gain.gain)));
  } else if (node instanceof Tone.Phaser) {
    const wrap = (param: AudioParam) => new Tone.Param({ context: node.context, param, units: "positive" });
    rest(inside.Q!, [...inside._filtersL!, ...inside._filtersR!].map((filter) => edge(inside.Q!, wrap(filter.Q))));
  } else if (node instanceof Tone.StereoWidener) {
    rest(inside.width!, [
      edge(inside._twoTimesWidthMid!, inside._midMult!.factor, (width) => 2 * (1 - width)),
      edge(inside._twoTimesWidthSide!, inside._sideMult!.factor, (width) => 2 * width),
    ]);
  }
  const lfos = [inside._lfo, inside._lfoL, inside._lfoR].filter((lfo): lfo is LfoInside => Boolean(lfo));
  if (lfos.length && inside.frequency) {
    lfos.forEach(trimLfo);
    restRate(inside.frequency, lfos);
  }
  return node;
}
