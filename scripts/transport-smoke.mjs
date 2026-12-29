// Drives the transport buttons, the ruler and the matching tools, and checks when each note is really scheduled.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright-core";
import { openStudio } from "./open-studio.mjs";

const out = process.argv[2] || ".tmp/transport-qa";
mkdirSync(out, { recursive: true });
const home = mkdtempSync(join(tmpdir(), "omnisynth-transport-"));
const app = await electron.launch({
  args: ["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "."],
  env: { HOME: home, PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, SHELL: "/bin/sh", OMNISYNTH_QA_USER_DATA_DIR: join(home, "profile") },
});
try {
  const page = await app.firstWindow();
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await openStudio(page);
  await page.waitForFunction(() => window.__omnisynth);
  const t = (id) => page.getByTestId(id);
  const tool = (name, args = {}) => page.evaluate(([n, a]) => window.__omnisynth.tools(n, a), [name, args]);
  const look = () => page.evaluate(() => {
    const { engine } = window.__omnisynth, { bar, offset } = engine.place();
    return { bar: bar + 1, offset, playing: engine.isPlaying, loop: engine.getState().loop };
  });
  const until = (check, arg) => page.waitForFunction(check, arg, { timeout: 20000 });

  // Two sections with different meters, tempos and patterns; every step says where it belongs.
  await tool("set_bpm", { bpm: 240 });
  await page.evaluate(() => {
    const { engine } = window.__omnisynth;
    const steps = (n) => Array.from({ length: n }, (_, i) => ({ note: i % 2 ? "C3" : "G3", duration: "32n", velocity: 0.4 }));
    engine.addTrack({ id: "fine", name: "Fine", instrument: "synth", volume: -12, pattern: { subdivision: "16n", notes: steps(16) } });
    engine.addTrack({ id: "coarse", name: "Coarse", instrument: "synth", volume: -12, pattern: { subdivision: "8n", notes: steps(8) } });
    engine.createSection("a", "Verse", 4);
    engine.createSection("b", "Drop", 3, { timeSignature: [7, 8], bpm: 200 });
    engine.setArrangement(["a", "b", "a"]);
    window.__notes = [];
    for (const [id, track] of engine.tracks) {
      const play = track.synth.triggerAttackRelease.bind(track.synth);
      track.synth.triggerAttackRelease = (note, length, time, velocity) => {
        window.__notes.push({ id, time: time - engine.startedAt, step: track.stepIndex - 1, section: engine.getCurrentSection().id });
        return play(note, length, time, velocity);
      };
    }
  });
  /** Play from the playhead for a while and return what was scheduled. */
  const listen = async (seconds) => {
    await page.evaluate(() => { window.__notes.length = 0; });
    await t("play").click();
    await page.waitForTimeout(seconds * 1000);
    await t("play").click();
    return page.evaluate(() => [...window.__notes]);
  };
  const near = (a, b, why) => assert.ok(Math.abs(a - b) < 0.012, `${why}: ${a} is not ${b}`);
  /** Each part plays consecutive steps of the loop, on time, going round without a gap. */
  const checkLoop = (notes, { from, steps, seconds, enter = 0 }) => {
    for (const id of ["fine", "coarse"]) {
      const size = id === "fine" ? 1 : 2, count = steps / size, first = Math.ceil(enter / size);
      const mine = notes.filter((note) => note.id === id);
      assert.ok(mine.length > count * 1.5, `${id} goes round (${mine.length} notes)`);
      mine.forEach((note, i) => {
        assert.equal(note.step, from / size + ((first + i) % count), `${id} note ${i} is the right step`);
        near(note.time, ((first + i) * size - enter) * (seconds / steps), `${id} note ${i} is on time`);
      });
    }
  };

  // --- Seeking ---
  assert.deepEqual(await look(), { bar: 1, offset: 0, playing: false, loop: null });
  for (let i = 0; i < 3; i++) await t("forward-bar").click();
  assert.equal((await look()).bar, 4);
  await t("back-bar").click();
  assert.equal((await look()).bar, 3);
  await until(() => document.querySelector('[data-testid="position"] strong').textContent === "3.1");
  await page.keyboard.press("Enter");
  assert.equal((await look()).bar, 1);
  assert.match(await tool("seek", { bar: 5, beat: 2 }), /bar 5\.2 of 11/);
  assert.match(await tool("seek", { by_bars: -1 }), /bar 4\.1/);
  for (const bad of [{}, { bar: 0 }, { bar: 12 }, { bar: 1, beat: 6 }, { by_bars: 1.5 }, { bar: 1, by_bars: 1 }]) assert.match(await tool("seek", bad), /^Error/, JSON.stringify(bad));
  const ruler = await t("ruler").boundingBox();
  // Bars 1-4 are four beats each, 5-7 three and a half, 8-11 four again: 42.5 beats.
  const at = (beat) => ruler.x + (ruler.width * beat) / 42.5;
  const y = ruler.y + ruler.height / 2;
  await page.mouse.click(at(21), y);
  assert.equal((await look()).bar, 6);

  // --- Loop in the 7/8 section, whose length is not a whole number of beats ---
  await page.mouse.move(at(17), y);
  await page.mouse.down();
  await page.mouse.move(at(18), y, { steps: 4 });
  await page.mouse.up();
  assert.deepEqual((await look()).loop, { start: 4, end: 5, on: true });
  await tool("set_metronome", { on: true });
  checkLoop(await listen(3.2), { from: 0, steps: 14, seconds: 3.5 * 60 / 200 });
  assert.equal((await look()).bar, 5);
  // --- Loop across the change of section, meter and tempo ---
  assert.match(await tool("set_loop", { on: true, start_bar: 4, end_bar: 5 }), /bars 4 to 5/);
  await t("to-start").click();
  assert.equal((await look()).bar, 4);
  const across = await listen(5);
  const starts = across.filter((note) => note.id === "fine" && note.section === "a" && note.step === 48).map((note) => note.time);
  assert.ok(starts.length >= 3, "goes back to bar 4");
  starts.forEach((time, i) => near(time, i * (4 * 60 / 240 + 3.5 * 60 / 200), "bar 4 returns on time"));
  // --- Outside the loop, Play goes to it ---
  await tool("set_loop", { on: true, start_bar: 2, end_bar: 3 });
  assert.equal((await look()).loop.start, 1);
  checkLoop(await listen(3.4), { from: 16, steps: 32, seconds: 2 });
  for (const bad of [{ on: true, start_bar: 3, end_bar: 2 }, { on: true, start_bar: 1, end_bar: 99 }, { start_bar: 1 }]) assert.match(await tool("set_loop", bad).catch((error) => `Error: ${error.message}`), /Error/);

  // --- Pause and carry on ---
  await t("stop").click();
  assert.deepEqual([(await look()).bar, (await look()).offset], [2, 0]);
  await t("loop").click();
  assert.equal((await look()).loop.on, false);
  await page.keyboard.press("Enter");
  await t("play").click();
  await until(() => window.__omnisynth.engine.place().bar === 1 && window.__omnisynth.engine.place().offset > 2.3);
  await page.screenshot({ path: join(out, "playing.png") });
  await page.keyboard.press("Space");
  const paused = await look();
  assert.equal(paused.playing, false);
  assert.equal(paused.bar, 2);
  assert.ok(paused.offset > 2);
  const sixteenth = Math.floor(paused.offset * 4 + 1e-6);
  const resumed = await listen(1.2);
  assert.equal(resumed.find((note) => note.id === "fine").step, 16 + sixteenth, "carries on where it paused");
  assert.equal(resumed.find((note) => note.id === "coarse").step, 8 + Math.ceil(sixteenth / 2), "every part agrees");
  near(resumed.find((note) => note.id === "coarse").time, sixteenth % 2 ? 0.0625 : 0, "and is on time");
  // The section still changes exactly on its bar line after resuming in the middle of a bar.
  await tool("seek", { bar: 4, beat: 3.5 });
  const change = (await listen(1)).find((note) => note.section === "b");
  assert.equal(change.step, 0);
  near(change.time, 1.5 * 60 / 240, "the next section starts on its bar line");

  // Back goes to this bar's line first.
  await tool("seek", { bar: 3, beat: 1.25 });
  await t("back-bar").click();
  assert.deepEqual([(await look()).bar, (await look()).offset], [3, 0]);
  // The song can change under a paused playhead: it stays as close as it can, and the bars still count.
  await tool("seek", { bar: 4, beat: 4.5 });
  await tool("update_section", { id: "a", bars: 3, beats: 3, unit: 4 });
  const shrunk = await listen(1.6);
  assert.equal(shrunk.find((note) => note.id === "fine").step, 24, "starts at the last bar that is left");
  const next = shrunk.find((note) => note.section === "b" && note.step === 0);
  near(next.time, 3 * 60 / 240, "and the next section still starts on its bar line");
  await tool("update_section", { id: "a", bars: 4, beats: 4, unit: 4 });

  // --- The part that counts the bars may have longer steps than the others ---
  await page.evaluate(() => {
    const { engine } = window.__omnisynth, fine = engine.tracks.get("fine");
    engine.tracks.delete("fine");
    engine.tracks.set("fine", fine);
  });
  await tool("seek", { bar: 4 });
  const swapped = await listen(2.2);
  for (const [id, steps, first] of [["fine", 16, 48], ["coarse", 8, 24]]) {
    const mine = swapped.filter((note) => note.id === id);
    assert.ok(mine.length > steps * 1.5, `${id} reaches the next section`);
    mine.forEach((note, i) => {
      const inside = i < steps;
      assert.deepEqual([note.section, note.step], inside ? ["a", first + i] : ["b", i - steps], `${id} note ${i} is in its own section`);
      near(note.time, inside ? i / steps : 1 + (i - steps) * (240 / 200 / steps), `${id} note ${i} is on time`);
    });
  }
  // Back to the first order for the checks below.
  await page.evaluate(() => {
    const { engine } = window.__omnisynth, coarse = engine.tracks.get("coarse");
    engine.tracks.delete("coarse");
    engine.tracks.set("coarse", coarse);
  });

  // --- Undo keeps the playhead; moving it while playing does not stop the song ---
  await tool("seek", { bar: 6 });
  await tool("mute_track", { id: "fine", muted: true });
  await t("undo").click();
  await until(() => !window.__omnisynth.engine.getState().tracks[0].muted);
  assert.equal((await look()).bar, 6);
  await tool("play");
  await tool("seek", { bar: 9 });
  await page.waitForTimeout(300);
  assert.deepEqual([(await look()).bar, (await look()).playing], [9, true]);
  assert.match(await tool("pause"), /Paused at bar 9/);
  assert.match(await tool("stop"), /Stopped/);
  assert.equal((await look()).bar, 1);

  // --- Duplicate, master volume and tap tempo ---
  const label = await tool("duplicate_track", { id: "fine" });
  assert.match(label, /fine-copy/);
  const song = JSON.parse(await tool("get_project"));
  assert.deepEqual(song.tracks.map((track) => track.id), ["fine", "fine-copy", "coarse"]);
  assert.deepEqual(song.sections[1].trackPatterns["fine-copy"], song.sections[1].trackPatterns.fine);
  assert.equal(song.masterVolume, undefined);
  await t("undo").click();
  await until(() => window.__omnisynth.engine.tracks.size === 2);
  assert.match(await tool("set_master_volume", { db: -6 }), /-6\.0 dB/);
  await until(() => document.querySelector('[data-testid="master-volume"]').value === "-6");
  await t("master-volume").fill("-12");
  const quiet = JSON.parse(await tool("get_project"));
  assert.equal(quiet.masterVolume, -12);
  const reopened = await page.evaluate(async (project) => { const { engine } = window.__omnisynth; engine.clear(); const empty = engine.masterVolume(); await engine.importSong(project); return [empty, engine.masterVolume(), engine.master.gain.value]; }, quiet);
  assert.deepEqual(reopened.slice(0, 2), [0, -12]);
  near(reopened[2], 0.8 * 10 ** (-12 / 20), "the fader is applied");
  await page.evaluate(async () => { const key = () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true })); for (let i = 0; i < 6; i++) { key(); await new Promise((done) => setTimeout(done, 500)); } });
  const tapped = Number(await t("bpm").inputValue());
  assert.ok(tapped > 110 && tapped < 125, `tapped about 120, got ${tapped}`);

  // --- Record from the transport, starting at the playhead ---
  await tool("set_bpm", { bpm: 200 });
  await tool("seek", { bar: 3 });
  await t("record-take").click();
  await until(() => window.__omnisynth.engine.deck.position() > 12);
  await assert.rejects(() => page.evaluate(() => window.__omnisynth.engine.locate(0)), /Stop recording/);
  await t("record-take").click();
  await until(() => window.__omnisynth.engine.deck.tracks[0]?.clips.length === 1);
  assert.ok(Math.abs(await page.evaluate(() => window.__omnisynth.engine.deck.tracks[0].clips[0].start) - 8) < 0.3, "the take starts at bar 3");
  assert.equal((await look()).bar, 3, "ready to hear the take");

  // An exported voice follows the master fader as the rest of the mix does.
  const [loud, soft] = await page.evaluate(async () => {
    const { engine } = window.__omnisynth, id = engine.deck.tracks[0].id;
    const peak = async (db) => { engine.setMasterVolume(db); return (await engine.deck.render(id, 5, 48000)).left.reduce((top, value) => Math.max(top, Math.abs(value)), 0); };
    return [await peak(0), await peak(-12)];
  });
  assert.ok(loud > 100, "the take has sound");
  assert.ok(Math.abs(20 * Math.log10(soft / loud) + 12) < 0.2, `voice follows the fader (${loud}, ${soft})`);

  for (const width of [1440, 980]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size, 900), width);
    await page.waitForTimeout(400);
    const clipped = await page.evaluate(() => [...document.querySelectorAll(".transport button, .transport input, .position")].filter((item) => item.offsetParent).map((item) => [item.getAttribute("aria-label"), item.getBoundingClientRect()]).filter(([, box], i, all) => box.right > innerWidth + 1 || all.some(([, other], j) => j > i && box.right - other.left > 2 && other.right - box.left > 2)).map(([name]) => name));
    await page.screenshot({ path: join(out, `studio-${width}.png`) });
    assert.deepEqual(clipped, [], `nothing overlaps at ${width}`);
  }
  // Strudel has no playhead: only Play is offered, and the tools say why.
  await tool("select_music_engine", { engine: "strudel" });
  await t("to-start").waitFor({ state: "hidden" });
  for (const [name, args] of [["pause", {}], ["seek", { bar: 2 }], ["set_loop", { on: true }]]) assert.match(await tool(name, args), /^Error: .*Tone songs/);
  assert.deepEqual(problems, []);
  console.log("PASS transport: seek, loop, pause, record, duplicate, master volume and tap tempo");
} catch (error) {
  await app.windows()[0]?.screenshot({ path: join(out, "failure.png") }).catch(() => {});
  throw error;
} finally { await app.close(); }
