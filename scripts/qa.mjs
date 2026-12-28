#!/usr/bin/env node
/**
 * QA driver: attaches to a running OmniSynth (launched with OMNISYNTH_QA_PORT)
 * over the Chrome DevTools Protocol and runs a named scenario, printing
 * console errors and saving screenshots to /tmp/omnisynth-qa/.
 *
 *   OMNISYNTH_QA_PORT=9333 electron .            # or the packaged app binary
 *   node scripts/qa.mjs smoke|generate|edit|all [--port 9333]
 */
import { chromium } from "playwright-core";
import { openMenu, openStudio } from "./open-studio.mjs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
// The first positional argument that is not the value of --port/--prompt/--files.
const optionValues = new Map();
let positionalScenario;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg.startsWith("--")) {
    if (!["--port", "--prompt", "--files"].includes(arg)) throw new Error(`Unknown option: ${arg}`);
    const value = args[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`${arg} requires a value`);
    optionValues.set(arg, value);
    i++;
  } else if (positionalScenario === undefined) {
    positionalScenario = arg;
  }
}
const VALID_SCENARIOS = new Set(["smoke", "generate", "edit", "attach", "engine", "all"]);
const scenario = positionalScenario ?? "smoke";
if (!VALID_SCENARIOS.has(scenario)) {
  throw new Error(`Unknown QA scenario "${scenario}". Expected one of: ${[...VALID_SCENARIOS].join(", ")}`);
}
const rawPort = (optionValues.get("--port") ?? process.env.OMNISYNTH_QA_PORT ?? "9333").trim();
if (!/^[1-9]\d{0,4}$/.test(rawPort) || Number(rawPort) > 65535) {
  throw new Error(`Invalid QA port: ${rawPort}`);
}
const port = rawPort;
const outDir = mkdtempSync(join(tmpdir(), "omnisynth-qa-"));

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const pages = browser.contexts().flatMap((context) => context.pages());
if (pages.length === 0) {
  await browser.close();
  throw new Error(`No pages available on port ${port}; is the app running with OMNISYNTH_QA_PORT?`);
}
const page = pages.find((p) => p.url().includes("index.html")) ?? pages[0];
const errors = [];
page.on("console", (m) => {
  if (m.type() === "error" || m.type() === "warning") errors.push(`[${m.type()}] ${m.text()}`);
});
page.on("pageerror", (e) => errors.push(`[pageerror] ${e.message}`));

await openStudio(page);
const t = (id) => page.getByTestId(id);
const shot = async (name) => {
  const path = `${outDir}/${name}.png`;
  await page.screenshot({ path });
  console.log(`screenshot ${path}`);
};
const state = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__omnisynth?.engine.getState() ?? null)));

async function smoke() {
  await page.waitForSelector('[data-testid="app"]', { timeout: 15000 });
  console.log("title:", await page.title());
  await shot("01-launch");
  const providers = await page.evaluate(() => window.omnisynth?.providers.detect());
  console.log(
    "providers:",
    JSON.stringify(
      providers?.map((p) => ({ id: p.id, ok: p.authenticated, src: p.source, note: p.note })),
      null,
      1,
    ),
  );
  await openMenu(page, "more-menu");
  await t("settings").click();
  await page.waitForSelector('[data-testid="settings-modal"]');
  await shot("02-settings");
  await t("settings-close").click();
  // Add an empty track and draw a few steps.
  const existingTrackIds = await page.locator('[data-testid^="track-"]').evaluateAll((els) =>
    els.map((el) => el.getAttribute("data-testid")),
  );
  await t("add-track").click();
  const newTrackId = await page.waitForFunction(
    (ids) => {
      const track = [...document.querySelectorAll('[data-testid^="track-"]')].find(
        (el) => !ids.includes(el.getAttribute("data-testid")),
      );
      return track?.getAttribute("data-testid") ?? false;
    },
    existingTrackIds,
  );
  const steps = page.getByTestId(await newTrackId.jsonValue()).locator(".step");
  for (const i of [0, 4, 8, 12]) await steps.nth(i).click();
  await t("play").click();
  await page.waitForTimeout(1500);
  const playing = await page.evaluate(() => document.querySelector('[data-testid="play"]')?.classList.contains("playing"));
  console.log("playing:", playing);
  if (!playing) throw new Error("playback did not start");
  await shot("03-track-playing");
  await t("play").click();
}

async function generate() {
  await page.waitForSelector('[data-testid="app"]', { timeout: 15000 });
  const prompt = args.includes("--prompt")
    ? args[args.indexOf("--prompt") + 1]
    : "Dark, driving 134 BPM acid techno with a rubbery 303 line, tight kick, offbeat hats, a short intro into a drop and an eerie break. Visuals: strobing magenta on black.";
  await t("prompt").fill(prompt);
  const logBefore = await page.locator('[data-testid="conversation"] .chat-message, [data-testid="conversation"] .chat-activity').count();
  await t("generate").click();
  const started = Date.now();
  let sawBusy = false;
  // Wait until the run finishes (Generate button returns) or 6 minutes pass.
  while (Date.now() - started < 360000) {
    await page.waitForTimeout(2000);
    const busy = await page.locator('[data-testid="cancel"]').count();
    if (busy) sawBusy = true;
    const log = await page.locator('[data-testid="conversation"] .chat-message, [data-testid="conversation"] .chat-activity').allInnerTexts();
    const last = log[log.length - 1];
    if (last) process.stdout.write(`\r${String(log.length).padStart(3)} ${last.slice(0, 110).padEnd(110)}`);
    if (!busy) break;
  }
  console.log();
  // A run that never showed Cancel and added nothing to the conversation never started;
  // a fast run can finish between samples, so new conversation entries also count.
  const logAfter = await page.locator('[data-testid="conversation"] .chat-message, [data-testid="conversation"] .chat-activity').count();
  if (!sawBusy && logAfter <= logBefore) throw new Error("generation never started (no Cancel button appeared); see the conversation log");
  const log = await page.locator('[data-testid="conversation"] .chat-message, [data-testid="conversation"] .chat-activity').allInnerTexts();
  console.log("--- run log ---");
  for (const l of log) console.log(l);
  const tracks = await page.locator('[data-testid^="track-"]').count();
  const section = await page
    .locator('[data-testid="current-section"]')
    .textContent()
    .catch(() => null);
  console.log("tracks:", tracks, "section:", section);
  const st = await state();
  console.log("brief:", JSON.stringify(await page.evaluate(() => window.__omnisynth?.store.brief())));
  console.log("state:", JSON.stringify({ bpm: st?.bpm, key: st?.key, scale: st?.scale, tracks: st?.tracks.map((t) => `${t.id}:${t.instrument}:${t.stepCount}`), arrangement: st?.arrangement }));
  await shot("04-generated");
}

async function edit() {
  await page.waitForSelector('[data-testid="app"]', { timeout: 15000 });
  const first = page.locator('[data-testid^="track-"]').first();
  const id = await first.getAttribute("data-testid");
  console.log("editing", id);
  await first.locator(".chip", { hasText: "M" }).click();
  await page.waitForTimeout(300);
  await first.locator(".chip", { hasText: "M" }).click();
  await first.locator(".fader").fill("-20");
  await first.locator(".step").nth(2).click();
  await t("bpm").fill("140");
  await t("bpm").press("Enter");
  await page.waitForTimeout(500);
  await shot("05-edited");
}

async function attach() {
  // The native dialog can't be automated, and preload only grants trusted OS drops.
  // Dispatch a trusted drag-and-drop through CDP so preload receives event.isTrusted === true
  // and real file paths via Electron webUtils.getPathForFile().
  await page.waitForSelector('[data-testid="composer"]', { timeout: 15000 });
  const paths = args.includes("--files") ? args[args.indexOf("--files") + 1].split(",") : ["/tmp/omnisynth-qa/assets/mood.png", "/tmp/omnisynth-qa/assets/ref.wav", "/tmp/omnisynth-qa/assets/notes.md"];
  const box = await page.getByTestId("composer").boundingBox();
  if (!box) throw new Error("composer element has no bounding box");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const data = { items: [], files: paths, dragOperationsMask: 1 };
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.dispatchDragEvent", { type: "dragEnter", x, y, data });
    await cdp.send("Input.dispatchDragEvent", { type: "dragOver", x, y, data });
    await cdp.send("Input.dispatchDragEvent", { type: "drop", x, y, data });
  } finally {
    await cdp.detach();
  }
  await page.waitForSelector(".attachment");
  console.log("attached:", await page.locator(".attachment").allTextContents());
  await shot("07-attachments");
  await generate();
}

async function engineScenario() {
  // Drive the tool executor directly (no LLM): FX chains, params, mods, automation, evolution, odd meter, visualizer.
  await page.waitForSelector('[data-testid="app"]', { timeout: 15000 });
  await page.evaluate(() => window.__omnisynth.engine.clear());
  const calls = [
    ["set_bpm", { bpm: 132 }],
    ["set_key", { key: "F", scale: "minor" }],
    [
      "create_patch",
      {
        id: "acid",
        type: "MonoSynth",
        oscillator_type: "sawtooth",
        filter_frequency: 300,
        filter_q: 6,
        filter_envelope_octaves: 4,
        portamento: 0.04,
        effects: JSON.stringify([
          { type: "distortion", distortion: 0.25, wet: 0.4 },
          { type: "delay", delayTime: "8n.", feedback: 0.3, wet: 0.2 },
        ]),
      },
    ],
    ["add_track", { id: "kick", name: "Kick", instrument: "kick", volume: -5, subdivision: "16n", notes: JSON.stringify([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]) }],
    [
      "add_track",
      {
        id: "hats",
        name: "Hats",
        instrument: "hihat",
        volume: -12,
        subdivision: "16n",
        notes: JSON.stringify([0, 0, { hit: true, velocity: 0.7 }, 0, 0, 0, { hit: true, velocity: 0.9, ratchet: 2 }, 0, 0, 0, { hit: true, prob: 0.6 }, 0, 0, 0, { hit: true, cond: "2:2" }, 0]),
      },
    ],
    [
      "add_track",
      {
        id: "bass",
        name: "Acid",
        instrument: "acid",
        volume: -8,
        subdivision: "16n",
        notes: JSON.stringify(["F1", "-", "F1", "Ab1", "-", "F1", "-", "C2", "F1", "-", "Eb2", "-", "F1", "-", "Ab1", "-"]),
        fx: JSON.stringify([{ type: "filter", frequency: 700, Q: 3 }]),
      },
    ],
    ["add_track", { id: "pad", name: "Pad", instrument: "dark-pad", volume: -14, subdivision: "4n", notes: JSON.stringify([{ note: ["F3", "Ab3", "C4"], duration: "1m" }, "-", "-", "-"]) }],
    [
      "set_master_fx",
      {
        fx: JSON.stringify([
          { type: "compressor", threshold: -14, ratio: 3 },
          { type: "saturation", order: 3, wet: 0.15 },
          { type: "limiter", threshold: -1 },
        ]),
      },
    ],
    ["list_params", { track_id: "bass" }],
    ["add_modulation", { id: "wobble", source: JSON.stringify({ type: "lfo", rate: "2m", shape: "sine" }), target: "bass.fx.2.frequency", offset: 900, depth: 700 }],
    ["add_modulation", { id: "duck", source: JSON.stringify({ type: "follower", track: "kick", invert: true }), target: "pad.volume", offset: -22, depth: 8 }],
    ["add_modulation", { id: "hat-pan", source: JSON.stringify({ type: "random", rate: "8n", smooth: 0.5 }), target: "hats.pan", offset: -0.6, depth: 1.2 }],
    ["automate_param", { path: "master.fx.1.wet", from: 0.05, to: 0.5, bars: 4 }],
    [
      "set_evolution",
      {
        track_id: "hats",
        rules: JSON.stringify([
          {
            id: "drift",
            every: 1,
            ops: [
              { type: "markov", order: 2, temperature: 1.3 },
              { type: "stutter", probability: 0.2 },
            ],
            min_density: 0.2,
            max_density: 0.6,
          },
        ]),
      },
    ],
    [
      "set_evolution",
      {
        track_id: "bass",
        rules: JSON.stringify([
          {
            id: "ca",
            every: 2,
            ops: [
              { type: "cellular", rule: 110 },
              { type: "transpose_scale", random: true },
              { type: "param_walk", path: "bass.synth.filterEnvelope.baseFrequency", step: 80, min: 200, max: 1200 },
            ],
            min_density: 0.3,
            max_density: 0.7,
          },
        ]),
      },
    ],
    ["create_section", { id: "a", name: "A", bars: 2 }],
    ["create_section", { id: "seven", name: "Seven", bars: 2, beats: 7, unit: 8, bpm: 140 }],
    ["set_arrangement", { sections: JSON.stringify(["a", "seven"]) }],
    ["evolve_now", { track_id: "hats" }],
    ["play", {}],
  ];
  for (const [n, a] of calls) {
    const res = await page.evaluate(
      async ([name, args]) => {
        try {
          return await window.__omnisynth.tools(name, args);
        } catch (e) {
          return `THROW: ${e.message}`;
        }
      },
      [n, a],
    );
    const text = String(res);
    console.log(`${n}: ${text.split("\n").slice(0, 3).join(" | ").slice(0, 220)}`);
    if (/^(?:Error:|THROW:)/.test(text)) throw new Error(`tool ${n} failed: ${text.slice(0, 200)}`);
  }
  await page.waitForTimeout(9000);
  const st = await page.evaluate(() => {
    const s = window.__omnisynth.engine.getState();
    return {
      bar: s.totalBars,
      section: s.currentSection,
      ts: window.__omnisynth.engine.activeTimeSignature(),
      mods: s.modulations.length,
      autos: s.automations.length,
      hats: s.tracks.find((t) => t.id === "hats")?.rules[0]?.fired,
      bass: s.tracks.find((t) => t.id === "bass")?.rules[0]?.fired,
      playing: s.isPlaying,
      cutoff: window.__omnisynth.engine.getParam("bass.synth.filterEnvelope.baseFrequency"),
    };
  });
  console.log("after 9s:", JSON.stringify(st));
  await shot("08-engine");
  await page.keyboard.press("f");
  await page.waitForSelector('[data-testid="exit-visualizer"]');
  await page.waitForTimeout(800);
  await shot("09-visualizer");
  console.log("visualizer:", await page.getAttribute('[data-testid="app"]', "data-view"));
  await page.keyboard.press("Escape");
  await page.waitForSelector('[data-testid="transport"]');
  await page.evaluate(() => window.__omnisynth.engine.stop());
}

const scenarios = {
  smoke,
  generate,
  edit,
  attach,
  engine: engineScenario,
  all: async () => {
    await smoke();
    await generate();
    await edit();
  },
};
try {
  if (!Object.hasOwn(scenarios, scenario)) throw new Error(`Unknown QA scenario "${scenario}"`);
  await scenarios[scenario]();
} finally {
  if (errors.length) {
    console.log("--- console errors/warnings ---");
    for (const e of errors.slice(0, 40)) console.log(e);
  } else console.log("no console errors");
  await browser.close();
}
