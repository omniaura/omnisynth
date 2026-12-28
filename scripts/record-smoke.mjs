// Records the song's own output through a stand-in microphone and checks that takes land on the beat.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright-core";

const out = process.argv[2] || ".tmp/record-qa";
mkdirSync(out, { recursive: true });
const home = mkdtempSync(join(tmpdir(), "omnisynth-record-"));
const app = await electron.launch({
  args: ["--no-sandbox", "--use-fake-device-for-media-stream", "."],
  env: { HOME: home, PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, SHELL: "/bin/sh", OMNISYNTH_QA_USER_DATA_DIR: join(home, "profile") },
});
/** Seconds from the clip's start to each hit, compared with the nearest beat. */
const measure = (page, id) => page.evaluate(async (track) => {
  const { engine } = window.__omnisynth;
  const clip = engine.deck.tracks.find((item) => item.id === track).clips.at(-1);
  const { buffer } = engine.deck.takes.get(clip.take);
  const data = buffer.getChannelData(0), rate = buffer.sampleRate, beat = 60 / engine.bpm;
  const top = data.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
  const errors = [];
  for (let n = 0; n < 8; n++) {
    const expected = clip.offset + n * beat;
    let hit = -1;
    for (let i = Math.max(0, Math.floor((expected - 0.06) * rate)); i < (expected + 0.1) * rate; i++) if (Math.abs(data[i]) > top * 0.2) { hit = i / rate; break; }
    if (hit >= 0) errors.push((hit - expected) * 1000);
  }
  const level = (n) => { let most = 0; const from = Math.floor((clip.offset + n * beat - 0.03) * rate); for (let i = Math.max(0, from); i < from + rate * 0.1; i++) most = Math.max(most, Math.abs(data[i])); return most; };
  return { first: level(2) > 0 ? level(0) / level(2) : 0, start: clip.start, duration: clip.duration, top, errors: errors.map((value) => Math.round(value * 10) / 10) };
}, id);
try {
  const page = await app.firstWindow();
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.getByTestId("play-view").waitFor();
  await page.waitForFunction(() => window.__omnisynth);
  await page.evaluate(() => {
    // The stand-in hears the mix before it reaches the speakers, so there is no speaker delay to remove.
    for (const name of ["outputLatency", "baseLatency"]) Object.defineProperty(AudioContext.prototype, name, { get: () => 0 });
    navigator.mediaDevices.getUserMedia = async () => {
      const { engine } = window.__omnisynth;
      const tap = engine.master.context.createMediaStreamDestination();
      engine.master.connect(tap);
      return tap.stream;
    };
  });
  await page.getByTestId("mood-dance").click();
  await page.getByTestId("part-kick").waitFor();
  await page.evaluate(() => { const { engine } = window.__omnisynth; for (const id of [...engine.tracks.keys()]) if (id !== "kick") engine.setMute(id, true); });
  // An effect with its own audio module once kept the recorder's from loading, so Record did nothing.
  await page.evaluate(() => { const { engine } = window.__omnisynth; const id = [...engine.tracks.keys()].find((name) => name !== "kick"); engine.setTrackFx(id, [{ type: "bitcrusher", bits: 8 }]); });
  // patches/standardized-audio-context drops the silent output connection in Chromium. A signal that drives only a
  // parameter must still run there, start and stop on time, and report its end even with nothing connected.
  const signals = await page.evaluate(async () => {
    const context = window.__omnisynth.engine.master.context;
    const now = context.currentTime, carrier = context.createConstantSource(), gain = context.createGain(), meter = context.createAnalyser(), quiet = context.createGain();
    gain.gain.value = 0; quiet.gain.value = 0;
    carrier.connect(gain); gain.connect(meter); meter.connect(quiet); quiet.connect(context.rawContext.destination);
    const drive = context.createConstantSource(); drive.offset.value = 0.5; drive.connect(gain.gain);
    carrier.start(now); drive.start(now + 0.2); drive.stop(now + 0.6);
    const loose = context.createConstantSource(), ended = { drive: false, loose: false };
    drive.onended = () => { ended.drive = true; }; loose.onended = () => { ended.loose = true; };
    loose.start(now); loose.stop(now + 0.3);
    const read = async (at) => { while (context.currentTime < now + at) await new Promise((done) => setTimeout(done, 5)); const data = new Float32Array(32); meter.getFloatTimeDomainData(data); return Math.round(data[31] * 1000) / 1000; };
    const levels = [await read(0.12), await read(0.4), await read(0.9)];
    carrier.stop();
    return { levels, ended };
  });
  assert.deepEqual(signals, { levels: [0, 0.5, 0], ended: { drive: true, loose: true } });
  const take = page.getByTestId("record-take");
  await take.click();
  await page.waitForFunction(() => window.__omnisynth.engine.deck.state().recording && window.__omnisynth.engine.deck.position() > 9, undefined, { timeout: 20000 });
  await page.screenshot({ path: join(out, "recording.png") });
  await take.click();
  await page.waitForFunction(() => window.__omnisynth.engine.deck.tracks[0]?.clips.length === 1);
  assert.equal(await page.evaluate(() => window.__omnisynth.engine.deck.input), null, "the microphone closes when the take ends");
  const first = await measure(page, "voice");
  console.log("take", JSON.stringify(first));
  assert.ok(first.first > 0.8, `the first kick is as loud as the others (${first.first})`);
  assert.ok(first.errors.length >= 6, "the kicks are in the take");
  // The browser's stand-in microphone adds 3 to 18 ms and may adjust its buffer once, so this checks for
  // a small offset that does not grow. Exact alignment needs a real microphone.
  assert.ok(first.errors.every((ms) => Math.abs(ms) < 35), `take is on the beat (${first.errors} ms)`);
  assert.ok(Math.max(...first.errors) - Math.min(...first.errors) < 15, `take does not drift (${first.errors} ms)`);

  // Play the take back on its own and record that: a second generation has the same timing.
  // This starts the recorder directly, because the record_audio tool asks the person for permission first.
  await page.evaluate(() => { const { engine, tools } = window.__omnisynth; engine.setMute("kick", true); return tools("add_audio_track", { name: "Second", id: "second" }); });
  await page.evaluate(() => window.__omnisynth.engine.deck.record("second", { countIn: 1 }));
  await page.waitForFunction(() => window.__omnisynth.engine.deck.position() > 9, undefined, { timeout: 20000 });
  await page.evaluate(() => window.__omnisynth.tools("stop", {}));
  await page.waitForFunction(() => window.__omnisynth.engine.deck.tracks[1]?.clips.length === 1);
  const second = await measure(page, "second");
  console.log("played back", JSON.stringify(second));
  const later = second.errors;
  assert.ok(later.length >= 6 && later.every((ms) => Math.abs(ms) < 35), `playback is on the beat (${second.errors} ms)`);
  assert.ok(Math.max(...later) - Math.min(...later) < 15, `playback does not drift (${later} ms)`);

  // A wireless microphone that drops out mid-take keeps what it already captured.
  await page.evaluate(() => {
    const open = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = async (...args) => (window.__mic = await open(...args));
    return window.__omnisynth.tools("add_audio_track", { name: "Dropout", id: "dropout" }).then(() => window.__omnisynth.engine.deck.record("dropout", { countIn: 0 }));
  });
  await page.waitForFunction(() => window.__omnisynth.engine.deck.position() > 3, undefined, { timeout: 15000 });
  await page.evaluate(() => window.__mic.getAudioTracks()[0].dispatchEvent(new Event("ended")));
  await page.waitForFunction(() => window.__omnisynth.engine.deck.tracks[2]?.clips[0]?.duration > 1);
  assert.equal(await page.evaluate(() => window.__omnisynth.engine.deck.input), null, "a lost microphone is released");
  for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.waitForFunction(() => window.__omnisynth.engine.deck.tracks.length === 2);

  // Undo removes the take from the song; redo and reopening bring it back with its sound.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.waitForFunction(() => window.__omnisynth.engine.deck.tracks[1]?.clips.length === 0);
  await page.waitForTimeout(600);
  await page.reload();
  await page.waitForFunction(() => window.__omnisynth?.engine.deck.tracks[0]?.clips.length === 1);
  await page.waitForFunction(() => { const { deck } = window.__omnisynth.engine; return deck.waveform(deck.tracks[0].clips[0], 10)?.some((value) => value > 0.05); });
  await page.getByTestId("mode-studio").click();
  await page.getByTestId("voice-voice").waitFor();
  await page.screenshot({ path: join(out, "studio.png") });
  assert.deepEqual(problems, []);
  console.log("PASS recording stays on the beat, survives undo and reopening");
} catch (error) {
  await app.windows()[0]?.screenshot({ path: join(out, "failure.png") }).catch(() => {});
  throw error;
} finally { await app.close(); }
