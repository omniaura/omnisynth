// Isolated Electron fixture. Chromium supplies synthetic input. No provider calls.
import { routerRequest } from "@heyditto/sdk";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { _electron as electron } from "playwright-core";
import { openStudio } from "./open-studio.mjs";

const home = mkdtempSync(join(tmpdir(), "omnisynth-audio-"));
const app = await electron.launch({
  args: ["--no-sandbox", "--use-fake-device-for-media-stream", "."],
  env: { HOME: home, PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
    SHELL: "/bin/sh", OMNISYNTH_QA_USER_DATA_DIR: join(home, "profile") },
});
try {
  await app.evaluate(async ({ app, ipcMain }) => {
    await app.whenReady();
    globalThis.requests = [];
    for (const key of ["providers:detect", "ditto:credits", "inference:chat"]) ipcMain.removeHandler(key);
    ipcMain.handle("providers:detect", () => [{ id: "ditto", label: "Fixture", authenticated: true }]);
    ipcMain.handle("ditto:credits", () => ({ balance: 20 }));
    ipcMain.handle("inference:chat", (_, req) => {
      globalThis.requests.push(req);
      if (globalThis.refuseAudio && req.model === "google/gemini-4-neon" && JSON.stringify(req.messages).includes("input_audio")) {
        throw new Error("ditto google/gemini-4-neon: HTTP 404 - No endpoints found that support input audio");
      }
      const brief = { title: "Tap", references: [], visual_motion: "pulse", notes: "test", bpm: 140, key: "F", scale: "minor", genre: ["bass"], mood: ["bright"],
        sound_palette: ["pluck"], visual_palette: ["blue"], rhythm: "syncopated", energy_curve: "build" };
      return { message: { role: "assistant", content: req.model.includes("flash-lite") ? JSON.stringify(brief) : "Heard the rhythm." } };
    });
  });
  const page = await app.firstWindow();
  await openStudio(page);
  const record = page.getByTestId("record");
  await record.click();
  await page.getByText("Stop · 1s").waitFor({ timeout: 8000 });
  await page.getByText("Discard", { exact: true }).click();
  await record.click();
  await page.getByText("Stop · 1s").waitFor({ timeout: 8000 });
  await page.getByTestId("record-stop").click();
  await page.locator(".attachment audio").waitFor();
  assert.equal(await app.evaluate(() => globalThis.requests.length), 0);
  await page.getByTestId("prompt").press("Enter");
  await page.waitForFunction(() => window.__omnisynth.store.running() === "idle");
  const [perception, production] = await app.evaluate(() => globalThis.requests);
  // Validate the actual messages and tools that the desktop bridge receives.
  for (const { model, messages, tools } of [perception, production]) {
    routerRequest.parse({ model, messages, tools });
  }
  assert.ok(production.tools.some(t => t.function.name === "open_feedback"));
  assert.equal(perception.provider, "ditto");
  assert.equal(perception.model, "google/gemini-3.5-flash-lite");
  const part = perception.messages.at(-1).content.find(p => p.type === "input_audio");
  assert.equal(part.input_audio.format, "wav");
  const wav = Buffer.from(part.input_audio.data, "base64");
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.ok(wav.length > 24000);
  assert.equal(production.provider, "ditto");
  assert.equal(production.model, "typesafe/jev-router");
  assert.ok(!JSON.stringify(production).includes(part.input_audio.data));
  // A producer that hears audio gets the recording itself, even with perception off.
  const sendClip = async () => {
    await app.evaluate(() => { globalThis.requests = []; });
    await record.click();
    await page.getByText("Stop · 1s").waitFor({ timeout: 8000 });
    await page.getByTestId("record-stop").click();
    await page.getByText("Send shares audio directly with google/gemini-4-neon.").waitFor();
    await page.getByTestId("prompt").press("Enter");
    await page.waitForFunction(() => window.__omnisynth.store.running() === "idle" && !window.__omnisynth.store.attachments().length);
    return app.evaluate(() => globalThis.requests);
  };
  const audioParts = (request) => request.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(p => p.type === "input_audio");
  await page.evaluate(() => window.__omnisynth.store.updateSettings({ orchestrateModel: "google/gemini-4-neon", autoProvider: false, skipPerceive: true }));
  const direct = await sendClip();
  assert.deepEqual(direct.map(r => r.model), ["google/gemini-4-neon"], "no other model may sit in between");
  routerRequest.parse({ model: direct[0].model, messages: direct[0].messages, tools: direct[0].tools });
  assert.equal(audioParts(direct[0]).length, 1);
  assert.ok(direct[0].tools.length > 0);
  assert.ok(!JSON.stringify(direct[0].messages).includes("CREATIVE BRIEF"), "an earlier brief must not describe new audio");
  assert.equal(await page.evaluate(() => window.__omnisynth.store.brief()), null);
  // Recordings are never written to chat history.
  const saved = await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open("omnisynth-conversation");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const all = open.result.transaction("turns").objectStore("turns").getAll();
      all.onsuccess = () => { open.result.close(); resolve(JSON.stringify(all.result)); };
    };
  }));
  assert.ok(saved.includes("Heard the rhythm.") && !saved.includes("input_audio"));
  // An endpoint that refuses audio falls back to a brief.
  // With perception off there is nothing to fall back to: explain, and keep the brief.
  await app.evaluate(() => { globalThis.refuseAudio = true; });
  await page.evaluate((title) => window.__omnisynth.store.setBrief({ title, mood: [], genre: [], references: [], sound_palette: [], visual_palette: [] }), "Kept");
  assert.equal((await sendClip()).length, 1);
  assert.equal(await page.evaluate(() => window.__omnisynth.store.brief()?.title), "Kept");
  assert.match(await page.evaluate(() => window.__omnisynth.store.log().findLast(e => e.type === "error")?.text ?? ""), /Turn perception back on in Settings/);
  await page.evaluate(() => window.__omnisynth.store.updateSettings({ skipPerceive: false }));
  const refused = await sendClip();
  assert.deepEqual(refused.map(r => r.model), ["google/gemini-4-neon", "google/gemini-3.5-flash-lite", "google/gemini-4-neon"]);
  assert.equal(audioParts(refused[2]).length, 0);
  assert.ok(JSON.stringify(refused[2].messages).includes("CREATIVE BRIEF"));
  console.log("PASS audio direct to Gemini 4 Neon, and the brief fallback");
  await page.getByTestId("music-engine").selectOption("strudel");
  await page.getByTestId("prism").click();
  await page.getByTestId("strudel-evaluate").click();
  await page.getByTestId("strudel-status").filter({ hasText: "Playing" }).waitFor({ timeout: 12000 });
  await page.getByTestId("strudel-stop").click();
  console.log("PASS Prism 140 playback");
  console.log("PASS discard, preview, WAV, Gemini -> Jev on Ditto");
} finally {
  await app.close();
}
