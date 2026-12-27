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
      const brief = { title: "Tap", references: [], visual_motion: "pulse", notes: "test", bpm: 140, key: "F", scale: "minor", genre: ["bass"], mood: ["bright"],
        sound_palette: ["pluck"], visual_palette: ["blue"], rhythm: "syncopated", energy_curve: "build" };
      return { message: { role: "assistant", content: req.model.includes("gemini") ? JSON.stringify(brief) : "Heard the rhythm." } };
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
