/**
 * Measures what effects cost the audio thread, one at a time and in a dense song.
 *
 *   node scripts/fx-bench.mjs [--song songs/x.omnisynth.json] [--arrangement drop2,final]
 *     [--seconds 20] [--rounds 3] [--only filter,eq] [--save before.json] [--compare before.json]
 *
 * --compare also checks that both builds make the same sound. Save both files with
 * the same --only, because reverb is made from a shared stream of random numbers.
 */
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "vite";
import { chromium } from "playwright-core";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values } = parseArgs({ options: {
  song: { type: "string" }, arrangement: { type: "string" }, seconds: { type: "string", default: "20" }, rounds: { type: "string", default: "3" },
  only: { type: "string" }, save: { type: "string" }, compare: { type: "string" }, browser: { type: "string" },
} });
const seconds = Number(values.seconds), rounds = Number(values.rounds), COPIES = 8;

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const samples = (list) => list.map((text) => new Float32Array(new Uint8Array(Buffer.from(text, "base64")).buffer));
/** How far apart two renders are, in dB below the first one. */
function difference(a, b) {
  let signal = 0, error = 0;
  a.forEach((channel, c) => channel.forEach((v, i) => { signal += v * v; error += (v - b[c][i]) ** 2; }));
  return error === 0 ? -Infinity : 10 * Math.log10(error / Math.max(signal, 1e-12));
}

const outDir = mkdtempSync(join(tmpdir(), "fx-bench-"));
await build({ configFile: false, root: join(ROOT, "scripts", "fx-bench"), base: "./", logLevel: "error", build: { outDir, emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 8000 } });
const server = createServer((req, res) => {
  const path = resolve(outDir, `.${new URL(req.url, "http://x").pathname.replace(/\/$/, "/index.html")}`);
  if (!path.startsWith(outDir + sep)) return res.writeHead(403).end();
  try {
    const body = readFileSync(path);
    res.writeHead(200, { "content-type": { ".html": "text/html", ".js": "text/javascript" }[extname(path)] ?? "application/octet-stream" }).end(body);
  } catch { res.writeHead(404).end(); }
}).listen(0, "127.0.0.1");
await new Promise((done) => server.once("listening", done));
const browser = await chromium.launch(values.browser ? { executablePath: values.browser } : {});
const out = { effects: {}, song: null, pcm: {} };
try {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error("page error:", error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction("window.benchReady", undefined, { timeout: 60_000 });
  const before = values.compare ? JSON.parse(readFileSync(values.compare, "utf8")) : null;

  const runFx = async (fx, keep) => {
    const loads = [];
    let last;
    for (let i = 0; i < rounds; i++) { last = await page.evaluate(([f, c, s, k]) => window.benchFx(f, c, s, k), [fx, COPIES, 10, keep]); loads.push(last.load); }
    return { ...last, load: median(loads) };
  };
  if (values.only !== "none") {
    const types = values.only?.split(",") ?? await page.evaluate(() => window.effectTypes);
    const empty = await runFx([]);
    for (const type of types) {
      const r = await runFx([{ type }], type);
      const row = { percent: (r.load - empty.load) / COPIES * 100, nodes: (r.nodes - empty.nodes) / COPIES };
      out.effects[type] = row;
      out.pcm[type] = await page.evaluate((k) => window.pcm(k), type);
      const old = before?.effects[type];
      console.log(`${type.padEnd(14)} ${row.percent.toFixed(3)}% of a core, ${row.nodes} nodes${old ? `  (was ${old.percent.toFixed(3)}%, sound differs by ${difference(samples(before.pcm[type]), samples(out.pcm[type])).toFixed(0)} dB)` : ""}`);
    }
  }
  if (!values.only) {
    // These two would need more audio worklets than a song may have.
    const all = (await page.evaluate(() => window.effectTypes)).filter((type) => type !== "freeverb" && type !== "bitcrusher");
    const empty = await runFx([]), off = await runFx(all.map((type) => ({ type, bypass: true })));
    console.log(`${all.length} bypassed effects on one track: ${((off.load - empty.load) / COPIES * 100).toFixed(3)}% of a core`);
  }
  if (values.song) {
    const song = JSON.parse(readFileSync(values.song, "utf8"));
    if (values.arrangement) song.arrangement = values.arrangement.split(",");
    const loads = [];
    let last;
    for (let i = 0; i < rounds; i++) { last = await page.evaluate(([s, n]) => window.benchSong(s, n, "song"), [song, seconds]); loads.push(last.load); }
    out.song = { percent: median(loads) * 100, all: loads.map((v) => +(v * 100).toFixed(2)), nodes: last.nodes, kinds: last.kinds, peak: last.peak };
    out.pcm.song = await page.evaluate(() => window.pcm("song"));
    console.log(`song ${out.song.percent.toFixed(1)}% of a core (${out.song.all.join(", ")}), ${out.song.nodes} nodes, peak ${out.song.peak.toFixed(2)}`, JSON.stringify(out.song.kinds));
    if (before?.song) console.log(`  was ${before.song.percent.toFixed(1)}%, sound differs by ${difference(samples(before.pcm.song), samples(out.pcm.song)).toFixed(0)} dB`);
  }
  if (values.save) writeFileSync(values.save, JSON.stringify(out));
} finally {
  await browser.close();
  server.close();
  rmSync(outDir, { recursive: true, force: true });
}
