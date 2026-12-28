import assert from "node:assert/strict";
import { chooseEngine } from "./open-studio.mjs";

export async function checkTempoHistory(page, tool) {
  const bpm = page.getByTestId("bpm");
  const undo = page.getByTestId("undo");
  const redo = page.getByTestId("redo");
  const waitBpm = (value) => page.waitForFunction(
    (expected) => document.querySelector('[data-testid="bpm"]')?.valueAsNumber === expected,
    value,
  );
  async function enterBpm(value) {
    await bpm.fill(String(value));
    await bpm.press("Enter");
    await waitBpm(value);
  }
  async function call(name, args) {
    const result = await tool(name, args);
    assert.equal(result.ok, true, result.error);
    return result.result;
  }
  async function verifyCps(value) {
    const status = JSON.parse(await call("strudel_status"));
    assert.equal(status.playing, true);
    assert.ok(Math.abs(status.cps - value) < 1e-8, `Expected ${value} cps, got ${status.cps}`);
  }

  await call("select_music_engine", { engine: "tone" });
  await page.getByTestId("strudel-panel").waitFor({ state: "hidden" });
  const tone = Number(await bpm.inputValue());
  await enterBpm(104);
  await undo.click();
  await waitBpm(tone);
  await redo.click();
  await waitBpm(104);

  const pattern = (value) => `const BPM = ${value}\nsetcpm((BPM*2)/7)\nnote("c3 eb3 g3 bb3").s("sine").gain(0.2)`;
  await call("evaluate_strudel", { code: pattern(104) });
  assert.equal(await bpm.isEnabled(), true, "Strudel BPM must be editable");
  await waitBpm(104);
  await verifyCps(104 * 2 / 7 / 60);
  await call("evaluate_strudel", { code: pattern(152) });
  await waitBpm(152);
  await verifyCps(152 * 2 / 7 / 60);
  await enterBpm(180);
  await verifyCps(180 * 2 / 7 / 60);

  const box = await page.getByTestId("bpm-drag").boundingBox();
  assert.ok(box);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 36, y, { steps: 6 });
  await page.mouse.up();
  await waitBpm(192);
  await verifyCps(192 * 2 / 7 / 60);
  await undo.click();
  await waitBpm(180);
  await undo.click();
  await waitBpm(152);
  await verifyCps(152 * 2 / 7 / 60);
  await redo.click();
  await waitBpm(180);
  await redo.click();
  await waitBpm(192);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 30, y, { steps: 5 });
  await page.mouse.up();
  await waitBpm(182);
  await verifyCps(182 * 2 / 7 / 60);
  await undo.click();
  await waitBpm(192);

  const acceptDialog = (dialog) => dialog.accept();
  page.on("dialog", acceptDialog);
  let saved;
  try {
    saved = /Saved as (.*)\./.exec(await call("save_song", { name: "Tempo QA", confirm: true }))[1];
  } finally {
    page.off("dialog", acceptDialog);
  }
  await call("stop");
  page.once("dialog", (dialog) => dialog.accept());
  await call("load_song", { key: saved, confirm: true });
  await waitBpm(192);
  await call("play");
  await verifyCps(192 * 2 / 7 / 60);
  await call("stop");

  const editor = page.getByTestId("strudel-panel").locator(".cm-content");
  const draft = await editor.textContent();
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" ");
  assert.notEqual(await editor.textContent(), draft);
  await page.keyboard.press("ControlOrMeta+z");
  assert.equal(await editor.textContent(), draft);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  assert.notEqual(await editor.textContent(), draft);
  await undo.click();

  await chooseEngine(page, "tone");
  await waitBpm(104);
  await call("add_track", { id: "history-qa", name: "History QA", instrument: "synth", notes: '["C3"]' });
  const track = page.getByTestId("track-history-qa");
  await track.waitFor();
  await page.keyboard.press("ControlOrMeta+z");
  await track.waitFor({ state: "detached" });
  await redo.click();
  await track.waitFor();
  await page.getByRole("button", { name: "+ Section" }).click();
  const section = page.getByTestId("arrangement").getByRole("button", { name: /Section 1/ });
  await section.waitFor();
  await undo.click();
  await section.waitFor({ state: "detached" });
  await redo.click();
  await section.waitFor();

  page.on("dialog", acceptDialog);
  let toneKey;
  try {
    toneKey = /Saved as (.*)\./.exec(await call("save_song", { name: "Tone History QA", confirm: true }))[1];
  } finally {
    page.off("dialog", acceptDialog);
  }
  await call("set_bpm", { bpm: 111 });
  page.once("dialog", (dialog) => dialog.accept());
  await call("load_song", { key: toneKey, confirm: true });
  await waitBpm(104);
  await call("play");
  await undo.click();
  await waitBpm(111);
  await page.waitForFunction(() => !document.querySelector('[data-testid="redo"]').disabled);
  assert.equal(JSON.parse(await call("get_audio_status")).tone.playing, true, "Project history stopped Tone");

  await call("evaluate_strudel", { code: pattern(128) });
  await waitBpm(128);
  await undo.click();
  await waitBpm(111);
  await page.waitForFunction(() => !document.querySelector('[data-testid="redo"]').disabled);
  assert.equal(JSON.parse(await call("get_audio_status")).tone.playing, true, "Undo across engines stopped Tone");
  await redo.click();
  await waitBpm(128);
  await page.waitForFunction(() => !document.querySelector('[data-testid="undo"]').disabled);
  await verifyCps(128 * 2 / 7 / 60);
  await call("stop");
  await call("select_music_engine", { engine: "tone" });
}
