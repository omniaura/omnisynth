// Opens a shared song the way a friend would: on a phone, from a link, then sends a changed one back.
// Needs `bun run build:web`. Usage: node scripts/share-smoke.mjs [output folder]
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { chromium } from "playwright-core";
import { fromLink, projectLink } from "../shared/project.ts";

const out = process.argv[2] || ".tmp/share-qa";
mkdirSync(out, { recursive: true });
const steps = (marks, step) => [...marks].map((mark) => mark === "x" ? step : { rest: true });
const song = {
  version: 3, name: "Rainy day", timestamp: 0, bpm: 78, timeSignature: [4, 4], key: "D", scale: "dorian", customPatches: [], masterFx: [], modulations: [],
  tracks: [
    ["kick", "Soft drum", "real-kick", steps("x.......x.x.....", { hit: true, velocity: 0.8 })], ["snare", "Snappy drum", "real-snare", steps("....x.......x...", { hit: true, velocity: 0.6 })],
    ["shaker", "Shaker", "real-shaker", steps("xxxxxxxxxxxxxxxx", { hit: true, velocity: 0.5 })], ["keys", "Piano", "real-piano", steps("x.........x.....", { note: ["D3", "F3", "A3", "C4"], duration: "2n", velocity: 0.6 })],
    ["bass", "Warm bass", "sub-sine", steps("x.....x...x.....", { note: "D2", duration: "8n", velocity: 0.7 })],
    ["bells", "Little bells", "bell-dx-ep", steps("....x..x....x...", { note: "A4", duration: "4n", velocity: 0.6 })],
  ].map(([id, name, instrument, notes]) => ({ id, name, instrument, volume: -8, pan: 0, muted: false, solo: false, rules: [], seed: notes, pattern: { subdivision: "16n", notes } })),
  // The song opens on a quiet section where the drums rest and the tune has not arrived yet.
  sections: [{ id: "a", name: "Groove", bars: 4, trackPatterns: { kick: [{ rest: true }], snare: [{ rest: true }], shaker: [{ rest: true }], bells: [{ rest: true }] } }, { id: "b", name: "Return", bars: 4, trackPatterns: {} }], arrangement: ["a", "b"],
};
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };
const server = createServer((request, response) => {
  const path = new URL(request.url, "http://local").pathname;
  const file = path.startsWith("/workstation/") ? join("dist-web", path.slice(13)) : join("dist-web", "index.html");
  if (path.includes("..") || !existsSync(file) || statSync(file).isDirectory()) { response.writeHead(404); response.end(); return; }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  response.end(readFileSync(file));
}).listen(0, "127.0.0.1");
await new Promise((ready) => server.once("listening", ready));
const base = `http://127.0.0.1:${server.address().port}`;
const local = (link) => link.replace("https://share.omnisynth.music", base);
const browser = await chromium.launch(process.env.OMNISYNTH_CHROMIUM ? { executablePath: process.env.OMNISYNTH_CHROMIUM } : { channel: "chrome" });
try {
  const context = await browser.newContext({ viewport: { width: 375, height: 667 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await context.addInitScript(() => {
    navigator.share = async (data) => { window.__shared = data; };
    // Listen to what reaches the speakers.
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (target, ...rest) {
      if (target instanceof AudioDestinationNode && !(target.context instanceof OfflineAudioContext)) { const tap = target.context.createAnalyser(); connect.call(this, tap); (window.__taps ??= []).push(tap); }
      return connect.call(this, target, ...rest);
    };
  });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  const loud = () => page.waitForFunction(() => (window.__taps ?? []).some((tap) => { const data = new Float32Array(tap.fftSize); tap.getFloatTimeDomainData(data); return data.some((value) => Math.abs(value) > 0.02); }), undefined, { timeout: 5000 });
  const fits = async (what) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${what} fits the screen`);

  await page.goto(local(await projectLink(song)));
  await page.getByRole("heading", { name: "Rainy day" }).waitFor();
  await page.getByTestId("listen-play").waitFor();
  assert.equal(await page.locator(".part").count(), 0, "only the song and play");
  assert.equal(await page.getByTestId("transport").count() + await page.locator(".transport").count(), 0, "no studio controls");
  await fits("the first screen");
  await page.screenshot({ path: join(out, "1-open.png") });
  const pressed = Date.now();
  assert.equal(await page.getByTestId("make-yours").count(), 0, "hear it first");
  await page.getByTestId("listen-play").tap();
  await loud();
  console.log(`sound ${Date.now() - pressed} ms after the tap`);
  const kick = page.getByTestId("part-kick").locator(".part-name");
  await kick.tap();
  await page.locator('[data-testid="part-kick"] .part-name[aria-pressed="false"]').waitFor({ timeout: 2000 });
  await page.screenshot({ path: join(out, "2-playing.png") });

  await page.getByTestId("make-yours").tap();
  assert.equal(await page.getByLabel("Name your version").inputValue(), "My Rainy day");
  assert.equal(await kick.getAttribute("aria-pressed"), "false", "what was already changed stays changed");
  assert.equal(await page.locator(".part-cells:visible").count(), 0, "no squares until someone asks");
  await page.getByTestId("new-beat").tap();
  await page.getByTestId("new-tune").tap();
  await page.getByRole("button", { name: "Faster" }).tap();
  await loud();
  await page.waitForTimeout(300);
  await fits("the remix screen");
  await page.screenshot({ path: join(out, "3-yours.png") });
  await page.getByRole("button", { name: "Change it by hand" }).tap();
  await page.getByTestId("part-shaker").getByRole("button", { name: "Beat 2", exact: true }).tap();
  await fits("the squares");
  await page.screenshot({ path: join(out, "4-by-hand.png") });
  await page.getByTestId("send-yours").tap();
  const shared = await page.waitForFunction(() => window.__shared).then((handle) => handle.jsonValue());
  const copy = await fromLink(shared.url);
  assert.deepEqual([copy.name, copy.bpm, copy.tracks[0].muted], ["My Rainy day", 84, true], "the link carries the changes");
  const shape = (project, parts) => parts.map((i) => project.tracks[i].pattern.notes.map((step) => [Boolean(step.rest), step.note]));
  assert.notDeepEqual(shape(copy, [0, 1]), shape(song, [0, 1]), "the new beat is in the link");
  assert.notDeepEqual(shape(copy, [5]), shape(song, [5]), "the new tune is in the link");
  const [opening, back] = copy.sections;
  assert.ok(opening.trackPatterns.bells.some((step) => step.note), "the new tune is heard from the opening section");
  assert.ok(["kick", "snare"].every((part) => opening.trackPatterns[part].every((step) => step.rest)), "and the quiet section keeps its drums out");
  assert.ok((back.trackPatterns.kick ?? copy.tracks[0].pattern.notes).some((step) => step.hit), "the new beat waits for its section");

  // The friend's friend opens that one.
  const next = await context.newPage();
  await next.goto(local(shared.url));
  await next.getByRole("heading", { name: "My Rainy day" }).waitFor();
  await next.goto("about:blank");

  await page.goto(`${base}/project/#p=broken`);
  // The page reloads itself when the address gets a different song.
  await page.getByRole("heading", { name: "This song didn’t open" }).waitFor();
  assert.deepEqual(problems, []);
  console.log("PASS a shared song plays, comes apart, and goes back changed");
} finally { await browser.close(); server.close(); }
