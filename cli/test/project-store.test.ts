import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createProjectStore, projectFileBase } from "../../electron/project-store.ts";

const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222", CHAT = "33333333-3333-4333-8333-333333333333";
const song = (name: string, tracks: string[], timestamp = 1) => JSON.stringify({ version: 3, name, timestamp, bpm: 120, tracks: tracks.map((id) => ({ id })), sections: [], arrangement: [] });

function setup() {
  const root = mkdtempSync(join(tmpdir(), "omnisynth-store-")), folder = join(root, "Projects"), dataDir = join(root, "data");
  mkdirSync(folder); mkdirSync(dataDir);
  let time = Date.UTC(2026, 0, 1);
  const make = () => createProjectStore({ dataDir, projectsDir: () => folder, now: () => time });
  return { root, folder, dataDir, make, store: make(), wait: (ms: number) => { time += ms; }, files: () => readdirSync(folder).sort(), read: (name: string) => readFileSync(join(folder, name), "utf8") };
}
const save = (name: string, tracks: string[], id = A) => ({ id, name, chat: CHAT, json: song(name, tracks) });

test("a new project gets its own file, which follows the song's title", async () => {
  const { store, files, read } = setup();
  assert.equal((await store.save(save("Untitled", ["kick"])))?.fileName, "Untitled.omnisynth");
  assert.equal((await store.save(save("Untitled", ["hat"], B)))?.fileName, "Untitled 2.omnisynth");
  assert.equal((await store.save(save("Ghost Memo", ["kick", "bass"])))?.fileName, "Ghost Memo.omnisynth");
  assert.deepEqual(files(), ["Ghost Memo.omnisynth", "Untitled 2.omnisynth"]);
  assert.equal(JSON.parse(read("Ghost Memo.omnisynth")).tracks.length, 2);
  await store.save(save("Ghost Memo", ["kick"], B));
  assert.deepEqual(files(), ["Ghost Memo 2.omnisynth", "Ghost Memo.omnisynth"], "a taken name is never replaced");
});

test("a file the person named keeps its name, and its id and chats after a restart", async () => {
  const { folder, store, make, files } = setup();
  const path = join(folder, "wojack.omnisynth");
  writeFileSync(path, song("wojack", ["kick"]));
  const opened = store.openPath(path);
  assert.equal(opened.chat, undefined, "a file from elsewhere brings no chats");
  await store.save(save("New title", ["kick", "bass"], opened.id));
  assert.deepEqual(files(), ["wojack.omnisynth"]);
  const again = make().openPath(path);
  assert.deepEqual([again.id, again.chat], [opened.id, CHAT]);
  writeFileSync(path, song("swapped", ["x"]));
  assert.equal(make().openPath(path).chat, undefined, "replaced contents start a new conversation");
});

test("another program's change is never written over", async () => {
  const { store, folder, files, read } = setup();
  await store.save(save("Song", ["kick"]));
  writeFileSync(join(folder, "Song.omnisynth"), song("Song", ["from", "another", "app"]));
  const saved = await store.save(save("Song", ["kick", "bass"]));
  assert.deepEqual([saved?.fileName, saved?.forked], ["Song 2.omnisynth", "Song.omnisynth"]);
  assert.equal(JSON.parse(read("Song.omnisynth")).tracks.length, 3);
  assert.equal((await store.save(save("Song", ["kick"])))?.fileName, "Song 2.omnisynth");
  assert.equal(files().length, 2);
});

test("a link in place of the file is not followed", { skip: process.platform === "win32" }, async () => {
  const { store, root, folder } = setup();
  await store.save(save("Song", ["kick"]));
  const outside = join(root, "outside.txt");
  writeFileSync(outside, "mine");
  rmSync(join(folder, "Song.omnisynth"));
  symlinkSync(outside, join(folder, "Song.omnisynth"));
  assert.equal((await store.save(save("Song", ["kick", "bass"])))?.fileName, "Song 2.omnisynth");
  assert.equal(readFileSync(outside, "utf8"), "mine");
});

test("earlier versions are kept every few minutes and before tracks disappear", async () => {
  const { store, wait } = setup();
  await store.save(save("Song", ["a", "b", "c"]));
  wait(6 * 60_000);
  await store.save(save("Song", ["a", "b", "c", "d"]));
  wait(1000);
  await store.save(save("Song", ["a", "b", "c", "d", "e"]));
  assert.deepEqual(store.versions(A).map((item) => item.tracks), [3]);
  wait(1000);
  await store.save(save("Song", []));
  assert.deepEqual(store.versions(A).map((item) => item.tracks), [5, 3], "the full song is kept before it is emptied");
  const [full] = store.versions(A);
  assert.equal(JSON.parse(store.version(A, full.version)).tracks.length, 5);
  assert.throws(() => store.version(A, "../../secrets"), /Unknown version/);
  for (let n = 0; n < 40; n++) { wait(6 * 60_000); await store.save(save("Song", Array.from({ length: n + 1 }, (_, i) => `t${i}`))); }
  assert.ok(store.versions(A).length <= 23, `old versions thin out (${store.versions(A).length})`);
});

test("the newest save wins, also over one still being written", async () => {
  const { store, read, files } = setup();
  const older = store.save(save("Song", ["a"])), newer = store.save(save("Song", ["a", "b"]));
  assert.equal(await older, null);
  await newer;
  const slow = store.save(save("Song", ["a", "b", "c"]));
  await Promise.resolve();
  store.saveNow(save("Song", ["a", "b", "c", "d"]));
  await slow;
  assert.equal(JSON.parse(read("Song.omnisynth")).tracks.length, 4);
  assert.deepEqual(files(), ["Song.omnisynth"], "no temporary files stay behind");
});

test("work is kept when its folder is gone, and saves again once it is back", async () => {
  const { store, root, folder } = setup();
  await store.save(save("Song", ["a"]));
  renameSync(folder, join(root, "elsewhere"));
  await assert.rejects(store.save(save("Song", ["a", "b"])), /not available/);
  assert.deepEqual(store.versions(A).map((item) => [item.version, item.tracks]), [["unsaved", 2]]);
  renameSync(join(root, "elsewhere"), folder);
  await store.save(save("Song", ["a", "b"]));
  assert.ok(!store.versions(A).some((item) => item.version === "unsaved"));
});

test("a song saved by hand before autosave continues in the same file", async () => {
  const { store, folder, files } = setup();
  writeFileSync(join(folder, "Song.omnisynth"), JSON.stringify(JSON.parse(song("Song", ["a"], 99)), null, 2));
  await store.save(save("Song", ["a"]));
  assert.deepEqual(files(), ["Song.omnisynth"]);
});

test("lists the folder and rejects unknown ids and bad projects", async () => {
  const { store, folder } = setup();
  await store.save(save("Song", ["a"]));
  writeFileSync(join(folder, "old.omnisynth.json"), song("old", ["b"]));
  writeFileSync(join(folder, "notes.txt"), "no");
  const list = store.list();
  assert.deepEqual(list.map((item) => item.fileName).sort(), ["Song.omnisynth", "old.omnisynth.json"]);
  const old = list.find((item) => item.fileName.startsWith("old"))!;
  assert.equal(store.list().find((item) => item.fileName.startsWith("old"))!.id, old.id);
  assert.equal(JSON.parse(store.open(old.id).json).name, "old");
  assert.throws(() => store.open(B), /no longer in the list/);
  assert.throws(() => store.save({ ...save("x", []), id: "../../x" }), /Unknown project/);
  await assert.rejects(store.save({ ...save("x", [], B), json: "{}" }), /v3 project/);
  const huge = { ...save("x", [], B), json: `"${"é".repeat(8.5 * 1024 * 1024)}"` };
  assert.throws(() => store.save(huge), /16 MB/);
  assert.throws(() => store.saveNow(huge), /16 MB/);
  assert.deepEqual(store.versions(B).map((item) => item.version), [], "an oversized song is not written anywhere");
});

test("a projects folder reached through a link lists each song once", async () => {
  const { folder, dataDir } = setup();
  const linked = `${folder}-linked`;
  symlinkSync(folder, linked, "junction");
  const store = createProjectStore({ dataDir, projectsDir: () => linked });
  await store.save(save("Song", ["a"]));
  assert.deepEqual(store.list().map((item) => [item.id, item.fileName]), [[A, "Song.omnisynth"]]);
  assert.equal(store.openPath(join(linked, "Song.omnisynth")).id, A);
});

test("a projects folder that is gone gets a plain explanation, and the work is kept", async () => {
  const { dataDir, folder } = setup();
  const store = createProjectStore({ dataDir, projectsDir: () => join(folder, "gone") });
  await assert.rejects(store.save(save("Song", ["a"])), /can’t reach your Music folder/);
  assert.deepEqual(store.versions(A).map((item) => item.version), ["unsaved"]);
  assert.deepEqual(store.list(), []);
});

test("a published page stays with its project, through a rename, a new file and a restart, but not with a copy", async () => {
  const { store, make, folder } = setup();
  const page = { shareId: "abc", handle: "ghost", title: "Song", at: 5, content: "f", revision: 3 };
  store.setPage(A, page);
  await store.save(save("Song", ["a"]));
  await store.save(save("New name", ["a"]));
  writeFileSync(join(folder, "New name.omnisynth"), song("Someone else", ["z"]));
  assert.ok((await store.save(save("New name", ["a", "b"])))?.forked);
  assert.deepEqual(make().page(A), page);

  // A copy is a separate song.
  const copy = join(folder, "Copy.omnisynth");
  writeFileSync(copy, song("New name", ["a", "b"]));
  store.noteCopy(copy, CHAT, A);
  assert.equal(store.page(store.openPath(copy).id), null);

  // A copy written over another published song's file does not take its page.
  const other = "44444444-4444-4444-8444-444444444444";
  await store.save({ ...save("Other", ["x"], B), chat: other });
  store.setPage(B, { ...page, shareId: "other" });
  writeFileSync(join(folder, "Other.omnisynth"), song("New name", ["a", "b"]));
  store.noteCopy(join(folder, "Other.omnisynth"), CHAT, A);
  assert.equal(store.page(B), null);

  // The same holds without chats. Written over its own file, even with newer edits, a song keeps its page.
  const plain = join(folder, "Plain.omnisynth");
  writeFileSync(plain, song("Plain", ["p"]));
  const { id } = store.openPath(plain);
  store.setPage(id, { ...page, shareId: "plain" });
  writeFileSync(plain, song("Plain", ["p", "q"]));
  store.noteCopy(plain, undefined, id);
  assert.equal(store.page(id)?.shareId, "plain");
  writeFileSync(plain, song("New name", ["a", "b"]));
  store.noteCopy(plain, undefined, A);
  assert.equal(store.page(id), null);

  store.forgetPage("abc");
  assert.equal(make().page(A), null);
  assert.throws(() => store.setPage(A, { ...page, shareId: "../x" }), /Unknown published page/);
  assert.throws(() => store.setPage("x", page), /Unknown project/);
});

test("two new songs with one title never share a file, even when one saves while the other is still writing", async () => {
  const { store, files, read, folder } = setup();
  const slow = store.save(save("Song", ["slow"]));
  await Promise.resolve();
  const quick = store.saveNow(save("Song", ["quick"], B));
  const other = await slow;
  assert.notEqual(other?.fileName, quick.fileName);
  assert.deepEqual(files(), ["Song 2.omnisynth", "Song.omnisynth"]);
  assert.equal(JSON.parse(read(quick.fileName)).tracks[0].id, "quick");
  assert.equal(JSON.parse(read(other!.fileName)).tracks[0].id, "slow");
  assert.equal(store.openPath(join(folder, quick.fileName)).id, B);
});

test("files that were only listed never push a saved project out of the records", async () => {
  const { store, make, folder } = setup();
  await store.save(save("Mine", ["a"]));
  for (let batch = 0; batch < 3; batch++) {
    for (let n = 0; n < 400; n++) writeFileSync(join(folder, `f${n}.omnisynth`), song("x", []));
    store.list();
    for (let n = 0; n < 400; n++) renameSync(join(folder, `f${n}.omnisynth`), join(folder, `gone${batch}-${n}.txt`));
    for (let n = 0; n < 400; n++) writeFileSync(join(folder, `g${batch}-${n}.omnisynth`), song("x", []));
    store.list();
    for (let n = 0; n < 400; n++) rmSync(join(folder, `g${batch}-${n}.omnisynth`));
  }
  await store.save(save("Other", ["b"], B));
  assert.equal(make().open(A).chat, CHAT);
});

test("titles become names every system accepts", () => {
  assert.equal(projectFileBase("AC/DC: live?"), "AC-DC- live-");
  assert.equal(projectFileBase("../../etc"), "-..-etc");
  assert.equal(projectFileBase("  "), "Untitled");
  assert.equal(projectFileBase("con"), "con song");
  assert.equal(projectFileBase("con.foo"), "con song.foo");
  assert.equal(projectFileBase("NUL.tar.gz"), "NUL song.tar.gz");
  assert.equal(projectFileBase("CONIN$"), "CONIN$ song");
  assert.equal(projectFileBase("COM¹.mix"), "COM¹ song.mix");
  assert.equal(projectFileBase("night."), "night");
});

test("security: open/openPath/noteCopy refuse symlinked project files and never retarget saves outside", { skip: process.platform === "win32" }, async () => {
  const { store, root, folder } = setup();
  await store.save(save("Song", ["kick"]));
  const victim = join(root, "victim.omnisynth");
  const original = song("Victim", ["secret"]);
  writeFileSync(victim, original);

  rmSync(join(folder, "Song.omnisynth"));
  symlinkSync(victim, join(folder, "Song.omnisynth"));

  assert.throws(() => store.open(A), /symlinks are not allowed/i);
  assert.throws(() => store.openPath(join(folder, "Song.omnisynth")), /symlinks are not allowed/i);
  assert.throws(() => store.noteCopy(join(folder, "Song.omnisynth"), CHAT, A), /symlinks are not allowed/i);
  assert.equal(readFileSync(victim, "utf8"), original, "victim file outside projects folder must remain untouched");
});

test("security: dangling symlinks in the projects folder are treated as occupied and never clobbered", { skip: process.platform === "win32" }, async () => {
  const { store, root, folder } = setup();
  const outsideTarget = join(root, "does-not-exist.omnisynth");
  const danglingLink = join(folder, "Dangling.omnisynth");
  symlinkSync(outsideTarget, danglingLink);

  const saved = await store.save(save("Dangling", ["kick"]));
  assert.equal(saved?.fileName, "Dangling 2.omnisynth");
  assert.equal(lstatSync(danglingLink).isSymbolicLink(), true, "dangling symlink must not be replaced");
  assert.equal(existsSync(outsideTarget), false, "symlink target outside folder must not be created");
});

test("security: symlinked dataDir registry, pages, and project-versions cannot escape dataDir", { skip: process.platform === "win32" }, async () => {
  const { root, folder, dataDir } = setup();
  const escapedDir = join(root, "escaped-versions");
  mkdirSync(escapedDir);
  symlinkSync(escapedDir, join(dataDir, "project-versions"));

  const escapedRegistry = join(root, "escaped-registry.json");
  writeFileSync(escapedRegistry, JSON.stringify([{ id: A, path: join(folder, "x.omnisynth"), hash: "abc", auto: false, mtimeMs: 1, size: 1, tracks: 1 }]));
  symlinkSync(escapedRegistry, join(dataDir, "project-files.json"));

  const store = createProjectStore({ dataDir, projectsDir: () => folder });
  // Startup must ignore symlinked project-files.json.
  assert.throws(() => store.open(A), /no longer in the list/);
  // Saving must refuse to write through symlinked project-files.json or project-versions.
  await assert.rejects(store.save(save("Esc", ["kick"])), /symbolic link|invalid/i);
  assert.deepEqual(readdirSync(escapedDir), [], "rescue/version writes must not escape dataDir via symlink");
});

test("security: invalid payloads never write unsaved rescue files, version() validates projects, mode strips exec bits, and checkPage rejects non-positive revisions", async () => {
  const { store, folder, dataDir } = setup();
  const C = "55555555-5555-4555-8555-555555555555";
  await assert.rejects(store.save({ id: C, name: "Bad", json: "NOT_EVEN_JSON" }));
  assert.throws(() => store.saveNow({ id: C, name: "Bad", json: "{}" }));
  assert.equal(existsSync(join(dataDir, "project-versions", C, "unsaved.omnisynth")), false, "invalid payload must not be rescued to disk");
  assert.throws(() => store.save({ id: C, name: "x".repeat(5000), json: song("x", []) }), /too long/i);

  // Non-positive page revision is rejected.
  const page = { shareId: "abc", handle: "ghost", title: "Song", at: 5, content: "f", revision: 0 };
  assert.throws(() => store.setPage(A, page), /Unknown published page/);
  assert.throws(() => store.setPage(A, { ...page, revision: -3 }), /Unknown published page/);

  // Saving over an existing file with execute bits strips execute bits on POSIX.
  if (process.platform !== "win32") {
    const manual = join(folder, "exec.omnisynth");
    writeFileSync(manual, song("exec", ["kick"]));
    chmodSync(manual, 0o755);
    const opened = store.openPath(manual);
    await store.save(save("exec", ["kick", "snare"], opened.id));
    assert.equal(lstatSync(manual).mode & 0o111, 0, "execute bits must never be preserved on saved projects");
  }

  // Corrupted version file is rejected by version().
  const versionDir = join(dataDir, "project-versions", C);
  mkdirSync(versionDir, { recursive: true });
  writeFileSync(join(versionDir, "unsaved.omnisynth"), "CORRUPT_RAW");
  assert.throws(() => store.version(C, "unsaved"));
});

test("security: post-open ancestor symlink swap blocks saves, temp creation, and version reads from escaping into symlink target", { skip: process.platform === "win32" }, async () => {
  const { store, root, folder, dataDir } = setup();
  const shared = join(root, "Shared");
  const victimDir = join(root, "VictimTarget");
  mkdirSync(shared, { mode: 0o700 });
  mkdirSync(victimDir, { mode: 0o700 });
  const projectFile = join(shared, "song.omnisynth");
  writeFileSync(projectFile, song("SharedSong", ["kick"]));
  const victimDecoy = join(victimDir, "song.omnisynth");
  writeFileSync(victimDecoy, "DO_NOT_OVERWRITE");

  const opened = store.openPath(projectFile);
  // Also seed a valid version so version() restore can be tested after the swap.
  await store.save(save("SharedSong", ["kick", "snare"], opened.id));
  await store.save(save("SharedSong", ["kick"], opened.id));
  const versionsBefore = store.versions(opened.id);
  assert.ok(versionsBefore.length >= 1);

  // Swap the parent directory with a symlink pointing to VictimTarget.
  rmSync(shared, { recursive: true, force: true });
  symlinkSync(victimDir, shared);

  await assert.rejects(store.save(save("SharedSong", ["kick", "bass"], opened.id)), /symlinked ancestor/i);
  assert.throws(() => store.saveNow(save("SharedSong", ["kick", "lead"], opened.id)), /symlinked ancestor/i);
  assert.equal(readFileSync(victimDecoy, "utf8"), "DO_NOT_OVERWRITE", "victim file must remain untouched");
  assert.deepEqual(readdirSync(victimDir), ["song.omnisynth"], "no temp or renamed files may be created in symlink target");
  assert.ok(existsSync(join(dataDir, "project-versions", opened.id, "unsaved.omnisynth")), "work is safely rescued in dataDir");

  // Restoring an earlier version from dataDir still succeeds without reading through the swapped parent symlink.
  const restored = store.version(opened.id, versionsBefore[0].version);
  assert.equal(JSON.parse(restored).name, "SharedSong");
  assert.equal(readFileSync(victimDecoy, "utf8"), "DO_NOT_OVERWRITE");

  // Even when the symlink target contains a valid v3 project, open(id) must refuse the swapped
  // ancestor symlink (preventing canonical path re-binding + subsequent overwrite) and list() must hide it.
  const victimProject = song("VictimSecret", ["bass"]);
  writeFileSync(victimDecoy, victimProject);
  assert.equal(store.list().some((item) => item.id === opened.id), false, "list() must exclude entries whose ancestor became a symlink");
  assert.throws(() => store.open(opened.id), /symlinked ancestor/i, "open(id) must reject post-open ancestor symlink swaps");
  await assert.rejects(store.save(save("Overwritten", ["kick"], opened.id)), /symlinked ancestor/i);
  assert.equal(readFileSync(victimDecoy, "utf8"), victimProject, "victim project must remain untouched after rejected open/save");
  void folder;
});
