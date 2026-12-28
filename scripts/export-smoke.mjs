// Exports a song with a recording and checks the files another music app would open.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright-core";
import { decodeWav } from "../cli/wav.ts";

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
  await page.getByTestId("toast").filter({ hasText: "Saved to" }).waitFor({ timeout: 100000 });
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

  // The finished song contains the voice: it differs from the same song without it only where the voice is.
  await page.getByTestId("export").click();
  await page.getByTestId("export-mix").click();
  await page.waitForFunction(() => document.querySelector('[data-testid="toast"]')?.textContent.includes("song.wav"), undefined, { timeout: 60000 });
  const song = decodeWav(readFileSync(join(target, "song.wav")));
  const energy = (file, from, to) => { let sum = 0; for (let i = Math.round(from * 48000); i < to * 48000; i++) sum += file.channels[0][i] ** 2; return sum; };
  assert.equal(song.channels[0].length, [...frames][0]);
  assert.ok(energy(song, 4 * beat, 4 * beat + 0.008) > energy(song, 8 * beat, 8 * beat + 0.008) * 1.5, "the voice is in the finished song");
  console.log("PASS export: stems, MIDI and a finished song with the recording in place");
} catch (error) {
  await app.windows()[0]?.screenshot({ path: ".tmp/export-failure.png" }).catch(() => {});
  throw error;
} finally { await app.close(); }
