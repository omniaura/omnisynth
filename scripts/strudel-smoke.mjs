import assert from "node:assert/strict";
import { _electron as electron } from "playwright-core";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { openStudio } from "./open-studio.mjs";

const out = resolve(process.argv[2] || ".tmp/strudel-qa");
mkdirSync(out, { recursive: true });
const profile = join(out, "profile");
const env = Object.fromEntries(["PATH", "DISPLAY", "XAUTHORITY", "TMPDIR", "PULSE_SERVER", "ALSA_CONFIG_PATH", "LP_NUM_THREADS"].filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
Object.assign(env, { HOME: join(out, "home"), XDG_CONFIG_HOME: join(out, "home/.config"), SHELL: "/bin/sh", OMNISYNTH_QA_USER_DATA_DIR: profile });
let app;
try {
  app = await electron.launch({ args: ["--no-sandbox", "."], env, timeout: 60000 });
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (value) => errors.push(value.message));
  await openStudio(page);
  let info;
  for (let i = 0; i < 100; i++) {
    try {
      info = JSON.parse(readFileSync(join(profile, "bridge.json"), "utf8"));
      break;
    } catch (error) {
      if (i === 99) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.ok(info, "bridge.json never appeared");
  const headers = { Authorization: `Bearer ${info.token}`, "Content-Type": "application/json" };
  const base = `http://127.0.0.1:${info.port}`;
  const tool = async (name, args = {}) => {
    const response = await fetch(base + "/tools/" + name, { method: "POST", headers, body: JSON.stringify(args) });
    const value = await response.json();
    if (!value.ok) throw new Error(value.error);
    return value.result;
  };
  const state = async () => (await fetch(base + "/state", { headers })).json();
  await page.getByRole("button", { name: /Gallop/ }).click();
  await page.getByTestId("strudel-status").filter({ hasText: /Playing/ }).waitFor();
  assert.equal(await page.getByTestId("bpm").inputValue(), "148");
  await page.getByRole("button", { name: "mute keys", exact: true }).click();
  await page.getByRole("button", { name: "mute keys", pressed: true }).waitFor();
  await page.getByRole("button", { name: "Full song · 48 bars" }).click();
  await page.getByRole("button", { name: "Full song · 48 bars", pressed: true }).waitFor();
  await page.screenshot({ path: join(out, "studio.png") });
  const uiCode = JSON.parse(await tool("strudel_status")).code;
  const agent = JSON.parse(await tool("play_studio", { style: "gallop", section: "song", mute: ["keys"] }));
  assert.equal(agent.code, uiCode);
  await tool("studio_brief", { text: "warm afterglow 122 bpm" });
  const studioState = async () => JSON.parse(await tool("strudel_status"));
  await page.waitForTimeout(2800);
  const beforeSolo = await studioState();
  assert.ok(beforeSolo.cycle > 1);
  await page.getByRole("button", { name: "solo bass", exact: true }).click();
  await page.getByRole("button", { name: "solo bass", pressed: true }).waitFor();
  await tool("mix_studio", { mute: ["bass"] });
  await page.waitForTimeout(800);
  const silent = await studioState();
  assert.ok(silent.playing && silent.cycle > beforeSolo.cycle);
  assert.deepEqual(silent.meters.map(n => n < 0.0001), Array(6).fill(true));
  assert.ok(silent.rms < 0.0001);
  await page.getByText("Reset mix", { exact: true }).click();
  await page.getByText("Drums", { exact: true }).click();
  await page.getByLabel("kick step 3", { exact: true }).click();
  assert.match((await studioState()).code, /"drums":/);
  await tool("stop");
  await page.getByRole("button", { name: "Sound", exact: true }).click();
  const original = (await studioState()).code;
  await page.getByLabel("bass sound", { exact: true }).selectOption("reese");
  const shaped = (await studioState()).code;
  assert.match(shaped, /"bass":"reese"/);
  await tool("shape_studio", { part: "bass", patch: "original" });
  assert.equal((await studioState()).code, original);
  await tool("shape_studio", { part: "bass", patch: "reese" });
  assert.equal((await studioState()).code, shaped);
  assert.equal((await studioState()).playing, false);
  await page.getByLabel("bass bite", { exact: true }).press("ArrowRight");
  assert.match((await studioState()).code, /"bite":49/);
  await page.screenshot({ path: join(out, "voices.png") });
  await page.getByTestId("music-engine").selectOption("tone");
  await page.getByTestId("strudel-panel").waitFor({ state: "hidden" });
  await tool("add_track", { id: "tone-retained", name: "Retained Tone", instrument: "synth", subdivision: "16n", notes: '["C3",null,"Eb3",null]', volume: -18 });
  await tool("play");
  let toneAudio;
  for (let i = 0; i < 50; i++) {
    toneAudio = JSON.parse(await tool("get_audio_status"));
    if (toneAudio.tone.tracks.some((track) => Number(track.level) > 0.001)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(toneAudio.tone.tracks.some((track) => Number(track.level) > 0.001), "Preserved Tone engine produced no signal");
  await tool("stop");
  await tool("automate_param", { id: "preserved-automation", path: "tone-retained.volume", from: -18, to: -12, bars: 8 });
  await page.getByTestId("music-engine").selectOption("strudel");
  await page.getByTestId("strudel-panel").waitFor();
  await assert.rejects(tool("evaluate_strudel", { code: "stack(" }));
  await page.getByTestId("strudel-status").filter({ hasText: /error|unexpected|token|expression|syntax/i }).waitFor();
  const code = 'setcpm(30); stack(s("sbd*4").gain(0.4), note("c3 eb3 g3 bb3").s("sine").gain(0.2))';
  const result = JSON.parse(await tool("evaluate_strudel", { code }));
  assert.equal(result.playing, true);
  assert.ok(result.events > 0);
  let active;
  for (let i = 0; i < 100; i++) {
    active = await state();
    if (active.strudel.rms > 0.005) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(active.strudel.rms > 0.005, "Strudel analyser stayed silent");
  assert.equal(active.strudel.audioContext, "running");
  assert.equal(active.playing, false, "Tone transport must stop during Strudel");
  assert.ok(active.tracks.some((track) => track.id === "tone-retained"));
  const frame = page.frames().find((candidate) => candidate.url().includes("/strudel/index.html"));
  assert.ok(frame);
  assert.deepEqual(await frame.evaluate(() => {
    let parentBlocked = false;
    try { void parent.document.body; } catch { parentBlocked = true; }
    return { parentBlocked, privilegedBridgeAbsent: typeof window.omnisynth === "undefined" };
  }), { parentBlocked: true, privilegedBridgeAbsent: true });
  // Save/load must retain both projects without auto-playing imported code.
  const acceptDialog = (dialog) => dialog.accept();
  page.on("dialog", acceptDialog);
  let key;
  try {
    key = (await tool("save_song", { name: "Strudel coexistence QA", confirm: true })).match(/Saved as (.*)\./)[1];
  } finally {
    page.off("dialog", acceptDialog);
  }
  page.once("dialog", (dialog) => dialog.accept());
  await tool("load_song", { key, confirm: true });
  const restored = await state();
  assert.equal(restored.strudel.code, code);
  assert.equal(restored.strudel.playing, false);
  assert.ok(restored.tracks.some((track) => track.id === "tone-retained"));
  assert.ok(restored.automations.some((automation) => automation.startsWith("preserved-automation:")));
  await page.evaluate(async (code) => {
    const api = window.__omnisynth;
    await Promise.allSettled([api.tools("evaluate_strudel", { code }), api.tools("stop", {})]);
  }, code);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await state()).strudel.playing, false, "A pending evaluation restarted playback after Stop");
  await tool("evaluate_strudel", { code });
  writeFileSync(join(out, "audio-active"), "ready");
  await new Promise((resolve) => setTimeout(resolve, 4000));
  await page.screenshot({ path: join(out, "strudel.png") });
  await tool("stop");
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.equal((await state()).strudel.playing, false);
  await page.getByTestId("music-engine").selectOption("tone");
  let tone;
  for (let i = 0; i < 50; i++) {
    tone = await state();
    if (tone.musicEngine === "tone") break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(tone.musicEngine, "tone");
  assert.ok(tone.tracks.some((track) => track.id === "tone-retained"));
  await tool("play_studio", { style: "afterglow", section: "song" });
  await tool("mix_studio", { solo: ["keys"] });
  await page.getByTestId("song-name").fill("Sunset test");
  await page.getByTestId("song-name").press("Tab");
  await tool("set_visuals", { code: "osc(4,0.1,0.3).out()" });
  const beforeReload = JSON.parse(await tool("get_project"));
  await page.reload();
  await page.getByTestId("app").waitFor();
  const reopened = JSON.parse(await tool("get_project"));
  assert.equal(reopened.name, "Sunset test");
  assert.deepEqual(reopened.strudel, beforeReload.strudel);
  assert.equal(reopened.visuals, beforeReload.visuals);
  assert.ok(reopened.tracks.some(track => track.id === "tone-retained"));
  assert.equal((await studioState()).playing, false);
  assert.ok(await page.getByTestId("undo").isDisabled());
  await page.getByRole("button", { name: "solo keys", pressed: true }).waitFor();
  assert.deepEqual(errors, []);
  writeFileSync(join(out, "proof.json"), JSON.stringify({ passed: true, active, tonePreserved: true, checks: ["agent evaluation", "syntax error recovery", "measured audio", "cross-origin isolation", "no preload in frame", "Tone transport stopped", "Tone tracks preserved", "project save/load", "engine switch", "stop"], limitations: ["Direct protocol client, no model inference", "Linux virtual device capture, not physical speakers"] }, null, 2));
  console.log("Strudel native audio and coexistence smoke passed.");
} catch (error) {
  if (app) {
    try { await app.firstWindow().then((page) => page.screenshot({ path: join(out, "failure.png") })); } catch {}
  }
  throw error;
} finally {
  if (app) await app.close();
}
