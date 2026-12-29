// compose against a local mock of Ditto Router: proves the check → repair →
// submit loop, the tool contract and the output file without spending credits.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

type Msg = { role: string; content: string | null; tool_calls?: unknown[]; tool_call_id?: string };
const requests: Array<{ auth?: string; body: { model: string; messages: Msg[]; tools: Array<{ function: { name: string } }> } }> = [];
const BROKEN = `setcpm(120/4)\nstack(s("sbd*4"), note("c3 e3").s("not_a_real_synth"))`;
const FIXED = `setcpm(120/4)\nstack(s("sbd*4").gain(0.7), note("<c3 e3 g3 b3>").s("triangle").gain(0.3))`;
const call = (id: string, name: string, args: Record<string, unknown>) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const script = [
  () => ({ content: null, tool_calls: [call("a", "check_strudel", { code: BROKEN })] }),
  () => ({ content: null, tool_calls: [call("b", "submit", { code: BROKEN, title: "Broken" })] }),
  () => ({ content: null, tool_calls: [call("c", "check_strudel", { code: FIXED }), call("d", "render_preview", { code: FIXED, seconds: 4 })] }),
  () => ({ content: null, tool_calls: [call("e", "submit", { code: FIXED, title: "Mock Groove", notes: "Kick and triangle arpeggio." })] }),
];
const body = (req: IncomingMessage) => new Promise<string>((ok) => {
  let s = "";
  req.on("data", (c) => (s += c));
  req.on("end", () => ok(s));
});
const server = createServer(async (req, res) => {
  if (!req.url?.endsWith("/chat/completions")) {
    res.statusCode = 404;
    res.end("{}");
    return;
  }
  const parsed = JSON.parse(await body(req));
  requests.push({ auth: req.headers.authorization, body: parsed });
  const step = script[Math.min(requests.length - 1, script.length - 1)]();
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ model: parsed.model, choices: [{ finish_reason: "tool_calls", message: { role: "assistant", ...step } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 } }));
});
const dir = mkdtempSync(join(tmpdir(), "omnisynth-compose-"));

before(async () => {
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  process.env.DITTO_ROUTER_BASE = `http://127.0.0.1:${port}`;
  process.env.OMNISYNTH_DITTO_KEY = "test-key-not-real";
});
after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

test("compose repairs errors from check before accepting a submission", async () => {
  const { compose } = await import("../../compose.ts");
  const out = join(dir, "mock.strudel");
  const report = await compose({ brief: "test groove", engine: "strudel", out, seconds: 4, bpm: 120, meter: [4, 4], seed: 1, render: join(dir, "mock.wav"), log: () => {} });
  assert.equal(report.ok, true, report.error);
  assert.equal(report.title, "Mock Groove");
  assert.equal(report.credential, "OMNISYNTH_DITTO_KEY");
  assert.equal(report.turns, 4);
  assert.equal(report.previews, 1);
  assert.ok(report.repairs >= 1);
  assert.equal(requests[0].auth, "Bearer test-key-not-real");
  const tools = requests[0].body.tools.map((t) => t.function.name).sort();
  assert.deepEqual(tools, ["check_strudel", "render_preview", "submit"]);
  const system = requests[0].body.messages[0].content ?? "";
  assert.match(system, /OmniSynth's electronic-music producer/);
  assert.match(system, /Strudel cookbook/);
  const user = requests[0].body.messages[1].content ?? "";
  assert.match(user, /setcpm\(120\/4\)/);
  assert.match(user, /exactly 2 cycles/);
  // The broken check and the broken submit both returned errors to the model.
  const toolReplies = requests[2].body.messages.filter((m) => m.role === "tool").map((m) => m.content ?? "");
  assert.equal(toolReplies.length, 2);
  for (const r of toolReplies) assert.match(r, /not_a_real_synth/);
  const file = readFileSync(out, "utf8");
  assert.match(file, /^\/\/ title: Mock Groove/);
  assert.ok(file.includes(FIXED));
  const rendered = report.render as { ok: boolean; output: { durationSec: number } };
  assert.equal(rendered.ok, true);
  assert.equal(rendered.output.durationSec, 4);
  assert.equal((report.analyze as { silent: boolean }).silent, false);
});

test("turn exhaustion can preserve the last checked draft without reporting submission", async () => {
  const { compose } = await import("../../compose.ts");
  const logs: string[] = [];
  requests.length = 0;
  const out = join(dir, "partial.strudel");
  const result = await compose({ brief: "test groove", engine: "strudel", out, seconds: 4,
    maxTurns: 3, keepDraft: true, render: join(dir, "unfinished.wav"), log: message => logs.push(message) });
  assert.equal(result.ok, false);
  assert.equal(result.draft, true);
  assert.equal(result.render, undefined);
  assert.match(result.error ?? "", /unfinished draft/);
  assert.ok(readFileSync(out, "utf8").includes(FIXED));
  assert.ok(logs.some(line => line.includes("Producer turn 3/3")));
  assert.match(requests[2].body.messages.at(-1)?.content ?? "", /Final turn/);
});

test("Tone accepts a structured song for check, preview and submission", async () => {
  const { compose } = await import("../../compose.ts");
  const song = JSON.parse(readFileSync(new URL("../fixtures/meter-tempo-click.omnisynth.json", import.meta.url), "utf8"));
  const out = join(dir, "structured.omnisynth.json");
  requests.length = 0;
  script.splice(0, script.length,
    () => ({ content: null, tool_calls: [call("a", "check_song", { song }), call("b", "render_preview", { song, seconds: 2 })] }),
    () => ({ content: null, tool_calls: [call("c", "submit", { song, title: "Click" })] }),
  );
  const result = await compose({ brief: "meter change", engine: "tone", out, seconds: 9,
    maxTurns: 2, log: () => {} });
  assert.equal(result.ok, true, result.error);
  const replies = requests[1].body.messages.filter(m => m.role === "tool");
  assert.equal(replies.length, 2);
  for (const reply of replies) assert.equal(JSON.parse(reply.content!).ok, true);
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")).sections, song.sections);
});

test("a preview tells the producer which sounds did not play", async () => {
  const { compose } = await import("../../compose.ts");
  requests.length = 0;
  script.splice(0, script.length,
    () => ({ content: null, tool_calls: [call("a", "render_preview", { code: BROKEN, seconds: 2 })] }),
    () => ({ content: null, tool_calls: [call("b", "submit", { code: FIXED, title: "Fixed" })] }),
  );
  await compose({ brief: "test groove", engine: "strudel", out: join(dir, "dropped.strudel"), seconds: 4, maxTurns: 2, log: () => {} });
  const reply = JSON.parse(requests[1].body.messages.find((m) => m.role === "tool")!.content!);
  assert.match(JSON.stringify(reply.dropped), /not_a_real_synth/);
});
