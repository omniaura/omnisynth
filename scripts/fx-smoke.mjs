// Edits effects chains in the running app through the producer's tools, the CLI and the interface.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { _electron as electron } from "playwright-core";

const home = mkdtempSync(join(tmpdir(), "omnisynth-fx-"));
const shots = process.argv[2] ?? ".tmp/fx-qa";
mkdirSync(shots, { recursive: true });
const env = { HOME: home, PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, SHELL: "/bin/sh", OMNISYNTH_QA_USER_DATA_DIR: join(home, "profile") };
const app = await electron.launch({ args: ["--no-sandbox", "."], env });
const run = promisify(execFile);
try {
  const page = await app.firstWindow();
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.getByTestId("play-view").waitFor();
  await page.getByTestId("mood-dance").click();
  await page.getByTestId("part-kick").waitFor();

  await page.getByTestId("mode-studio").click();
  page.setDefaultTimeout(8000);

  const tool = (name, args) => page.evaluate(([n, a]) => window.__omnisynth.tools(n, a), [name, args]);
  const edit = async (args) => {
    const result = await tool("edit_fx", args);
    assert.ok(!String(result).startsWith("Error"), String(result));
    return String(result);
  };
  const chain = async (target) => JSON.parse(await tool("get_fx", { target }));
  const types = async (target) => (await chain(target)).map((fx) => fx.type + (fx.bypassed ? "-" : ""));
  /** What the sound really passes through, read from the live graph. */
  const wired = (target) => page.evaluate((t) => {
    const { engine } = window.__omnisynth;
    const track = engine.tracks.get(t);
    const nodes = t === "master" ? engine.masterFxSlots : track.fxSlots;
    const configs = t === "master" ? engine.masterFxConfig : engine.trackState(track).fx;
    return { slots: nodes.map((n) => n?.name), configs: configs.length, live: nodes.filter((n) => n && !n.disposed).length };
  }, target);

  const id = "plain";
  await tool("add_track", { id, name: "Plain", instrument: "synth-bass", volume: -12, subdivision: "4n", notes: '["C2",0,0,0]' });
  assert.deepEqual(await chain(id), []);
  await page.evaluate((t) => { window.__synth = window.__omnisynth.engine.tracks.get(t).synth; }, id);

  // The producer's tools.
  await edit({ target: id, action: "add", effect: '{"type":"delay","delayTime":"8n.","wet":0.25}' });
  await edit({ target: id, action: "add", effect: '{"type":"eq","low":-3}' });
  await edit({ target: id, action: "add", index: 0, effect: '{"type":"filter","frequency":900}' });
  assert.deepEqual(await types(id), ["filter", "delay", "eq"]);
  await tool("add_modulation", { id: "sweep", target: `${id}.fx.0.frequency`, source: '{"type":"lfo","rate":"1n","shape":"sine"}', depth: 1600, offset: 400 });
  assert.deepEqual((await chain(id))[0].movedBy, ["sweep"], "the filter is being moved");
  await edit({ target: id, action: "move", index: 0, to: 2 });
  assert.deepEqual(await types(id), ["delay", "eq", "filter"]);
  assert.deepEqual((await chain(id))[2].movedBy, ["sweep"], "its modulation follows it");
  await edit({ target: id, action: "bypass", index: 0, bypass: true });
  assert.deepEqual(await types(id), ["delay-", "eq", "filter"]);
  await edit({ target: id, action: "set", index: 1, settings: '{"low":-6}' });
  await tool("set_param", { path: `${id}.fx.1.high`, value: 4 });
  const eq = Object.fromEntries((await chain(id))[1].settings.map((s) => [s.name, s.value]));
  assert.deepEqual([eq.low, eq.high], [-6, 4], "set and set_param both stay with the chain");
  assert.ok(await page.evaluate((t) => window.__synth === window.__omnisynth.engine.tracks.get(t).synth, id), "the instrument was never rebuilt");
  for (const [args, message] of [
    [{ target: id, action: "remove", index: 9 }, /whole number from 0 to 2/],
    [{ target: id, action: "add", effect: '{"type":"nope"}' }, /unknown effect/],
    [{ target: "ghost", action: "clear" }, /no track/],
    [{ target: id, action: "set", index: 1, settings: '{"nope":1}' }, /no setting/],
  ]) assert.match(String(await tool("edit_fx", args).catch((e) => e.message)), message);
  assert.deepEqual(await types(id), ["delay-", "eq", "filter"], "a refused edit changes nothing");

  // The CLI makes the same change as the tool.
  const cli = async (...args) => (await run(process.execPath, ["cli/omnisynth.mjs", "fx", ...args], { env })).stdout;
  assert.deepEqual(JSON.parse(await cli(id, "--json")), await chain(id));
  await edit({ target: "master", action: "add", effect: '{"type":"compressor","threshold":-18}' });
  const byTool = await chain("master");
  await edit({ target: "master", action: "remove", index: byTool.length - 1 });
  await cli("master", "add", "compressor", "--set", "threshold=-18");
  assert.deepEqual(await chain("master"), byTool);
  await cli(id, "enable", "0");
  await cli(id, "move", "2", "0");
  assert.deepEqual(await types(id), ["filter", "delay", "eq"]);
  await assert.rejects(cli(id, "remove", "9"), /whole number from 0 to 2/);

  // Undo, then save and reopen.
  const settled = await chain(id);
  await edit({ target: id, action: "remove", index: 0 });
  assert.equal(await page.evaluate(() => window.__omnisynth.engine.mods.list().length), 0, "a modulation goes with its effect");
  await page.evaluate(() => document.activeElement?.blur());
  await page.getByTestId("undo").first().click();
  await page.waitForFunction((t) => { const { engine } = window.__omnisynth; return engine.getFx(t).length === 3 && engine.mods.list().length; }, id);
  assert.deepEqual(await chain(id), settled, "undo brings the effect and its modulation back");
  const preset = await page.evaluate(() => [...window.__omnisynth.engine.tracks.values()].find((t) => t.patchFxCount)?.config.id);
  if (preset) {
    await edit({ target: preset, action: "bypass", index: 0, bypass: true });
    await edit({ target: id, action: "bypass", index: 2 });
  }
  const saved = await page.evaluate(async (ids) => {
    const { engine } = window.__omnisynth;
    const read = () => JSON.stringify(ids.map((t) => engine.getFx(t)));
    const before = read();
    await engine.importSong(JSON.parse(JSON.stringify(engine.exportSong())));
    return [before, read()];
  }, [id, "master", ...(preset ? [preset] : [])]);
  assert.equal(saved[1], saved[0], "saving and reopening keeps every chain");
  if (preset) {
    assert.ok((await chain(preset))[0].bypassed);
    await edit({ target: preset, action: "reset" });
    assert.ok(!(await chain(preset))[0].bypassed, "reset brings back the instrument's own effects");
    assert.equal(await page.evaluate((t) => window.__omnisynth.engine.tracks.get(t).config.patchFx, preset), undefined);
  }
  const graph = await wired(id);
  assert.equal(graph.live, graph.configs, "every effect in the chain has one live node");

  // Bypass leaves the signal path: a silent gain mutes the track only while it is on.
  const level = async () => {
    await page.waitForTimeout(700);
    return page.evaluate(async (t) => {
      const { engine } = window.__omnisynth;
      let top = 0;
      for (let i = 0; i < 40; i++) { top = Math.max(top, engine.tracks.get(t).meter.getValue()); await new Promise((r) => setTimeout(r, 50)); }
      return top;
    }, "kick");
  };
  await page.evaluate(() => window.__omnisynth.engine.play());
  await edit({ target: "kick", action: "add", effect: '{"type":"gain","gain":0}' });
  const last = (await chain("kick")).length - 1;
  const muted = await level();
  await edit({ target: "kick", action: "bypass", index: last, bypass: true });
  const open = await level();
  assert.ok(muted < 0.001 && open > 0.01, `bypass takes the effect out of the path (${muted}, ${open})`);
  await edit({ target: "kick", action: "remove", index: last });

  // The interface.
  await page.getByTestId(`fx-toggle-${id}`).click();
  const strip = page.getByTestId(`fx-${id}`);
  await strip.locator(".fx-add").selectOption("reverb");
  assert.equal((await types(id)).at(-1), "reverb");
  const mix = strip.locator(".fx-setting", { hasText: "Mix" });
  await mix.locator(".fx-value").fill("0.6");
  await mix.locator(".fx-value").press("Enter");
  assert.equal((await chain(id)).at(-1).settings.find((s) => s.name === "wet").value, 0.6);
  await page.screenshot({ path: join(shots, "track.png") });
  await strip.locator(".fx-power").last().click();
  assert.equal((await types(id)).at(-1), "reverb-");
  await strip.getByRole("button", { name: "Earlier" }).click();
  assert.equal((await types(id)).at(-2), "reverb-");
  await strip.getByRole("button", { name: "Remove" }).click();
  assert.ok(!(await types(id)).some((t) => t.startsWith("reverb")));
  await page.getByTestId("fx-toggle-master").click();
  await page.getByTestId("fx-master").locator(".fx-name").last().click();
  await page.screenshot({ path: join(shots, "master.png") });
  // The visuals need a graphics card, which a test machine may not have.
  assert.deepEqual(problems.filter((message) => !message.includes("webgl")), []);
  console.log("PASS fx: live chains through the producer's tools, the CLI and the interface");
} catch (error) {
  await app.windows()[0]?.screenshot({ path: join(shots, "failure.png") }).catch(() => {});
  throw error;
} finally { await app.close(); }
