import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { Attachment, ChatRequest, ChatResponse } from "../../shared/ipc";
import { compactState, executeTool, toolDefinitions } from "../agent/tools";
import { orchestrateToolsForSession } from "../agent/orchestrate";
import { engine } from "../engine/engine";
import { store } from "../stores/app";
import { conversation } from "./conversation";
import { projectHistory } from "./history";
import { runGenerate } from "./run";
import { exportProject, toolContext } from "./songs";
import { autoTitle, cleanTitle, TITLE_NOTE, titleSong } from "./song-title";

const g = globalThis as unknown as { window?: unknown; document?: unknown };
const saved = { window: g.window, document: g.document, init: engine.init, settings: { ...store.settings }, mode: store.mode(), conversation: { ...conversation } };
const notes: Attachment = { id: "n", name: "idea.txt", kind: "text", mime: "text/plain", size: 4, data: "", text: "idea" } as Attachment;
const briefJson = (title: string) => JSON.stringify({
  title, mood: ["hazy"], genre: ["prog"], references: [], bpm: 92.5, key: "B", scale: "minor", energy_curve: "rise",
  sound_palette: ["organ"], rhythm: "boom bap", visual_palette: ["red"], visual_motion: "slow", notes: "none",
});
let requests: ChatRequest[] = [];
let briefTitle = "";
let beforeBrief = () => {};
let toolTitle: Record<string, unknown> | undefined;
let musicTool = false;

beforeEach(() => {
  requests = [];
  briefTitle = "Laminate Cathedral";
  beforeBrief = () => {};
  toolTitle = undefined;
  musicTool = false;
  engine.init = async () => {};
  Object.assign(conversation, { begin: async () => {}, finish: async () => {}, context: async () => [], messages: () => {}, event: () => {} });
  const say = (message: unknown) => ({ message }) as ChatResponse;
  const call = (name: string, args: unknown) => say({ role: "assistant", content: null, tool_calls: [{ id: `c${requests.length}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
  g.window = { omnisynth: {
    providers: { detect: async () => [{ id: "custom", label: "custom", baseUrl: "", authenticated: true }] },
    ditto: { credits: async () => null },
    inference: { cancel: async () => {}, chat: async (request: ChatRequest) => {
      requests.push(request);
      if (!request.tools) { beforeBrief(); return say({ role: "assistant", content: briefJson(briefTitle) }); }
      if (toolTitle && request.messages.at(-1)?.role !== "tool") return call("set_song_title", toolTitle);
      if (musicTool && request.messages.at(-1)?.role !== "tool") return call("add_track", { id: "title-qa", name: "Kick", instrument: "synth", subdivision: "16n", notes: '["C3",null]' });
      return call("done", { summary: "Done." });
    } },
  } };
  store.setMode("studio");
  store.updateSettings({ autoProvider: false, orchestrateProvider: "custom", perceiveProvider: "custom", orchestrateModel: "m", perceiveModel: "m", skipPerceive: false });
  store.setSongName("Untitled", false);
  projectHistory.clear();
});
afterEach(() => {
  g.window = saved.window;
  g.document = saved.document;
  engine.init = saved.init;
  Object.assign(conversation, saved.conversation);
  store.setBrief(null);
  store.setSongName("Untitled", false);
  store.updateSettings(saved.settings);
  store.setMode(saved.mode);
  store.setProviders([]);
  projectHistory.clear();
});

const generate = async (prompt: string, attachments: Attachment[] = [], external = false) => {
  store.setAttachments(external ? [] : attachments);
  if (!external) store.setPrompt(prompt);
  const result = await runGenerate(external ? { prompt, attachments } : undefined);
  assert.equal(result.status, "complete", result.summary);
};
const asked = () => JSON.stringify(requests.filter((request) => request.tools)[0].messages[0]).includes(TITLE_NOTE.slice(0, 40));

test("the brief titles an untitled song, and undo takes the title back", async () => {
  await generate("a vibey prog track", [notes]);
  assert.equal(store.songName(), "Laminate Cathedral");
  assert.equal(asked(), false, "a titled song needs no second title");
  await projectHistory.undo();
  assert.equal(store.songName(), "Untitled");
});

test("`omnisynth generate` titles the song from its brief too", async () => {
  await generate("a vibey prog track", [notes], true);
  assert.equal(store.songName(), "Laminate Cathedral");
});

test("a later brief keeps the title the artist typed, even during the run", async () => {
  store.setSongName("My Song");
  await generate("again", [notes]);
  assert.equal(store.songName(), "My Song");
  store.setSongName("Untitled");
  beforeBrief = () => store.setSongName("Typed Meanwhile");
  await generate("again", [notes]);
  assert.equal(store.songName(), "Typed Meanwhile");
});

test("a text prompt has no brief, so the producer is asked for a title", async () => {
  toolTitle = { title: "Glass Harbor" };
  await generate("a slow track");
  assert.equal(asked(), true);
  assert.equal(store.songName(), "Glass Harbor");
  requests = [];
  toolTitle = { title: "Something Else" };
  await generate("make it faster");
  assert.equal(asked(), false);
  assert.equal(store.songName(), "Glass Harbor");
});

test("a voice prompt sent straight to the producer still gets the producer's title", async () => {
  store.updateSettings({ orchestrateModel: "google/gemini-4-neon" });
  toolTitle = { title: "Laminate Cathedral" };
  await generate("", [{ id: "v", name: "Voice prompt.wav", kind: "audio", mime: "audio/wav", size: 4, data: "AAAA" }]);
  assert.equal(requests.some((request) => !request.tools), false, "no brief is written");
  assert.equal(asked(), true);
  assert.equal(store.songName(), "Laminate Cathedral");
});

test("music the producer left untitled is named after the prompt until a real title arrives", async () => {
  // There is no audio context here; the tool only has to succeed.
  const addTrack = engine.addTrack;
  engine.addTrack = ((track: { id: string; instrument: string }) => ({ ...track, stepCount: 2, pattern: { subdivision: "16n" }, fx: [] })) as never;
  musicTool = true;
  try { await generate("make me a slow track"); } finally { engine.addTrack = addTrack; }
  assert.equal(store.songName(), "A slow track");
  assert.equal(store.needsTitle(), true);
  toolTitle = { title: "Glass Harbor" };
  musicTool = false;
  await generate("make it faster");
  assert.equal(store.songName(), "Glass Harbor");
});

test("a question leaves the song untitled", async () => {
  await generate("what is reverb?");
  assert.equal(store.songName(), "Untitled");
});

test("a placeholder made from the prompt gives way to a title, but not once the artist keeps it", async () => {
  store.setSongName("A chill beat", true, true);
  assert.equal(autoTitle("Rain Ledger"), true);
  assert.equal(autoTitle("Second Title"), false);
  await projectHistory.undo();
  assert.equal(store.songName(), "A chill beat");
  assert.equal(store.needsTitle(), true, "undo restores a placeholder, not a chosen title");
  await projectHistory.redo();
  assert.equal(store.needsTitle(), false);
  store.setSongName("A chill beat", true, true);
  store.setSongName("A chill beat");
  assert.equal(autoTitle("Rain Ledger"), false);
});

test("a title does not land in the field while the artist is typing there", () => {
  g.document = { activeElement: { classList: { contains: (name: string) => name === "song-name" } } };
  assert.equal(autoTitle("Rain Ledger"), false);
  assert.match(titleSong({ title: "Rain Ledger", replace: true }), /artist is naming the song/);
  assert.equal(store.songName(), "Untitled");
});

test("set_song_title is the same action for the producer and the CLI, and round-trips in the project", async () => {
  for (const tools of [toolDefinitions(), orchestrateToolsForSession(false)]) assert.ok(tools.some((tool) => tool.function.name === "set_song_title"));
  const title = (args: Record<string, unknown>) => executeTool("set_song_title", args, toolContext);
  assert.match(await title({}), /^Error:/);
  assert.equal(await title({ title: "Glass Harbor" }), 'Song titled "Glass Harbor".');
  assert.match(await title({ title: "Other" }), /^Error: the song is already titled "Glass Harbor"/);
  assert.equal(compactState(engine.getState()).title, "Glass Harbor");
  await title({ title: "Other", replace: true });
  assert.equal(exportProject(store.songName()).name, "Other");
});

test("model titles become one plain line", () => {
  assert.equal(cleanTitle(' "Laminate\n Cathedral" '), "Laminate Cathedral");
  assert.equal(cleanTitle('"Laminate Cathedral'), "Laminate Cathedral");
  for (const wrapped of ["**Glass Harbor**", '**"Glass Harbor"**', '"**Glass Harbor**"', "“Glass Harbor”"]) assert.equal(cleanTitle(wrapped), "Glass Harbor");
  for (const kept of ["“A” and “B”", '"A" and "B"', "‘Til Dawn", "Rain_"]) assert.equal(cleanTitle(kept), kept);
  assert.equal(cleanTitle("abc\u202edef"), "abcdef");
  assert.equal(cleanTitle("x".repeat(200)).length, 80);
  assert.ok(cleanTitle("**".repeat(50_000) + "x" + "**".repeat(50_000)).length <= 80);
  assert.equal(cleanTitle('""Laminate'), "Laminate");
  for (const empty of ["Untitled", " untitled ", "", null, 4]) assert.equal(cleanTitle(empty), "");
});

test("a low Ditto balance picks the cheap model to listen to the finished mix", async () => {
  const app = (g.window as { omnisynth: Record<string, unknown> }).omnisynth;
  app.providers = { detect: async () => ["custom", "ditto"].map((id) => ({ id, label: id, baseUrl: "", authenticated: true })), models: async () => [] };
  app.ditto = { credits: async () => ({ balance: 0.5 }) };
  app.files = { checkMix: async () => ({ notes: "notes", issues: 0, lufs: -15, clip: "AAAA" }) };
  store.updateSettings({ perceiveProvider: "ditto", perceiveModel: "", budget: "lavish" });
  musicTool = true;
  const { addTrack, exportSong } = engine;
  const pattern = { notes: [{ note: "C3" }], subdivision: "16n" };
  engine.addTrack = ((config: { id: string }) => {
    engine.tracks.set(config.id, { config: { ...config, pattern } } as never);
    engine.exportSong = () => ({ version: 3, name: "x", bpm: 120, timeSignature: [4, 4], tracks: [{ id: config.id, name: "Kick", pattern }], sections: [], arrangement: [] }) as never;
    return { ...config, pattern, stepCount: 1, fx: [] };
  }) as never;
  try {
    await generate("a slow track");
    assert.deepEqual(requests.filter((request) => request.provider === "ditto").map((request) => request.model), ["google/gemini-3.5-flash-lite"]);
  } finally { Object.assign(engine, { addTrack, exportSong }); engine.tracks.delete("title-qa"); }
});
