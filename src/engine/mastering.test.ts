import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import * as Tone from "tone";
import { defaultMaster, readWords, masterParts, type MasterSettings } from "../../shared/mastering";
import { executeTool, resetMasterToolRateLimitForTest, toolDefinitions } from "../agent/tools";
import { mastering } from "../lib/mastering";
import { AudioEngine, engine, type SongFile } from "./engine";

const ctx = { setVisuals() {}, getVisuals: () => "", setView() {}, saveSong: () => "", listSongs: () => [], loadSong: async () => "" };
const track = (id: string, instrument: string) => ({ id, name: id, instrument, volume: -8, pan: 0, pattern: { subdivision: "4n", notes: [{ hit: true }, { rest: true }] } });
const song = (over: object = {}): SongFile => ({
  version: 3, timestamp: 0, bpm: 120, timeSignature: [4, 4], key: "C", scale: "minor", sections: [], arrangement: [], customPatches: [],
  tracks: [track("beat", "kick"), track("low", "bass-juno-house")], ...over,
}) as unknown as SongFile;
/** The real import and export, without the sound card a test machine does not have. */
function silence(eng: AudioEngine): AudioEngine {
  const quiet = { value: 0, rampTo() {} };
  return Object.assign(eng, {
    init: async () => {}, setMasterFx() {},
    addTrack(config: { id: string; pattern: { notes: unknown[] } }) {
      (eng.tracks as unknown as Map<string, unknown>).set(config.id, {
        config, current: config.pattern, seed: config.pattern.notes, muted: false, solo: false, rules: [], fxSlots: [], effects: [],
        synth: { dispose() {} }, loop: { stop() {}, dispose() {} }, panner: { pan: quiet, dispose() {} }, channel: { volume: quiet, dispose() {} }, meter: { dispose() {} },
      });
    },
  });
}
const ASK = "quiet the bass and the drums need to snap really bright";

const context = Tone.getContext();
before(() => {
  const transport = { bpm: { value: 120, rampTo() {}, cancelScheduledValues() {}, setValueAtTime() {} }, timeSignature: [4, 4], stop() {}, position: 0 };
  Tone.setContext({ transport, state: "running" } as unknown as Tone.BaseContext);
});
after(() => { Tone.setContext(context); });

describe("mastering settings in a song", () => {
  test("are saved, restored, cleaned and forgotten with the song", async () => {
    const eng = silence(new AudioEngine());
    await eng.importSong(song());
    assert.equal("mastering" in eng.exportSong(), false, "songs without a master are saved as before");
    const { settings } = readWords(ASK, defaultMaster(), masterParts(song(), []));
    eng.mastering = settings;
    const again = silence(new AudioEngine());
    await again.importSong(JSON.parse(JSON.stringify(eng.exportSong())) as SongFile);
    assert.deepEqual(again.exportSong().mastering, settings);
    await again.importSong(song({ mastering: { lufs: 40, width: "wide", parts: "all" } }));
    assert.equal(again.mastering?.lufs, -8, "values from a file stay inside their limits");
    assert.deepEqual(again.mastering?.parts, []);
    await again.importSong(song());
    assert.equal(again.mastering, null);
  });
});

describe("the app, its agent tools and the CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-master-parity-"));
  const file = join(dir, "song.omnisynth");
  const cli = (...args: string[]) => JSON.parse(execFileSync("node", ["cli/omnisynth.mjs", "master", file, "--plan", "--json", ...args], { encoding: "utf8" })) as { settings: MasterSettings; plan: string[] };
  const sent: MasterSettings[] = [];
  const shell = globalThis as unknown as { window?: { omnisynth?: unknown } };
  const had = shell.window;
  const own = { init: engine.init, setMasterFx: engine.setMasterFx, addTrack: engine.addTrack };
  before(async () => {
    silence(engine);
    await engine.importSong(song());
    writeFileSync(file, JSON.stringify(engine.exportSong()));
    shell.window = Object.assign(had ?? {}, { omnisynth: { files: { masterSong: async (request: { settings: MasterSettings }) => {
      sent.push(request.settings);
      return { url: "x", report: { lufs: -14, truePeakDb: -1, changes: [], warnings: [], details: [] } };
    }, cancelMaster: async () => undefined } } });
  });
  beforeEach(() => {
    resetMasterToolRateLimitForTest();
  });
  after(() => {
    resetMasterToolRateLimitForTest();
    if (had) delete had.omnisynth; else delete shell.window;
    engine.clear();
    Object.assign(engine, own);
    rmSync(dir, { recursive: true, force: true });
  });

  test("turn the same request into the same settings and the same plan", async () => {
    const answer = await executeTool("master_song", { request: ASK }, ctx);
    assert.doesNotMatch(answer, /^Error/);
    const fromCli = cli("--prompt", ASK);
    assert.deepEqual(sent.at(-1), fromCli.settings);
    assert.deepEqual(mastering.status().plan, fromCli.plan);
    assert.ok(fromCli.settings.parts.length === 2);
  });

  test("accept the same exact settings", async () => {
    const settings = JSON.stringify({ lufs: -11, high: 2, parts: [{ part: "drums", punch: 0.5 }] });
    assert.doesNotMatch(await executeTool("master_song", { settings }, ctx), /^Error/);
    assert.deepEqual(sent.at(-1), cli("--settings", settings).settings);
  });

  test("explain what they could not read, and start nothing", async () => {
    const before = sent.length;
    assert.match(await executeTool("master_song", { request: "purple monkeys" }, ctx), /^Error: I couldn/);
    assert.throws(() => cli("--prompt", "purple monkeys"));
    assert.match(await executeTool("master_song", { settings: "[1]" }, ctx), /^Error: settings must be/);
    assert.match(await executeTool("master_song", { request: 7 }, ctx), /^Error: request must be text/);
    assert.equal(sent.length, before);
  });

  test("an agent hears when a quick master is already done", async () => {
    assert.match(await executeTool("master_song", {}, ctx), /^Mastered\. .*"upToDate":true/);
  });

  test("a cancelled master that fails late says nothing", async () => {
    const files = (globalThis as unknown as { window: { omnisynth: { files: Record<string, unknown> } } }).window.omnisynth.files;
    const real = files.masterSong;
    let fail = (_: Error) => {};
    files.masterSong = () => new Promise((_, reject) => { fail = reject; });
    try {
      const old = mastering.start({ settings: {} });
      while (mastering.state().phase !== "rendering") await Promise.resolve();
      await new Promise((done) => setTimeout(done, 20));
      mastering.cancel();
      files.masterSong = real;
      await mastering.start({ settings: {} });
      fail(new Error("too late"));
      await old;
      assert.equal(mastering.state().phase, "ready");
      assert.equal(mastering.state().message, "");
    } finally { files.masterSong = real; }
  });

  test("offer mastering to agents", () => {
    const names = toolDefinitions().map((tool) => tool.function.name);
    assert.ok(names.includes("master_song") && names.includes("mastering_status"));
  });
});
