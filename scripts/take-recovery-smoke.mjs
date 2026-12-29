// Quits and kills the real app in the middle of a recording and checks that the take is back afterwards.
// Needs `bun run build`. Usage: node scripts/take-recovery-smoke.mjs [output folder]
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright-core";
import { openMenu, openStudio } from "./open-studio.mjs";

const out = process.argv[2] || ".tmp/take-recovery-qa";
mkdirSync(out, { recursive: true });
const home = mkdtempSync(join(tmpdir(), "omnisynth-take-")), profile = join(home, "profile"), folder = join(profile, "Projects");
const env = { HOME: home, PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, SHELL: "/bin/sh", OMNISYNTH_QA_USER_DATA_DIR: profile };
const problems = [];
let app, page;
async function launch() {
  rmSync(join(profile, "secrets.json"), { force: true });
  app = await electron.launch({ args: ["--no-sandbox", "--use-fake-device-for-media-stream", "."], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => { if (!/webgl/i.test(error.message)) problems.push(error.message); }); // No graphics card in CI.
  page.on("dialog", (dialog) => void dialog.accept());
  await page.waitForFunction(() => window.__omnisynth);
}
async function kill() {
  const gone = new Promise((resolve) => app.process().once("exit", resolve));
  app.process().kill("SIGKILL");
  await gone;
}
/** Record the song's own output, so a take that comes back can be compared with the beat. */
const record = async (track, until) => {
  await page.evaluate(async (track) => {
    for (const name of ["outputLatency", "baseLatency"]) Object.defineProperty(AudioContext.prototype, name, { configurable: true, get: () => 0 });
    const { engine, tools } = window.__omnisynth;
    navigator.mediaDevices.getUserMedia = async () => {
      const tap = engine.master.context.createMediaStreamDestination();
      engine.master.connect(tap);
      return tap.stream;
    };
    for (const id of engine.tracks.keys()) if (id !== "kick") engine.setMute(id, true);
    if (!engine.deck.tracks.some((item) => item.id === track)) await tools("add_audio_track", { name: "Voice", id: track });
    await engine.deck.record(track, { countIn: 1 });
  }, track);
  await page.waitForFunction((until) => window.__omnisynth.engine.deck.position() > until, until);
  return page.evaluate(() => window.__omnisynth.engine.deck.position());
};
const stored = () => page.evaluate(() => new Promise((resolve) => {
  const request = indexedDB.open("omnisynth-unfinished");
  request.onsuccess = () => {
    const tx = request.result.transaction(["passes", "pieces"]), passes = tx.objectStore("passes").count(), pieces = tx.objectStore("pieces").count();
    tx.oncomplete = () => { request.result.close(); resolve([passes.result, pieces.result]); };
  };
}));
/** How far each kick in the take is from its beat, and how many beats of the song the take covers. */
const inspect = async (track, count = 1) => {
  await page.waitForFunction(([track, count]) => { const { deck } = window.__omnisynth.engine; const clips = deck.tracks.find((item) => item.id === track)?.clips; return clips?.length === count && clips.every((clip) => deck.waveform(clip, 4)); }, [track, count]);
  return page.evaluate((track) => {
    const { engine } = window.__omnisynth, clip = engine.deck.tracks.find((item) => item.id === track).clips.at(-1);
    const { buffer } = engine.deck.takes.get(clip.take), data = buffer.getChannelData(0), rate = buffer.sampleRate, beat = 60 / engine.bpm;
    const top = data.reduce((most, value) => Math.max(most, Math.abs(value)), 0), errors = [];
    for (let n = 1; n < Math.floor(clip.duration / beat); n++) {
      const expected = clip.offset + n * beat;
      for (let i = Math.floor((expected - 0.06) * rate); i < (expected + 0.1) * rate; i++) if (Math.abs(data[i]) > top * 0.2) { errors.push(Math.round((i / rate - expected) * 1000)); break; }
    }
    return { start: clip.start, beats: Math.round(clip.duration / beat * 100) / 100, seconds: clip.duration, beat, errors };
  }, track);
};
const check = (what, take, sang, lost) => {
  const missing = Math.round((sang - take.beats) * take.beat * 100) / 100;
  console.log(`${what}: ${take.seconds.toFixed(2)} s came back, ${missing} s missing, kicks off by ${take.errors} ms`);
  assert.ok(missing < lost, `${what} lost ${missing} s`);
  assert.ok(take.errors.length >= 3 && take.errors.every((ms) => Math.abs(ms) < 35), `${what}: the take is on the beat`);
};

try {
  await launch();
  await page.getByTestId("mood-dance").click();
  await page.getByTestId("part-kick").waitFor();
  await openStudio(page);

  let sang = await record("quit", 7);
  await app.close();
  await launch();
  check("quit", await inspect("quit"), sang, 0.4);
  await page.getByTestId("toast").getByText("cut short").waitFor();
  await openStudio(page);
  await page.screenshot({ path: join(out, "recovered.png") });
  await page.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.dataset.state === "saved");
  const [file] = readdirSync(folder).filter((name) => name.endsWith(".omnisynth"));
  assert.equal(JSON.parse(readFileSync(join(folder, file), "utf8")).audioTracks[0].clips.length, 1, "the song's file has the take");
  await page.waitForTimeout(300);
  assert.deepEqual(await stored(), [0, 0], "nothing is stored twice");

  // Undo takes it out for good.
  await page.getByTestId("undo").click();
  await page.waitForFunction(() => window.__omnisynth.engine.deck.tracks[0].clips.length === 0);
  await page.waitForTimeout(900);
  assert.equal(await page.evaluate(() => window.__omnisynth.engine.deck.tracks[0].clips.length), 0);
  await page.getByTestId("redo").click();
  await inspect("quit");

  sang = await record("crash", 7);
  await kill();
  await launch();
  check("crash", await inspect("crash"), sang, 1.6);

  // Reopened on another song: the take waits for its own.
  sang = await record("other", 7);
  await kill();
  await launch();
  await inspect("other");
  await openStudio(page);
  await record("switched", 5);
  await openMenu(page, "project-menu");
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.waitForFunction(() => window.__omnisynth.engine.tracks.size === 0);
  await page.waitForTimeout(800);
  assert.equal(await page.evaluate(() => window.__omnisynth.engine.deck.tracks.length), 0, "a take never lands in another song");
  assert.equal((await stored())[0], 1);
  await openMenu(page, "project-menu");
  await page.getByRole("button", { name: "Open…", exact: true }).click();
  await page.getByTestId("project-files").locator("li button").first().click();
  await inspect("switched");

  // What storing the pieces costs the thread that also schedules notes.
  const cost = await page.evaluate(async () => {
    const { deck } = window.__omnisynth.engine, original = deck.keepPieces.bind(deck), times = [];
    deck.keepPieces = (pass) => { const started = performance.now(); original(pass); times.push(performance.now() - started); };
    await deck.record("switched", { countIn: 0 });
    await new Promise((resolve) => setTimeout(resolve, 5500));
    const worst = Math.max(...times);
    window.__omnisynth.engine.stop();
    return { pieces: times.length, worst: Math.round(worst * 100) / 100 };
  });
  console.log(`storing a second of sound takes at most ${cost.worst} ms, over ${cost.pieces} pieces`);
  assert.deepEqual(problems, []);
  console.log("PASS a take cut short by quitting, a crash or another song comes back on the beat");
} catch (error) {
  await page?.screenshot({ path: join(out, "failure.png") }).catch(() => {});
  console.error({ problems });
  throw error;
} finally { await app?.close().catch(() => {}); }
