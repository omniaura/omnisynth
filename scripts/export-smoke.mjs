// Exports a song with a recording and checks the files another music app would open.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { _electron as electron } from "playwright-core";
import { decodeWav } from "../cli/wav.ts";
import { loudnessStats } from "../cli/spectrum.ts";

const home = mkdtempSync(join(tmpdir(), "omnisynth-export-"));
const target = join(home, "out");
mkdirSync(target);
const app = await electron.launch({ args: ["--no-sandbox", "."], env: { HOME: home, PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, SHELL: "/bin/sh", OMNISYNTH_QA_USER_DATA_DIR: join(home, "profile") } });
const onset = ({ channels: [data], sampleRate }, near) => {
  const from = Math.max(0, Math.round((near - 0.05) * sampleRate)), to = Math.round((near + 0.05) * sampleRate);
  let top = 0;
  for (let i = from; i < to; i++) top = Math.max(top, Math.abs(data[i]));
  for (let i = from; i < to; i++) if (Math.abs(data[i]) > top * 0.3) return (i / sampleRate - near) * 1000;
};
const peak = ({ channels }) => channels.reduce((most, channel) => channel.reduce((top, value) => Math.max(top, Math.abs(value)), most), 0);
try {
  const page = await app.firstWindow();
  await page.getByTestId("play-view").waitFor();
  await app.evaluate(({ dialog }, folder) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: `${folder}/song.wav` });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, target);
  await page.getByTestId("mood-dance").click();
  await page.getByTestId("part-kick").waitFor();
  // A one-sample-accurate "recording": a click half a second into a take placed on beat 4.
  await page.evaluate(() => {
    const { deck } = window.__omnisynth.engine;
    const samples = new Int16Array(48000);
    samples.fill(20000, 24000, 24400);
    deck.keep({ id: "take-test", createdAt: 0, sampleRate: 48000, samples });
    deck.add("My voice", "voice");
    deck.update("voice", { clips: [{ id: "clip", take: "take-test", start: 4, offset: 0.5, duration: 0.5 }] });
    window.__omnisynth.engine.setMute("chords", true);
  });
  const beat = 60 / await page.evaluate(() => window.__omnisynth.engine.bpm);

  await page.getByTestId("export").click();
  await page.getByTestId("export-stems").click();
  await page.waitForFunction(() => {
    const failed = document.querySelector('p.error[role="alert"]');
    if (failed) throw new Error(failed.textContent);
    return document.querySelector('[data-testid="toast"]')?.textContent.includes("Saved to");
  }, undefined, { timeout: 100000 });
  const folder = join(target, readdirSync(target).find((name) => name.endsWith("stems")));
  const files = readdirSync(folder).sort();
  assert.deepEqual(files, ["Bouncy bass.wav", "Claps.wav", "Cymbal crash.wav", "Dance floor.mid", "Deep drum.wav", "Full mix.wav", "My voice.wav", "Splashy cymbal.wav", "Ticking cymbal.wav"], "muted parts are left out");
  const wav = Object.fromEntries(files.filter((name) => name.endsWith(".wav")).map((name) => [name, decodeWav(readFileSync(join(folder, name)))]));
  const frames = new Set(Object.values(wav).map((file) => file.channels[0].length));
  assert.equal(frames.size, 1, "every file has the same length");
  assert.ok(Math.abs([...frames][0] / 48000 - 80 * beat - 3) < 0.01, "the whole song is there, with room to ring out");
  const tail = (file, from) => { let most = 0; for (let i = Math.round((80 * beat + from) * 48000); i < file.channels[0].length; i++) most = Math.max(most, Math.abs(file.channels[0][i])); return most; };
  assert.equal(tail(wav["My voice.wav"], 0), 0, "the voice does not start again after the ending");
  assert.ok(tail(wav["Deep drum.wav"], 1) < 0.001 && tail(wav["Full mix.wav"], 2.99) < 0.01, "nothing starts again after the ending");
  for (const [name, file] of Object.entries(wav)) assert.ok(file.channels.length === 2 && file.sampleRate === 48000 && peak(file) > 0.01, `${name} has sound`);
  const voice = onset(wav["My voice.wav"], 4 * beat), kick = onset(wav["Deep drum.wav"], 4 * beat);
  console.log("beat 4:", JSON.stringify({ voiceMs: voice, kickMs: kick, mixPeakDb: 20 * Math.log10(peak(wav["Full mix.wav"])) }));
  // The kick has its own 6 ms compressor, which is also there when you play along.
  // The clip's 5 ms fade-in moves its first loud sample slightly.
  assert.ok(voice >= 0 && voice < 5, `voice sits on the beat (${voice} ms)`);
  assert.ok(Math.abs(kick) < 10, `kick sits on the beat (${kick} ms)`);
  assert.ok(peak(wav["Full mix.wav"]) <= 0.9, "the mix has headroom");
  assert.equal(readFileSync(join(folder, "Dance floor.mid")).subarray(0, 4).toString(), "MThd");

  // The finished song is mastered without a question, contains the voice, and can be heard before it is saved.
  const ready = () => page.waitForFunction(() => { const state = document.querySelector('[data-testid="master-status"]')?.dataset.state; if (state === "failed") throw new Error("mastering failed"); return state === "ready"; }, undefined, { timeout: 100000 });
  const save = async (name) => {
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, join(target, name));
    await page.getByTestId("master-save").click();
    await page.waitForFunction((file) => document.querySelector('[data-testid="toast"]')?.textContent.includes(file), name, { timeout: 30000 });
    return decodeWav(readFileSync(join(target, name)));
  };
  await page.getByTestId("export").click();
  await page.getByTestId("export-mix").click();
  await ready();
  await page.waitForFunction(() => document.querySelector('[data-testid="master-player"]').duration > 30, undefined, { timeout: 10000 });
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-ready.png` });
  const song = await save("song.wav");
  assert.equal(song.channels[0].length, [...frames][0]);
  // The recording is a constant level, so it moves the average of the beat it is on. Drums play the same on both beats and cancel out.
  const average = ({ channels: [data] }, at) => { const from = Math.round(at * 48000) + 50; return data.subarray(from, from + 300).reduce((sum, value) => sum + value, 0) / 300; };
  const voiceLevel = (file) => average(file, 4 * beat) - average(file, 8 * beat);
  assert.ok(voiceLevel(song) > 0.02, `the voice is in the finished song (${voiceLevel(song)})`);
  const loud = loudnessStats(song.channels, 48000);
  assert.ok(loud.integratedLufs > -16 && loud.integratedLufs < -13 && loud.truePeakDb <= -1, JSON.stringify(loud.integratedLufs) + " " + loud.truePeakDb);

  // The CLI makes the same master from the same song and recording.
  const saved = join(home, "song.omnisynth");
  writeFileSync(saved, await page.evaluate(() => JSON.stringify(window.__omnisynth.engine.exportSong("Dance floor"))));
  const cli = JSON.parse((await promisify(execFile)("node", ["cli/omnisynth.mjs", "master", saved, "--voice", `My voice=${join(folder, "My voice.wav")}`, "--out", join(home, "cli.wav"), "--offline", "--json", "--quiet"], { maxBuffer: 1 << 24 })).stdout);
  const fromCli = decodeWav(readFileSync(join(home, "cli.wav")));
  assert.equal(fromCli.channels[0].length, song.channels[0].length, "same length");
  let apart = 0, total = 0;
  song.channels.forEach((channel, side) => channel.forEach((value, i) => { apart += (value - fromCli.channels[side][i]) ** 2; total += value ** 2; }));
  console.log("app against CLI:", (10 * Math.log10(apart / total)).toFixed(1), "dB apart,", cli.report.lufs, "LUFS");
  assert.ok(apart < total * 0.001, "the app and the CLI make the same master");

  // Opening it again keeps the master. Feedback in plain words changes the balance, and only the export's.
  const mix = () => page.evaluate(() => JSON.stringify(window.__omnisynth.engine.exportSong("x").tracks));
  const untouched = await mix();
  await page.getByTestId("export").click();
  await page.getByTestId("export-mix").click();
  assert.equal(await page.getByTestId("master-status").getAttribute("data-state"), "ready", "nothing changed, so it is not made twice");
  await page.getByTestId("master-words").fill("quiet the vocals and the drums need to snap really bright");
  await page.getByTestId("master-ask").click();
  await page.waitForFunction(() => document.querySelector('[data-testid="master-status"]').dataset.state === "rendering");
  await ready();
  assert.match(await page.getByTestId("master-changes").innerText(), /Vocals[\s\S]*Drums/);
  await page.getByTestId("master-original").click();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-feedback.png` });
  const quieter = await save("quieter.wav");
  assert.ok(voiceLevel(quieter) < voiceLevel(song) * 0.7, `the voice went down (${voiceLevel(song)} to ${voiceLevel(quieter)})`);
  assert.equal(await mix(), untouched, "the song keeps its own mix");
  assert.equal(await page.evaluate(() => window.__omnisynth.engine.exportSong("x").mastering.parts.length), 2, "the request is saved with the song");

  // An agent uses the same master through its tools.
  const tool = (name, args = {}) => page.evaluate(([name, args]) => window.__omnisynth.tools(name, args), [name, args]);
  assert.match(await tool("master_song", { request: "make it taste purple tonight" }), /^Error: I couldn.t tell/);
  assert.match(await tool("master_song", { settings: '{"lufs":-12}' }), /^Mastering now with Loudness target -12/);
  await page.getByTestId("master").waitFor();
  await ready();
  const status = JSON.parse(await tool("mastering_status"));
  assert.ok(status.upToDate && Math.abs(status.report.lufs + 12) < 1, JSON.stringify(status.report));
  console.log("PASS export: stems, MIDI, a mastered song with the recording in place, feedback and agent tools");
} catch (error) {
  await app.windows()[0]?.screenshot({ path: ".tmp/export-failure.png" }).catch(() => {});
  throw error;
} finally { await app.close(); }
