import assert from "node:assert/strict";
import { test } from "node:test";
import { pitch } from "../../shared/midi";
import type { Step } from "../engine/patterns";
import { DRUM_INSTRUMENTS } from "../engine/presets";
import { drumArrangement, isBeat, STARTERS, starterSteps } from "../library/starters";
import { beatCount, canChangeBeat, canChangeTune, changeBeat, changeTune, differs, until, type RemixSong } from "./remix";

const isDrum = (instrument: string) => DRUM_INSTRUMENTS.has(instrument) || /^(kick|snare|clap|hat|rim|tom|ride|texture)/.test(instrument);
const songOf = (id: string): RemixSong => {
  const starter = STARTERS.find((item) => item.id === id)!;
  const quiet = Object.fromEntries(starter.parts.filter(isBeat).map((part) => [part.id, drumArrangement(starter, part).quiet]));
  return {
    timeSignature: [4, 4], sections: [{ id: "break", trackPatterns: quiet }],
    tracks: starter.parts.map((part) => ({ id: part.id, name: part.name, instrument: part.instrument, isDrum: isDrum(part.instrument), subdivision: "16n", notes: starterSteps(starter, part) })),
  };
};
const tones = (steps: Step[]) => new Set(steps.flatMap((step) => step.note === undefined ? [] : [step.note].flat().map((note) => pitch(note)! % 12)));

test("every starter with drums can change its beat, and quiet bars stay quiet", () => {
  for (const { id } of STARTERS.filter((starter) => starter.parts.some((part) => /snare|clap/.test(part.id)))) {
    const song = songOf(id);
    assert.ok(canChangeBeat(song), id);
    for (let choice = -1; choice < beatCount; choice++) {
      const { base, sections } = changeBeat(song, choice);
      assert.ok(Object.values(base).every((steps) => steps.some((step) => step.hit)), id);
      for (const [part, steps] of Object.entries(sections.break)) {
        const before = song.sections[0].trackPatterns[part];
        assert.equal(steps.length, before.length);
        for (let bar = 0; bar < 4; bar++) assert.equal(steps.slice(bar * 16, bar * 16 + 16).some((step) => !step.rest), before.slice(bar * 16, bar * 16 + 16).some((step) => !step.rest), `${id}/${part} bar ${bar}`);
      }
    }
  }
});

test("a new tune only uses notes the song already plays in that bar", () => {
  let tried = 0;
  for (const { id } of STARTERS) {
    const song = songOf(id);
    assert.ok(canChangeTune(song), id);
    for (let seed = 0; seed < 40; seed++) {
      let state = seed + 1;
      const { base } = changeTune(song, () => (state = (state * 16807) % 2147483647) / 2147483647);
      for (const [part, steps] of Object.entries(base)) for (let bar = 0; bar < steps.length / 16; bar++) {
        const allowed = new Set(song.tracks.flatMap((track) => [...tones(Array.from({ length: 16 }, (_, i) => track.notes[(bar * 16 + i) % track.notes.length]))]));
        for (const tone of tones(steps.slice(bar * 16, bar * 16 + 16))) assert.ok(allowed.has(tone), `${id}/${part} bar ${bar}`);
        tried++;
      }
    }
  }
  assert.ok(tried > 500);
});

test("pressing a button always changes what is heard", () => {
  for (const { id } of STARTERS.filter((starter) => starter.id !== "sleep" && starter.id !== "movie")) for (let start = 0; start < beatCount; start++) {
    const song = songOf(id);
    const playing = changeBeat(song, start);
    const now = { ...song, tracks: song.tracks.map((track) => ({ ...track, notes: playing.base[track.id] ?? track.notes })) };
    let choice = start - 1;
    assert.equal(differs(now, changeBeat(now, start)), false, "the same beat counts as no change");
    assert.ok(differs(now, until(now, () => changeBeat(now, ++choice))), `${id} from beat ${start}`);
    assert.ok(differs(now, until(now, () => changeTune(now, Math.random))), `${id} tune`);
  }
});

test("songs these changes do not fit are left alone", () => {
  const song = songOf("rainy");
  assert.equal(canChangeBeat({ ...song, timeSignature: [7, 8] }), false);
  assert.equal(canChangeTune({ ...song, tracks: song.tracks.filter((track) => track.isDrum) }), false);
  assert.deepEqual(changeBeat({ ...song, tracks: [], sections: [] }, 0), { base: {}, sections: {} });
});
