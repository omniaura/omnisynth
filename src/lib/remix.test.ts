import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pitch } from "../../shared/midi";
import type { Step } from "../engine/patterns";
import { DRUM_INSTRUMENTS } from "../engine/presets";
import { drumArrangement, isBeat, STARTERS, starterSteps } from "../library/starters";
import { beatCount, canChangeBeat, canChangeTune, changeBeat, changeTune, differs, until, type RemixSong } from "./remix";

const isDrum = (instrument: string) => DRUM_INSTRUMENTS.has(instrument) || /^(kick|snare|clap|hat|rim|tom|ride|texture)/.test(instrument);
const songOf = (id: string): RemixSong => {
  const starter = STARTERS.find((item) => item.id === id)!;
  const drums = starter.parts.filter(isBeat).map((part) => [part.id, drumArrangement(starter, part)] as const);
  const later = starter.parts.filter((part) => "later" in part && part.later).map((part) => [part.id, Array.from({ length: 16 }, () => ({ rest: true }))]);
  return {
    bpm: starter.bpm, timeSignature: [4, 4], sections: [
      { id: "groove", trackPatterns: Object.fromEntries([...drums.map(([id, { groove }]) => [id, groove]), ...later]) },
      { id: "break", trackPatterns: Object.fromEntries(drums.map(([id, { quiet }]) => [id, quiet])) },
    ],
    tracks: starter.parts.map((part) => ({ id: part.id, name: part.name, instrument: part.instrument, isDrum: isDrum(part.instrument), volume: part.volume, subdivision: "16n", notes: starterSteps(starter, part) })),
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
        const before = song.sections[1].trackPatterns[part];
        assert.equal(steps.length, before.length);
        for (let bar = 0; bar < 4; bar++) assert.equal(steps.slice(bar * 16, bar * 16 + 16).some((step) => !step.rest), before.slice(bar * 16, bar * 16 + 16).some((step) => !step.rest), `${id}/${part} bar ${bar}`);
      }
    }
  }
});

test("a new beat keeps the fill and the build-up", () => {
  for (const id of ["dance", "rainy", "sunny", "dark"]) {
    const song = songOf(id);
    const back = song.tracks.find((track) => /snare|clap/.test(track.id))!.id;
    const { sections } = changeBeat(song, 3);
    assert.deepEqual(sections.break[back], song.sections[1].trackPatterns[back], `${id} build-up`);
    assert.deepEqual(sections.groove[back].slice(112), song.sections[0].trackPatterns[back].slice(112), `${id} fill`);
    assert.notDeepEqual(sections.groove[back].slice(0, 16), song.sections[0].trackPatterns[back].slice(0, 16), `${id} beat`);
  }
});

test("a new beat touches drums only, and fast songs keep a steady pulse", () => {
  for (const starter of STARTERS) {
    const song = songOf(starter.id);
    for (let choice = 0; choice < beatCount; choice++) {
      const { base } = changeBeat(song, choice);
      for (const left of ["rain", "crash", "openhat", "ride", "perc", "bass", "keys", "chords"]) assert.ok(!(left in base), `${starter.id} leaves ${left} alone`);
      if (starter.bpm >= 110 && base.kick) assert.ok(base.kick.slice(0, 16).filter((step) => step.hit).length >= 4, `${starter.id} beat ${choice} keeps moving`);
    }
  }
});

test("a slow beat is played, not typed", () => {
  const { sections } = changeBeat(songOf("rainy"), 0);
  const [first, second] = [0, 16].map((from) => sections.groove.snare.slice(from, from + 16));
  assert.deepEqual(first.map((step) => Boolean(step.hit)), second.map((step) => Boolean(step.hit)), "the same beat");
  assert.notDeepEqual(first, second, "never quite the same twice");
  for (const step of [...first, ...second]) assert.ok(Math.abs(step.nudge ?? 0) <= 40);
  const kick = changeBeat(songOf("dance"), 0).base.kick.filter((step) => step.hit);
  assert.ok(kick.every((step) => !step.nudge), "a dance kick stays exactly on the beat");
});

test("a new tune is one part, heard from the first section", () => {
  for (const { id } of STARTERS) {
    const song = songOf(id);
    const { base, sections } = changeTune(song, () => 0.5);
    assert.equal(Object.keys(base).length, 1, id);
    const [part] = Object.keys(base);
    if (sections.groove?.[part]) assert.ok(sections.groove[part].some((step) => step.note), `${id} starts with it`);
  }
  assert.deepEqual(Object.keys(changeTune(songOf("rainy"), () => 0.5).base), ["tune"]);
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

test("remix resists prototype-key track IDs, pitchless section bars, and large multi-track songs", () => {
  // 1. Prototype-key track ID ("constructor") must not crash section trackPatterns lookup.
  const protoSong: RemixSong = {
    bpm: 120,
    timeSignature: [4, 4],
    sections: [{ id: "s1", trackPatterns: {} }],
    tracks: [
      { id: "constructor", name: "Kick", instrument: "kick", isDrum: true, volume: -3, subdivision: "16n", notes: Array.from({ length: 16 }, (_, i) => (i % 4 === 0 ? { hit: true } : { rest: true })) },
      { id: "snare", name: "Snare", instrument: "snare", isDrum: true, volume: -3, subdivision: "16n", notes: Array.from({ length: 16 }, (_, i) => (i % 8 === 4 ? { hit: true } : { rest: true })) },
    ],
  };
  const beat = changeBeat(protoSong, 0);
  const protoKick = Object.getOwnPropertyDescriptor(beat.base, "constructor")?.value as Step[] | undefined;
  assert.ok(Array.isArray(protoKick) && protoKick.some((s) => s.hit));

  // 2. Pitchless section bar ({ hit: true } with no note) must never emit corrupt "undefinedNaN" notes.
  const pitchlessSectionSong: RemixSong = {
    bpm: 120,
    timeSignature: [4, 4],
    sections: [{ id: "s1", trackPatterns: { lead: Array.from({ length: 16 }, () => ({ hit: true })) } }],
    tracks: [
      { id: "lead", name: "Lead", instrument: "synth", isDrum: false, volume: -3, subdivision: "16n", notes: Array.from({ length: 16 }, (_, i) => (i % 4 === 0 ? { note: "C4" } : { rest: true })) },
    ],
  };
  const tuned = changeTune(pitchlessSectionSong, () => 0.5);
  for (const step of [...(tuned.base.lead ?? []), ...(tuned.sections.s1?.lead ?? [])]) {
    if (typeof step.note === "string") assert.equal(step.note.includes("undefined") || step.note.includes("NaN"), false, `corrupt note ${step.note}`);
  }

  // 3. Large 64-track / 64-section song completes quickly without cubic blowup.
  const hugeNotes = Array.from({ length: 128 }, (_, i) => (i % 4 === 0 ? { note: "C4" } : { rest: true }));
  const largeSong: RemixSong = {
    bpm: 120,
    timeSignature: [4, 4],
    sections: Array.from({ length: 64 }, (_, s) => ({ id: `sec-${s}`, trackPatterns: { t0: hugeNotes } })),
    tracks: Array.from({ length: 64 }, (_, i) => ({
      id: `t${i}`,
      name: `Track ${i}`,
      instrument: "synth",
      isDrum: false,
      volume: -6,
      subdivision: "16n",
      notes: hugeNotes,
    })),
  };
  const started = Date.now();
  const largeRes = changeTune(largeSong, () => 0.25);
  assert.ok(Object.keys(largeRes.base).length === 1);
  assert.ok(Date.now() - started < 1500, "changeTune must finish quickly on 64-track / 64-section songs");
  // Base budget must not starve later sections: the final section (sec-63) must still be remixed.
  assert.notDeepEqual(largeRes.sections["sec-63"]?.t0, hugeNotes, "final section must be remixed without budget starvation");

  // 4. Worst-case 128-section × 4096-step × 16-note-chord × 64-track song completes fast via cached pitch-class masks + total-bar cap.
  const denseChordNotes: Step[] = Array.from({ length: 4096 }, () => ({
    note: ["C4", "D4", "E4", "F4", "G4", "A4", "B4", "C5", "D5", "E5", "F5", "G5", "A5", "B5", "C6", "D6"],
  }));
  const leadNotes: Step[] = Array.from({ length: 4096 }, () => ({ note: "C5" }));
  const extremeSong: RemixSong = {
    bpm: 120,
    timeSignature: [4, 4],
    sections: Array.from({ length: 128 }, (_, s) => ({
      id: `ext-${s}`,
      trackPatterns: { lead: leadNotes },
    })),
    tracks: [
      { id: "lead", name: "Lead", instrument: "synth", isDrum: false, volume: 0, subdivision: "16n", notes: leadNotes },
      ...Array.from({ length: 63 }, (_, i) => ({
        id: `pad-${i}`,
        name: `Pad ${i}`,
        instrument: "synth",
        isDrum: false,
        volume: -12,
        subdivision: "16n",
        notes: denseChordNotes,
      })),
    ],
  };
  const extStart = Date.now();
  const extRes = changeTune(extremeSong, () => 0.5);
  const extMs = Date.now() - extStart;
  assert.ok(Object.keys(extRes.base).length === 1);
  assert.ok(extMs < 1500, `changeTune took ${extMs}ms on worst-case 128-section/64-track/16-chord song`);

  // 5. Late chords occurring after step 512 are still classified accurately (not missed or misclassified as a singing lead).
  const lateChordOnly: Step[] = [
    ...Array.from({ length: 528 }, (): Step => ({ rest: true })),
    { note: ["C4", "E4", "G4"] },
    ...Array.from({ length: 15 }, (): Step => ({ rest: true })),
  ];
  const lateChordSong: RemixSong = {
    bpm: 120,
    timeSignature: [4, 4],
    sections: [],
    tracks: [{ id: "chords", name: "Chords", instrument: "synth", isDrum: false, volume: -3, subdivision: "16n", notes: lateChordOnly }],
  };
  assert.equal(canChangeTune(lateChordSong), true, "track whose first chord arrives after step 512 must remain remixable");
  assert.ok(changeTune(lateChordSong, () => 0.5).base.chords?.length === lateChordOnly.length);

  const mixedLateChord: Step[] = [
    { note: "C5" },
    { note: "E5" },
    ...Array.from({ length: 526 }, (): Step => ({ rest: true })),
    { note: ["C4", "E4", "G4"] },
    ...Array.from({ length: 15 }, (): Step => ({ rest: true })),
  ];
  const quietLead: Step[] = [{ note: "G5" }, { note: "A5" }, ...Array.from({ length: 14 }, (): Step => ({ rest: true }))];
  const mixedSong: RemixSong = {
    bpm: 120,
    timeSignature: [4, 4],
    sections: [],
    tracks: [
      { id: "hybrid", name: "Hybrid", instrument: "synth", isDrum: false, volume: 0, subdivision: "16n", notes: mixedLateChord },
      { id: "melody", name: "Melody", instrument: "synth", isDrum: false, volume: -6, subdivision: "16n", notes: quietLead },
    ],
  };
  assert.deepEqual(Object.keys(changeTune(mixedSong, () => 0.5).base), ["melody"], "track with a late chord after step 512 must not steal lead classification from a true single-note lead");

  // 6. Listen.tsx memoizes remixable/allowBeat/allowTune instead of recomputing on every reactive pass.
  const listenSrc = readFileSync(join(process.cwd(), "src", "components", "Listen.tsx"), "utf8");
  assert.ok(listenSrc.includes("const remixable = createMemo("), "Listen.tsx must memoize remixable");
  assert.ok(listenSrc.includes("const allowBeat = createMemo("), "Listen.tsx must memoize canChangeBeat");
  assert.ok(listenSrc.includes("const allowTune = createMemo("), "Listen.tsx must memoize canChangeTune");
});
