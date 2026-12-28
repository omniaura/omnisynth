import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectSaveRequest, SavedProject } from "../../shared/ipc";
import { contentOf, createAutosave } from "./autosave";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function setup(save?: (request: ProjectSaveRequest) => Promise<SavedProject | null>) {
  const autosave = createAutosave({ quiet: 20, longest: 60, retry: 30 });
  const sent: ProjectSaveRequest[] = [], now: ProjectSaveRequest[] = [], told: string[] = [], remembered: string[] = [];
  const song = { name: "Song", timestamp: 5, tracks: [] as string[] };
  autosave.connect({
    available: () => true,
    capture: () => ({ name: song.name, chat: "legacy", content: contentOf(song), empty: !song.tracks.length }),
    save: async (request) => { sent.push(request); return save ? save(request) : { path: `/p/${request.name}`, fileName: request.name, savedAt: 1 }; },
    saveNow: (request) => { now.push(request); },
    remember: (id) => { remembered.push(id); },
    tell: (message) => { told.push(message); },
  });
  return { autosave, song, sent, now, told, remembered };
}

test("a pause in editing saves once, and an unchanged or empty song is left alone", async () => {
  const { autosave, song, sent } = setup();
  autosave.touch();
  await pause(40);
  assert.equal(sent.length, 0, "nothing to keep yet");
  song.tracks.push("kick");
  for (let i = 0; i < 5; i++) autosave.touch();
  assert.equal(autosave.current().state, "new");
  await pause(40);
  assert.equal(sent.length, 1);
  assert.ok(JSON.parse(sent[0].json).timestamp > 5, "the file gets the real time");
  assert.deepEqual([autosave.current().state, autosave.current().fileName], ["saved", "Song"]);
  assert.equal(autosave.ahead(contentOf(song)), false);
  autosave.touch();
  assert.equal(autosave.current().state, "saving");
  await pause(40);
  assert.equal(sent.length, 1);
  assert.equal(autosave.current().state, "saved");
  song.tracks.pop();
  await autosave.flush();
  assert.equal(sent.length, 2, "a project with a file is saved even when emptied");
});

test("editing without a pause still saves", async () => {
  const { autosave, song, sent } = setup();
  for (let i = 0; i < 12; i++) { song.tracks.push(`t${i}`); autosave.touch(); await pause(10); }
  assert.ok(sent.length >= 1);
});

test("an opened song is not rewritten until it is edited, and undo returns to its file", async () => {
  const { autosave, song, sent, remembered } = setup();
  song.tracks = ["a"];
  autosave.opened("one", contentOf(song), { path: "/p/one", fileName: "one" });
  await autosave.flush();
  assert.equal(sent.length, 0);
  song.tracks = ["b"];
  autosave.opened("two", contentOf(song));
  assert.equal(autosave.current().fileName, null);
  autosave.setId("one");
  assert.deepEqual(remembered, ["one", "two", "one"]);
  song.tracks = ["a", "c"];
  await autosave.flush();
  assert.deepEqual([sent[0].id, autosave.current().state], ["one", "saved"]);
});

test("a failed save says so once, retries and recovers", async () => {
  let fail = true;
  const { autosave, song, sent, told, now } = setup(async (request) => { if (fail) throw new Error("Error invoking remote method 'projects:save': Error: Disk full"); return { path: "/p", fileName: request.name, savedAt: 1 }; });
  song.tracks.push("a");
  await autosave.flush();
  assert.deepEqual([autosave.current().state, autosave.current().error], ["failed", "Disk full"]);
  await pause(80);
  assert.ok(sent.length >= 2);
  assert.equal(told.length, 1);
  autosave.closing();
  assert.equal(now.length, 1, "closing tries once more");
  fail = false;
  await autosave.flush();
  assert.equal(autosave.current().state, "saved");
});

test("a failed project is tried again when it is back, even if another failed in between", async () => {
  let fail = true;
  const { autosave, song, sent } = setup(async (request) => { if (fail) throw new Error("Disk full"); return { path: "/p", fileName: request.name, savedAt: 1 }; });
  song.tracks.push("a");
  autosave.opened("one", null);
  await autosave.flush();
  autosave.opened("two", null);
  await autosave.flush();
  autosave.setId("one");
  fail = false;
  await pause(60);
  assert.deepEqual([sent.at(-1)?.id, autosave.current().state], ["one", "saved"]);
  autosave.setId("two");
  await pause(60);
  assert.deepEqual([sent.at(-1)?.id, autosave.current().state], ["two", "saved"]);
});

test("closing writes an edit that is waiting or still on its way", async () => {
  const { autosave, song, now } = setup(() => new Promise(() => {}));
  song.tracks.push("a");
  autosave.touch();
  autosave.closing();
  assert.equal(JSON.parse(now[0].json).tracks.length, 1);
  void autosave.flush();
  autosave.closing();
  assert.equal(now.length, 2);
});

test("says where the work went when another app changed the file", async () => {
  const { autosave, song, told } = setup(async () => ({ path: "/p/Song 2", fileName: "Song 2", savedAt: 1, forked: "Song" }));
  song.tracks.push("a");
  await autosave.flush();
  assert.match(told[0], /changed “Song”.*“Song 2”/);
});
