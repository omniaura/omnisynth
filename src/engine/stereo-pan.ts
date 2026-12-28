import * as Tone from "tone";
import { restPan } from "./resting";

/** How loud each side is at a pan position. Straight ahead both sides are 3 dB down, as on any mixer. */
export const leftOf = (pan: number): number => Math.cos(((Math.max(-1, Math.min(1, pan)) + 1) * Math.PI) / 4);
export const rightOf = (pan: number): number => Math.sin(((Math.max(-1, Math.min(1, pan)) + 1) * Math.PI) / 4);

/**
 * A track's pan knob. Tone's own panner adds the two sides together first, which
 * made every wide sound, chorus and reverb mono. This one turns the sides up and
 * down on their own, by the amounts Tone's panner used, so a mono sound comes out
 * exactly as it did and a stereo one stays wide.
 */
export class StereoPan extends Tone.ToneAudioNode {
  readonly name = "StereoPan";
  /** -1 (left) to 1 (right). */
  readonly pan: Tone.Signal<"number">;
  readonly input: Tone.Gain;
  readonly output: Tone.Merge;
  private readonly split = new Tone.Split(2);
  private readonly left = new Tone.Gain(0);
  private readonly right = new Tone.Gain(0);
  private readonly leftCurve = new Tone.WaveShaper(leftOf, 4097);
  private readonly rightCurve = new Tone.WaveShaper(rightOf, 4097);

  constructor(pan = 0) {
    super();
    this.input = new Tone.Gain({ gain: 1 });
    // A mono sound fills both sides before they are split.
    this.input.channelCount = 2;
    this.input.channelCountMode = "explicit";
    this.output = new Tone.Merge(2);
    this.pan = new Tone.Signal<"number">(pan);
    this.input.connect(this.split);
    this.split.connect(this.left, 0);
    this.split.connect(this.right, 1);
    this.left.connect(this.output, 0, 0);
    this.right.connect(this.output, 0, 1);
    this.pan.fan(this.leftCurve, this.rightCurve);
    this.leftCurve.connect(this.left.gain);
    this.rightCurve.connect(this.right.gain);
    restPan(this.pan, [this.leftCurve, this.left, leftOf], [this.rightCurve, this.right, rightOf]);
  }

  dispose(): this {
    super.dispose();
    for (const node of [this.pan, this.split, this.left, this.right, this.leftCurve, this.rightCurve]) node.dispose();
    return this;
  }
}
