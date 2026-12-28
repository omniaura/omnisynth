import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatRequest, MixCheckRequest, MixCheckResult } from "../../shared/ipc";
import type { SongFile } from "../engine/engine";
import { fullestSection, MixCheck, mixCheckRequest } from "../agent/mix-check";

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
      return { notes: "notes", issues: 0, clip: "AAAA", ...answer };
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

test("a new song is held until its mix is fixed, listens once, and always ends", async () => {
  await withDesktop([{ issues: 2, notes: "dull" }, { issues: 1, notes: "narrow" }], "1. Raise the hats.", async (seen) => {
    const check = new MixCheck({ song, newSong: true, prompt: "a bright song", listener });
    assert.equal(await check.beforeDone(), null, "nothing was made yet");
    check.edited();
    assert.match((await check.beforeDone())!, /dull[\s\S]*Raise the hats/);
    assert.equal(await check.beforeDone(), null, "unchanged since the check");
    check.edited();
    assert.match((await check.beforeDone())!, /narrow/);
    check.edited();
    assert.equal(await check.beforeDone(), null, "two passes at most");
    assert.equal(seen.checks.length, 2);
    assert.equal(seen.chats.length, 1, "the clip is sent once");
    assert.deepEqual((seen.chats[0].messages[1].content as Array<{ type: string }>).map((part) => part.type), ["text", "input_audio"]);
  });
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
  });
});
