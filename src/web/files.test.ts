import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectSaveRequest } from "../../shared/ipc";
import { PROJECT } from "../../shared/loops";
import { safeBack } from "./account";
import { createFiles } from "./files";

const song = (bpm: number) => JSON.stringify({ version: 3, bpm, tracks: [] });
const request = (id: string, name: string, bpm: number, chat?: string): ProjectSaveRequest => ({ id, name, json: song(bpm), ...(chat ? { chat } : {}) });

/** Ditto Files as the server keeps them, with every request noted. */
function ditto() {
  const files = new Map<string, { title: string; data: { bpm: number }; revision: number; shareId?: string }>();
  const calls: string[] = [];
  let count = 0, hold: Promise<void> | undefined;
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const show = (id: string, data = false) => {
    const file = files.get(id)!;
    return { id, title: file.title, format: PROJECT, revision: file.revision, updatedAt: new Date(1000 * file.revision).toISOString(), ...(file.shareId ? { shareId: file.shareId } : {}), ...(data ? { data: file.data } : {}) };
  };
  async function send(url: string, init: RequestInit = {}) {
    const method = init.method ?? "GET", id = url.split("/files/")[1];
    calls.push(`${method}${id ? " " + id : ""}`);
    await hold;
    if (method === "GET") return id ? files.has(id) ? answer(show(id, true)) : answer({}, 404) : answer({ items: [...files.keys()].map((key) => show(key)) });
    const body = JSON.parse(String(init.body));
    if (method === "POST") {
      const made = `file-${++count}`;
      files.set(made, { title: body.title, data: body.data, revision: 1 });
      return answer(show(made));
    }
    const file = files.get(id);
    if (!file) return answer({}, 404);
    if (body.ifRevision !== file.revision) return answer({}, 409);
    files.set(id, { ...file, title: body.title, data: body.data, revision: file.revision + 1 });
    return answer(show(id));
  }
  return { files, calls, send, wait: (until?: Promise<void>) => { hold = until; } };
}
function memory() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, key: (at: number) => [...values.keys()][at] ?? null, get length() { return values.size; } };
}

test("a song keeps one file however often it is saved, even after a reload", async () => {
  const server = ditto(), storage = memory();
  const { projects } = createFiles(server.send, storage);
  assert.partialDeepStrictEqual(await projects.save(request("a", "First", 90, "chat-1")), { fileName: "First" });
  await projects.save(request("a", "Renamed", 91, "chat-1"));
  const later = createFiles(server.send, storage).projects;
  await later.save(request("a", "Renamed", 92, "chat-1"));
  assert.deepEqual(server.calls, ["POST", "PUT file-1", "PUT file-1"]);
  assert.partialDeepStrictEqual(server.files.get("file-1"), { title: "Renamed", data: { bpm: 92 }, revision: 3 });
  assert.partialDeepStrictEqual(await later.open("a"), { id: "a", fileName: "Renamed", chat: "chat-1", json: song(92) });
});

test("a song changed somewhere else is kept, and this one moves to a file of its own", async () => {
  const server = ditto(), { projects } = createFiles(server.send, memory());
  await projects.save(request("a", "Song", 90));
  server.files.set("file-1", { title: "Song", data: { bpm: 140 }, revision: 2 });
  assert.partialDeepStrictEqual(await projects.save(request("a", "Song", 91)), { forked: "Song" });
  assert.equal(server.files.get("file-1")!.data.bpm, 140);
  assert.equal(server.files.get("file-2")!.data.bpm, 91);
  await projects.save(request("a", "Song", 92));
  assert.partialDeepStrictEqual(server.files.get("file-2"), { data: { bpm: 92 }, revision: 2 });
});

test("a deleted file is made again without calling it a conflict", async () => {
  const server = ditto(), { projects } = createFiles(server.send, memory());
  await projects.save(request("a", "Song", 90));
  server.files.clear();
  const saved = await projects.save(request("a", "Song", 91));
  assert.equal(saved!.forked, undefined);
  assert.equal(server.files.get("file-2")!.data.bpm, 91);
});

test("saves that pile up behind a slow one send only the newest", async () => {
  const server = ditto(), { projects } = createFiles(server.send, memory());
  let release!: () => void;
  server.wait(new Promise((resolve) => { release = resolve; }));
  const all = [90, 91, 92].map((bpm) => projects.save(request("a", "Song", bpm)));
  await Promise.resolve();
  release();
  const done = await Promise.all(all);
  assert.deepEqual(done.map((item) => item !== null), [false, false, true]);
  assert.deepEqual([...server.files.values()].map((file) => file.data.bpm), [92]);
});

test("a failed save is reported, and the next one still goes to the same file", async () => {
  const server = ditto(), storage = memory();
  let down = false;
  const { projects } = createFiles(async (url, init) => down ? new Response("{}", { status: 503 }) : server.send(url, init), storage);
  await projects.save(request("a", "Song", 90));
  down = true;
  await assert.rejects(projects.save(request("a", "Song", 91)), /503/);
  down = false;
  await projects.save(request("a", "Song", 91));
  assert.equal(server.files.size, 1);
});

test("a page that closes and comes back saves on from its last request", async () => {
  const server = ditto(), { projects } = createFiles(server.send, memory());
  await projects.save(request("a", "Song", 90));
  projects.saveNow(request("a", "Song", 91));
  assert.equal((await projects.save(request("a", "Song", 92)))!.forked, undefined);
  assert.equal(server.files.size, 1);
  assert.equal(server.files.get("file-1")!.data.bpm, 92);
  // Without a file yet there is nothing small and safe to send.
  projects.saveNow(request("b", "New", 100));
  assert.equal(server.files.size, 1);
});

test("a page that closes during a save never races it, and catches up if it lives on", async () => {
  const server = ditto(), { projects } = createFiles(server.send, memory());
  await projects.save(request("a", "Song", 90));
  let release!: () => void;
  server.wait(new Promise((resolve) => { release = resolve; }));
  const slow = projects.save(request("a", "Song", 91));
  await Promise.resolve();
  projects.saveNow(request("a", "Song", 92));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(server.calls, ["POST", "PUT file-1"], "nothing overtakes the save on its way");
  release();
  assert.equal((await slow)!.forked, undefined);
  for (let i = 0; i < 400 && [...server.files.values()][0]!.revision < 3; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual([...server.files.values()].map((file) => [file.data.bpm, file.revision]), [[92, 3]]);
  assert.equal((await projects.save(request("a", "Song", 93)))!.forked, undefined);
  assert.equal(server.files.size, 1);
});

test("a closing save keeps the chat the song has now", async () => {
  const server = ditto(), { projects } = createFiles(server.send, memory());
  await projects.save(request("a", "Song", 90, "chat-1"));
  projects.saveNow(request("a", "Song", 91, "chat-2"));
  await projects.save(request("a", "Song", 92, "chat-2"));
  projects.saveNow(request("a", "Song", 93, "chat-3"));
  for (let i = 0; i < 400 && [...server.files.values()][0]!.revision < 4; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await projects.open("a"))?.chat, "chat-3");
});

test("an answer without a revision does not fork the song", async () => {
  const server = ditto();
  const { projects } = createFiles(async (url, init) => {
    const { revision: _left, ...rest } = await (await server.send(url, init)).json() as { revision: number };
    return new Response(JSON.stringify(rest));
  }, memory());
  for (const bpm of [90, 91, 92, 93]) await projects.save(request("a", "Song", bpm));
  assert.deepEqual([...server.files.values()].map((file) => [file.data.bpm, file.revision]), [[93, 4]]);
});

test("two tabs keep their own songs, and agree on the id of one from the list", async () => {
  const server = ditto(), storage = memory();
  server.files.set("old", { title: "Old", data: { bpm: 80 }, revision: 1 });
  const [one, two] = [createFiles(server.send, storage).projects, createFiles(server.send, storage).projects];
  await Promise.all([one.save(request("a", "A", 90)), two.save(request("b", "B", 100))]);
  await Promise.all([one.save(request("a", "A", 91)), two.save(request("b", "B", 101))]);
  assert.equal(server.files.size, 3);
  const [first, second] = await Promise.all([one.list(), two.list()]);
  assert.deepEqual(first.map((item) => item.id).sort(), second.map((item) => item.id).sort());
});

test("the list shows songs and not published pages, and keeps their ids", async () => {
  const server = ditto(), { projects } = createFiles(server.send, memory());
  server.files.set("old", { title: "Old", data: { bpm: 80 }, revision: 1 });
  server.files.set("new", { title: "New", data: { bpm: 81 }, revision: 5 });
  server.files.set("page", { title: "Page", data: { bpm: 82 }, revision: 1, shareId: "s1" });
  const list = await projects.list();
  assert.deepEqual(list.map((item) => item.fileName), ["New", "Old"]);
  assert.deepEqual((await projects.list()).map((item) => item.id), list.map((item) => item.id));
  // Ditto Files knows a song by its own id. Both lead to one project.
  assert.equal((await projects.open("new"))!.id, list[0].id);
  await assert.rejects(projects.open("missing"), /no longer in your Ditto account/);
});

test("a sign-in only ever returns to a page of this site", () => {
  assert.equal(safeBack("/project/#p=abc"), "/project/#p=abc");
  for (const bad of ["//evil.example", "/\\evil.example", "https://evil.example", "/callback?code=1", "", null, 7]) assert.equal(safeBack(bad), "/");
});

test("in-flight file saves do not write back to localStorage after sign-out disables persistence", async () => {
  const server = ditto(), storage = memory();
  let allowed = true;
  const { projects } = createFiles(server.send, storage, () => allowed);
  let release!: () => void;
  server.wait(new Promise((resolve) => { release = resolve; }));
  const inflight = projects.save(request("a", "Song", 90));
  await Promise.resolve();
  // Simulate sign-out clearing storage and disabling persistence before the response lands.
  allowed = false;
  release();
  await inflight;
  assert.equal(storage.length, 0);
});

test("cloud project saves strip local audioTracks and cloud opens strip inbound audioTracks", async () => {
  const server = ditto(), storage = memory();
  const { projects } = createFiles(server.send, storage);
  const withVoice = JSON.stringify({
    version: 3,
    bpm: 118,
    tracks: [],
    audioTracks: [{ id: "at-1", name: "Private Vocal", clips: [{ id: "c-1", takeId: "take-secret-uuid" }] }],
  });
  await projects.save({ id: "a", name: "Vocal Song", json: withVoice });
  const stored = server.files.get("file-1")!.data as Record<string, unknown>;
  assert.equal("audioTracks" in stored, false, "save() must strip audioTracks before uploading to Ditto cloud");

  // Closing saveNow() must also strip audioTracks before uploading.
  projects.saveNow({ id: "a", name: "Vocal Song", json: withVoice });
  for (let i = 0; i < 400 && server.files.get("file-1")!.revision < 2; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const storedNow = server.files.get("file-1")!.data as Record<string, unknown>;
  assert.equal("audioTracks" in storedNow, false, "saveNow() must strip audioTracks before uploading to Ditto cloud");

  // Remote cloud project containing injected audioTracks must be stripped on open().
  server.files.set("remote-1", {
    title: "Injected",
    data: { version: 3, bpm: 120, tracks: [], audioTracks: [{ id: "at-x", clips: [{ takeId: "victim-take" }] }] } as unknown as { bpm: number },
    revision: 1,
  });
  const opened = await projects.open("remote-1");
  const parsed = JSON.parse(opened!.json) as Record<string, unknown>;
  assert.equal("audioTracks" in parsed, false, "open() must strip inbound audioTracks from remote cloud projects");
});
