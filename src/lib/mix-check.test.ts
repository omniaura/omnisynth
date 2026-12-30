import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatRequest, MixCheckRequest, MixCheckResult } from "../../shared/ipc";
import type { SongFile } from "../engine/engine";
import { fullestSection, MixCheck, mixCheckRequest, raiseMaster } from "../agent/mix-check";
import { writingIssues } from "../agent/writing-check";
import { isPassingFault } from "../agent/orchestrate";
import { executeTool } from "../agent/tools";
import { engine, MAX_TOTAL_SECTION_STEPS } from "../engine/engine";
import { strudel } from "../engine/strudel";

const hit = [{ hit: true }], rest = [{ rest: true }];
const song = (over: object = {}) => ({
  version: 3, timestamp: 0, bpm: 120, timeSignature: [4, 4], key: "C", scale: "major", customPatches: [], masterFx: [], modulations: [],
  arrangement: ["intro", "drop", "outro"],
  sections: [
    { id: "intro", name: "Intro", bars: 4, trackPatterns: { kick: rest } },
    { id: "drop", name: "Drop", bars: 8, trackPatterns: {} },
    { id: "outro", name: "Outro", bars: 4, trackPatterns: { hats: rest } },
  ],
  tracks: ["kick", "hats"].map((id) => ({ id, name: id, instrument: "synth", pattern: { subdivision: "16n", notes: hit } })), ...over,
}) as unknown as SongFile;

async function withDesktop(answers: Array<Partial<MixCheckResult> | Error>, heard: string, run: (seen: { checks: MixCheckRequest[]; chats: ChatRequest[] }) => Promise<void>) {
  const globals = globalThis as { window?: unknown };
  const before = globals.window;
  const seen = { checks: [] as MixCheckRequest[], chats: [] as ChatRequest[] };
  globals.window = { omnisynth: {
    files: { checkMix: async (request: MixCheckRequest) => {
      seen.checks.push(request);
      const answer = answers.shift() ?? { issues: 0 };
      if (answer instanceof Error) throw answer;
      return { notes: "notes", issues: 0, lufs: -15, clip: "AAAA", ...answer };
    } },
    inference: { chat: async (request: ChatRequest) => { seen.chats.push(request); return { message: { role: "assistant", content: heard } }; } },
  } };
  try { await run(seen); } finally {
    if (before === undefined) delete globals.window; else globals.window = before;
  }
}
const listener = { provider: "ditto" as const, model: "google/gemini-4-neon" };

test("the check hears the fullest section, without recordings", () => {
  assert.equal(fullestSection(song())?.id, "drop");
  const request = mixCheckRequest(song({ audioTracks: [{ id: "voice" }] }))!;
  const sent = JSON.parse(request.song);
  assert.deepEqual([request.engine, request.seconds, sent.arrangement, sent.sections.length, sent.audioTracks], ["tone", 16, ["drop"], 1, undefined]);
  assert.equal(mixCheckRequest(song({ arrangement: [], sections: [] }))?.engine, "tone");
  assert.equal(mixCheckRequest(song({ tracks: [] })), null);
  assert.equal(mixCheckRequest({ ...song({ tracks: [] }), strudel: { selected: true } })?.engine, "strudel");
});

test("a new song is held once, listens once, and is held again only if the fixes made it worse", async () => {
  const run = (second: number) => withDesktop([{ issues: 2, notes: "dull" }, { issues: second, notes: "narrow" }], "1. Raise the hats.", async (seen) => {
    const check = new MixCheck({ song, newSong: true, prompt: "a bright song", listener });
    assert.equal(await check.beforeDone(), null, "nothing was made yet");
    check.edited();
    assert.match((await check.beforeDone())!, /dull[\s\S]*Raise the hats/);
    assert.equal(await check.beforeDone(), null, "unchanged since the check");
    check.edited();
    const again = await check.beforeDone();
    if (second > 2) assert.match(again!, /narrow/); else assert.equal(again, null, "good enough after one round of fixes");
    check.edited();
    assert.equal(await check.beforeDone(), null, "two passes at most");
    assert.equal(seen.checks.length, 2);
    assert.equal(seen.chats.length, 1, "the clip is sent once");
    assert.deepEqual((seen.chats[0].messages[1].content as Array<{ type: string }>).map((part) => part.type), ["text", "input_audio"]);
  });
  await run(1);
  await run(3);
});

test("a finished mix passes at once", async () => {
  await withDesktop([{ issues: 0 }], "FINISHED", async (seen) => {
    const check = new MixCheck({ song, newSong: true, prompt: "", listener });
    check.edited();
    assert.equal(await check.beforeDone(), null);
    assert.equal(seen.checks.length, 1);
  });
});

test("small edits are not held up, and a check that cannot run holds nothing back", async () => {
  await withDesktop([new Error("Another export is running.")], "", async (seen) => {
    const edit = new MixCheck({ song, newSong: false, prompt: "louder kick", listener });
    edit.edited();
    assert.equal(await edit.beforeDone(), null);
    assert.equal(seen.checks.length, 0);
    const blocked = new MixCheck({ song, newSong: true, prompt: "", listener });
    blocked.edited();
    assert.equal(await blocked.beforeDone(), null);
    const stopped = new MixCheck({ song, newSong: true, prompt: "", cancelled: () => true, onStatus: () => { throw new Error("cancelled"); } });
    stopped.edited();
    await assert.rejects(stopped.beforeDone(), /cancelled/, "a stopped run stays stopped");
  });
});

test("the writing check names crowded, flat and copied arrangements, and leaves a spacious one alone", () => {
  const bar = (every: number, note?: string) => Array.from({ length: 16 }, (_, i) => i % every ? { rest: true } : note ? { note } : { hit: true });
  const build = (parts: Record<string, object[]>, sections: Record<string, string[]>) => song({
    tracks: Object.entries(parts).map(([id, notes]) => ({ id, name: id, instrument: "synth", pattern: { subdivision: "16n", notes } })),
    sections: Object.entries(sections).map(([id, silent]) => ({ id, name: id, bars: 8, trackPatterns: Object.fromEntries(silent.map((part) => [part, rest])) })),
    arrangement: Object.keys(sections),
  });
  const good = { kick: bar(4), clap: bar(8), hat: bar(2), bass: bar(4, "C2"), chords: bar(4, "C4"), hook: bar(4, "C5") };
  assert.deepEqual(writingIssues(build(good, { intro: ["kick", "clap", "bass", "hook"], drop: ["clap"], bare: ["kick", "clap", "hat", "chords"], drop2: [] })), []);

  const crowd = { ...good, arp: bar(1, "C5"), pluck: bar(1, "E5"), shaker: bar(1), hats2: bar(1), perc: bar(2) };
  const said = writingIssues(build(crowd, { intro: [], drop: [], drop2: [] })).join("\n");
  for (const fault of [/Crowded: 11/, /Too many notes: .*(arp|pluck) \(16 a bar\)/, /Busy drums/, /Little contrast/, /intro opens with everything/, /drop2 repeats intro note for note/]) assert.match(said, fault);
  const thin = ["kick", "clap", "bass", "hook"];
  assert.match(writingIssues(build(good, { intro: thin, drop: ["clap"], strip: ["clap"], bare: ["clap"], drop2: [], outro: thin })).join("\n"), /strip and bare/, "sections nobody thinned out");
  const short = Object.fromEntries(Object.entries({ ...good, arp: bar(1, "C5"), pluck: bar(1, "E5") }).map(([id, notes]) => [id, /arp|pluck/.test(id) ? notes.slice(0, 4) : notes]));
  assert.match(writingIssues(build(short, { a: [], b: [] })).join(), /arp \(16 a bar\)/, "a short pattern counts as often as it plays");
  assert.deepEqual(writingIssues(song({ arrangement: [] })), [], "a loop with no arrangement is not judged");

  // Regression: 64 tracks x 4096 fallback steps across 128 sections must memoize pattern analysis
  // instead of re-serializing JSON.stringify(step) 33M+ times and exhausting memory.
  const bigSteps = Array.from({ length: 4096 }, (_, i) => (i % 8 === 0 ? { note: ["C4", "E4", "G4"] } : { rest: true }));
  const largeFallbackSong = song({
    tracks: Array.from({ length: 64 }, (_, i) => ({
      id: `t${i}`,
      name: `Track ${i}`,
      instrument: "synth",
      pattern: { subdivision: "16n", notes: bigSteps },
    })),
    sections: Array.from({ length: 128 }, (_, i) => ({
      id: `sec${i}`,
      name: `Section ${i}`,
      bars: 4,
      trackPatterns: {},
    })),
    arrangement: Array.from({ length: 128 }, (_, i) => `sec${i}`),
  });
  const tStart = Date.now();
  const largeIssues = writingIssues(largeFallbackSong);
  assert.ok(Date.now() - tStart < 1500, "writingIssues must memoize fallback patterns and complete quickly");
  assert.match(largeIssues.join("\n"), /Crowded: 64/);
});

test("one call says which parts play where, keeps written variations, and changes nothing on a typo", async () => {
  const before = { init: engine.init, tracks: new Map(engine.tracks), sections: new Map(engine.sections) };
  const note = [{ note: "C4" }], own = [{ note: "C5" }], notes = { kick: hit, hook: note };
  engine.init = async () => {};
  engine.tracks.clear(); engine.sections.clear();
  try {
    for (const [id, steps] of Object.entries(notes)) engine.tracks.set(id, { config: { id, pattern: { notes: steps, subdivision: "4n" } } } as never);
    for (const id of ["intro", "drop"]) engine.sections.set(id, { id, name: id, bars: 1, trackPatterns: { kick: hit, hook: own } } as never);
    const ask = (sections: object) => executeTool("arrange_parts", { sections: JSON.stringify(sections) }, {} as never);
    const plays = (id: string) => Object.entries(engine.sections.get(id)!.trackPatterns).filter(([, steps]) => steps.some((step) => !step.rest)).map(([track]) => track);
    assert.match(await ask({ intro: ["hook"], drop: ["nobody"] }), /no track "nobody"/);
    assert.deepEqual(plays("intro"), ["kick", "hook"]);
    assert.match(await ask({ intro: ["hook"], drop: ["kick"] }), /intro 1, drop 1/);
    assert.deepEqual([plays("intro"), plays("drop")], [["hook"], ["kick"]]);
    assert.deepEqual(engine.sections.get("intro")!.trackPatterns.hook, own, "a written variation stays");
    const sections = engine.sections, long = { id: "long", name: "long", bars: 256, timeSignature: [32, 1], trackPatterns: { kick: [{ rest: true }], hook: [{ rest: true }] } };
    for (let i = 0; i < 9; i++) sections.set(`long${i}`, structuredClone(long) as never);
    assert.match(await ask({ drop: ["hook"], ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`long${i}`, ["kick", "hook"]])) }), /limit is 524288\. Nothing changed/);
    assert.deepEqual([plays("drop"), plays("long0")], [["kick"], []], "too long a plan changes nothing");
    await ask({ drop: ["kick", "hook"] });
    assert.deepEqual(engine.sections.get("drop")!.trackPatterns.hook.map((step) => step.note), ["C4", "C4", "C4", "C4"], "a rested part comes back with its main pattern");
    engine.sections.get("drop")!.trackPatterns.kick = [{ hit: true, prob: 0 }];
    await ask({ drop: ["kick"] });
    assert.ok(engine.sections.get("drop")!.trackPatterns.kick.some((step) => step.hit && step.prob !== 0), "steps that never sound count as rests");
    sections.clear();
    sections.set("full", { id: "full", name: "full", bars: 1, trackPatterns: { hook: [...own, ...own, ...own, ...own] } } as never);
    sections.set("filler", { id: "filler", name: "filler", bars: 1, trackPatterns: { kick: new Array(MAX_TOTAL_SECTION_STEPS - 4).fill({ rest: true }) } } as never);
    assert.match(await ask({ full: [] }), /^Parts per section/, "a plan that fits is never stopped half way");
    assert.deepEqual(plays("full"), []);
  } finally {
    engine.init = before.init;
    engine.tracks.clear(); engine.sections.clear();
    for (const [id, track] of before.tracks) engine.tracks.set(id, track);
    for (const [id, section] of before.sections) engine.sections.set(id, section);
  }
});

test("only a service that is briefly away is asked again", () => {
  assert.ok(isPassingFault(new Error("ditto some-model: HTTP 503 - server is draining for deploy; retry shortly")));
  assert.ok(isPassingFault(new Error("openrouter: HTTP 529 overloaded")), "the browser client words it differently");
  assert.ok(isPassingFault(new Error("ditto My Local Model: HTTP 502 - bad gateway")), "a model name may have spaces");
  assert.ok(isPassingFault(new Error("openrouter some/model:free: HTTP 503 - busy")), "or a colon");
  assert.ok(!isPassingFault(new Error("ditto some-model: HTTP 400 - upstream: HTTP 503")), "the first status counts");
  for (const text of ["ditto some-model: HTTP 402 - no credits", "ditto some-model: HTTP 400 - said HTTP 503", "cancelled"]) assert.ok(!isPassingFault(new Error(text)), text);
});

test("a song that ends up too quiet is raised into its limiter, and a loud one is left alone", async () => {
  for (const [lufs, expected] of [[-20, [5]], [-15, []]] as const) await withDesktop([{ issues: 0, lufs }], "FINISHED", async () => {
    const raised: number[] = [];
    const check = new MixCheck({ song, newSong: true, prompt: "", raise: (db) => raised.push(db) });
    check.edited();
    assert.equal(await check.beforeDone(), null);
    assert.deepEqual(raised, expected);
  });
  const chain = [{ type: "eq" }, { type: "limiter", threshold: -2 }] as never;
  assert.deepEqual(raiseMaster(chain, 4), [{ type: "eq" }, { type: "gain", gain: 1.58 }, { type: "limiter", threshold: -2 }]);
  assert.deepEqual(raiseMaster([], 30), [{ type: "gain", gain: 2 }, { type: "limiter", threshold: -1 }]);
});

test("imported Strudel code is never rendered for a check before the artist has played it", async () => {
  await strudel.restoreProject({ code: 's("bd") // imported', selected: true, noAutoResume: true });
  try {
    await withDesktop([], "", async (seen) => {
      const check = new MixCheck({ song: () => ({ ...song(), strudel: { selected: true } }), newSong: true, prompt: "" });
      check.edited();
      assert.equal(await check.beforeDone(), null);
      await assert.rejects(check.run(), /Imported Strudel code is not run automatically/);
      assert.equal(seen.checks.length, 0);
    });
  } finally { await strudel.restoreProject({ code: 's("bd")', selected: false, noAutoResume: false }); }
});

test("a check that could not run does not use up the checks", async () => {
  const down = new Error("Another export is running.");
  await withDesktop([down, down, down, { issues: 1, notes: "dull" }], "", async (seen) => {
    const check = new MixCheck({ song, newSong: true, prompt: "" });
    check.edited();
    for (let i = 0; i < 3; i++) assert.equal(await check.beforeDone(), null);
    assert.match((await check.beforeDone())!, /dull/);
    assert.equal(seen.checks.length, 4);
  });
});
