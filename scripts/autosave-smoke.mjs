// Works on songs in the real app, then renames, quits, crashes and reopens to check that nothing is lost.
// Needs `bun run build`. Usage: node scripts/autosave-smoke.mjs [output folder]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright-core";
import { openMenu, openStudio } from "./open-studio.mjs";

const out = process.argv[2] || ".tmp/autosave-qa";
mkdirSync(out, { recursive: true });
const home = mkdtempSync(join(tmpdir(), "omnisynth-autosave-")), profile = join(home, "profile"), folder = join(profile, "Projects");
const env = { HOME: home, PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, SHELL: "/bin/sh", OMNISYNTH_QA_USER_DATA_DIR: profile };
const files = () => { try { return readdirSync(folder).filter((name) => name.endsWith(".omnisynth")).sort(); } catch { return []; } };
const read = (name) => JSON.parse(readFileSync(join(folder, name), "utf8"));
const problems = [], dialogs = [];
let app, page;
async function launch() {
  rmSync(join(profile, "secrets.json"), { force: true });
  app = await electron.launch({ args: ["--no-sandbox", "."], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => { if (!/webgl/i.test(error.message)) problems.push(error.message); }); // No graphics card in CI.
  page.on("dialog", (dialog) => { dialogs.push(dialog.message()); void dialog.accept(); });
  await page.waitForFunction(() => window.__omnisynth);
}
const tool = (name, args = {}) => page.evaluate(([name, args]) => window.__omnisynth.tools(name, args), [name, args]);
const saved = () => page.locator('[data-testid="save-status"][data-state="saved"]').waitFor();
const cli = (name, args = {}) => execFileSync("node", ["cli/omnisynth.mjs", "call", name, "--args", JSON.stringify(args)], { env, encoding: "utf8" }).trim();
const volume = (value) => page.evaluate((value) => window.__omnisynth.tools("update_track", { id: "kick", volume: value }), value);
const tuning = (value) => [value?.system, value?.a4Hz];
const kick = (project) => project.tracks.find((track) => track.id === "kick").volume;

try {
  await launch();
  await page.getByTestId("mood-dance").click();
  await page.getByTestId("part-kick").waitFor();
  await saved();
  assert.equal(files().length, 1, "a song nobody named has a file");
  await openStudio(page);

  const name = page.getByTestId("song-name");
  await name.fill("Ghost Memo");
  await name.press("Enter");
  await page.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.title.endsWith("Ghost Memo.omnisynth"));
  assert.deepEqual(files(), ["Ghost Memo.omnisynth"], "the file follows the title");
  await page.screenshot({ path: join(out, "saved.png") });

  // The CLI sees the same project the window shows.
  const status = JSON.parse(cli("project_status"));
  assert.deepEqual([status.title, status.fileName, status.state], ["Ghost Memo", "Ghost Memo.omnisynth", "saved"]);
  assert.match(cli("list_projects"), /Ghost Memo\.omnisynth \[id: .*\(open\)/);
  cli("update_track", { id: "kick", volume: -11 });
  assert.match(cli("save_project"), /Saved to "Ghost Memo\.omnisynth"/);
  assert.equal(kick(read("Ghost Memo.omnisynth")), -11, "a change made from the CLI is in the file");
  assert.deepEqual({ ...JSON.parse(cli("get_project")), timestamp: 0 }, { ...read("Ghost Memo.omnisynth"), timestamp: 0 }, "the file holds exactly the open song");

  // New needs no warning, and undoing it goes back to the same file.
  await tool("play");
  await openMenu(page, "project-menu");
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.waitForFunction(() => window.__omnisynth.engine.tracks.size === 0);
  assert.deepEqual(dialogs, []);
  assert.equal(await page.getByTestId("save-status").count(), 0);
  await tool("add_track", { id: "lead", name: "Lead", instrument: "synth", notes: '["C4","-"]' });
  await saved();
  assert.deepEqual(files(), ["Ghost Memo.omnisynth", "Untitled.omnisynth"]);
  for (let n = 0; n < 2; n++) { await page.waitForFunction(() => !document.querySelector('[data-testid="undo"]').disabled); await page.getByTestId("undo").click(); await page.waitForTimeout(400); }
  await page.waitForFunction(() => window.__omnisynth.engine.tracks.has("kick"));
  await volume(-12);
  await page.waitForTimeout(1500);
  assert.equal(kick(read("Ghost Memo.omnisynth")), -12);
  assert.equal(read("Untitled.omnisynth").tracks.length, 0, "the new project kept its own undo");

  // A song's tuning is part of it: saved, kept in versions, and there after a quit and a crash.
  await tool("set_tuning", { system: "19-edo", a4Hz: 432 });
  await page.waitForTimeout(1500);
  assert.deepEqual(tuning(read("Ghost Memo.omnisynth").tuning), ["19-edo", 432]);

  // Clearing a song by mistake: the full one is still among its versions.
  await page.evaluate(() => { const { engine } = window.__omnisynth; for (const id of [...engine.tracks.keys()].slice(1)) engine.removeTrack(id); });
  await tool("set_tuning", { system: "12-tet", a4Hz: 440 });
  await tool("update_track", { id: "kick", volume: -13 });
  await page.waitForTimeout(1500);
  assert.equal(read("Ghost Memo.omnisynth").tracks.length, 1);
  await openMenu(page, "project-menu");
  await page.getByTestId("versions").click();
  const panel = page.getByTestId("project-files");
  await panel.locator("li button").first().waitFor();
  await page.screenshot({ path: join(out, "versions.png") });
  await panel.locator("li button").first().click();
  await page.waitForFunction(() => window.__omnisynth.engine.tracks.size > 1);
  await page.waitForTimeout(1500);
  assert.ok(read("Ghost Memo.omnisynth").tracks.length > 1, "the restored song is saved in the same file");
  assert.deepEqual(tuning(read("Ghost Memo.omnisynth").tuning), ["19-edo", 432], "an earlier version brings its tuning back");
  assert.match(cli("list_project_versions"), /"Ghost Memo", 1 tracks/);

  // Someone approving another app's request sees which song they would get.
  const untitled = /^Untitled\.omnisynth \[id: ([^\]]+)/m.exec(cli("list_projects"))[1];
  await page.evaluate(() => { window.__confirm = window.confirm; window.confirm = (message) => { window.__asked = message; return false; }; });
  const asked = async (name, args) => { const answer = await tool(name, { ...args, confirm: true }).catch(String); assert.match(answer, /Declined/); return page.evaluate(() => window.__asked); };
  assert.match(await asked("open_project", { id: untitled }), /open “Untitled\.omnisynth” from .*Projects in place of/);
  const version = cli("list_project_versions").split(" ")[0];
  assert.match(await asked("restore_project_version", { version }), /the version of “Ghost Memo” from .* \(\d+ tracks\)/);
  // The same through the CLI, which asks before the tool runs.
  assert.throws(() => cli("open_project", { id: untitled, confirm: true }), /Declined/);
  assert.match(await page.evaluate(() => window.__asked), /bridge client wants to open “Untitled\.omnisynth” from /);
  assert.throws(() => cli("restore_project_version", { version, confirm: true }), /Declined/);
  assert.match(await page.evaluate(() => window.__asked), /the version of “Ghost Memo” from /);
  await page.evaluate(() => { window.confirm = window.__confirm; });

  // Switching lists while the first is still loading shows the second.
  const choose = (...actions) => app.evaluate(({ BrowserWindow }, actions) => { for (const action of actions) BrowserWindow.getAllWindows()[0].webContents.send("project:action", action); }, actions); // As the File menu does.
  await choose("open", "versions");
  await panel.getByRole("heading", { name: "Earlier versions" }).waitFor();
  await panel.getByText("Ghost Memo · 1 track", { exact: true }).waitFor();
  await choose("versions", "open");
  await panel.getByText("Untitled", { exact: true }).waitFor();

  // A library song from before autosave is still reachable.
  await page.evaluate(() => { const { version, ...song } = { version: 3, name: "Old library song", timestamp: 1, bpm: 90, tracks: [], sections: [], arrangement: [] }; localStorage.setItem("omnisynth.song.old", JSON.stringify({ version, ...song })); localStorage.setItem("omnisynth.songs", JSON.stringify(["omnisynth.song.old"])); });
  await page.keyboard.press("Escape");
  await openMenu(page, "project-menu");
  await page.getByRole("button", { name: "Open…", exact: true }).click();
  await panel.getByText("Old library song").waitFor();
  await panel.getByText("Untitled", { exact: true }).waitFor();
  await page.screenshot({ path: join(out, "open.png") });
  await panel.getByText("Untitled", { exact: true }).click();
  await page.waitForFunction(() => window.__omnisynth.engine.tracks.size === 0);
  await openMenu(page, "project-menu");
  await page.getByRole("button", { name: "Open…", exact: true }).click();
  await panel.getByText("Ghost Memo").click();
  await page.waitForFunction(() => window.__omnisynth.engine.tracks.has("kick"));
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByTestId("publish").waitFor();
  await page.screenshot({ path: join(out, "publish.png") });
  await page.getByRole("button", { name: "Get a link without publishing" }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Project link"]')?.value.startsWith("https://share.omnisynth.music/project/#p="));
  await page.getByTestId("publish").getByRole("button", { name: "Close" }).click();

  // Quit in the same moment as an edit.
  await volume(-14);
  await app.close();
  assert.equal(kick(read("Ghost Memo.omnisynth")), -14, "quitting saves the last edit");

  await launch();
  await page.waitForFunction(() => window.__omnisynth.engine.tracks.has("kick"));
  assert.equal(JSON.parse(await tool("project_status")).fileName, "Ghost Memo.omnisynth", "the same project is open again");
  assert.deepEqual(tuning(await page.evaluate(() => window.__omnisynth.engine.tuning)), ["19-edo", 432], "the tuning is there after a quit");
  await openStudio(page);

  // The app dies just after an edit. Browser storage would still be seconds from reaching the disk.
  await volume(-15);
  await tool("set_tuning", { a4Hz: 442 });
  await page.waitForTimeout(700);
  const gone = new Promise((resolve) => app.process().once("exit", resolve));
  app.process().kill("SIGKILL");
  await gone;
  const afterCrash = kick(read("Ghost Memo.omnisynth"));
  await launch();
  await page.waitForFunction(() => window.__omnisynth.engine.tracks.has("kick"));
  const recovered = await page.evaluate(() => window.__omnisynth.engine.trackMixValue("kick", "volume"));
  assert.deepEqual(tuning(await page.evaluate(() => window.__omnisynth.engine.tuning)), ["19-edo", 442], "a crash keeps the last tuning");
  console.log(`after the crash the file had ${afterCrash} dB and the app reopened with ${recovered} dB`);

  // Changed by something else while closed: that is what opens.
  await tool("save_project");
  await app.close();
  const edited = read("Ghost Memo.omnisynth");
  edited.bpm = 77;
  writeFileSync(join(folder, "Ghost Memo.omnisynth"), JSON.stringify(edited));
  await launch();
  await page.waitForFunction(() => window.__omnisynth.engine.bpm === 77);
  assert.deepEqual(files(), ["Ghost Memo.omnisynth", "Untitled.omnisynth"], "no stray copies");

  // A big song: how long a save holds up the thread that also schedules notes.
  const cost = await page.evaluate(async () => {
    const { engine, tools } = window.__omnisynth;
    const notes = Array.from({ length: 256 }, (_, i) => i % 2 ? { rest: true } : { note: ["C4", "E4", "G4"], duration: "8n", velocity: 0.5, prob: 0.9 });
    for (let n = 0; n < 12; n++) await tools("add_track", { id: `big${n}`, name: `Big ${n}`, instrument: "synth", notes: JSON.stringify(notes) });
    const started = performance.now();
    const json = JSON.stringify({ ...engine.exportSong("big"), timestamp: 0 });
    return { ms: Math.round((performance.now() - started) * 10) / 10, kb: Math.round(json.length / 1024) };
  });
  console.log(`capturing a ${cost.kb} KB song takes ${cost.ms} ms`);
  assert.equal(recovered, -15, "a crash keeps the last edit");
  assert.deepEqual(problems, []);
  assert.deepEqual(dialogs, []);
  console.log("PASS songs save themselves, follow their title, and survive New, clearing, quitting, a crash and outside changes");
} catch (error) {
  await page?.screenshot({ path: join(out, "failure.png") }).catch(() => {});
  console.error({ problems, dialogs, files: files() });
  throw error;
} finally { await app.close().catch(() => {}); }
