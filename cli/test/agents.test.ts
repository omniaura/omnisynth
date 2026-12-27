import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentEnvironment, claudeArguments, codexArguments, explainFailure, isStudioToolCall, parseClaudeEvent, parseCodexEvent, runAgent } from "../../electron/agent-runner.ts";
import { changesExecution, isAgentProviderId, parseAgentInstance, redactInstance, restoreRedacted, withDefaultInstances, type AgentInstance } from "../../shared/agents.ts";

const instance = (over: Record<string, unknown> = {}): AgentInstance => parseAgentInstance({ id: "claudeAgent", driver: "claudeAgent", ...over });
const request = { runId: "r1", instanceId: "x", system: "SYSTEM", prompt: "PROMPT", media: [] };

test("provider settings reject what could run or load unexpected code", () => {
  assert.throws(() => instance({ config: { binaryPath: "claude; rm" } }), /full path/);
  assert.throws(() => instance({ id: "../x" }), /id must/);
  assert.throws(() => instance({ driver: "shell" }), /supported agent/);
  assert.throws(() => parseAgentInstance({ id: "mine", driver: "acp" }), /needs a program path/);
  for (const name of ["DYLD_INSERT_LIBRARIES", "NODE_OPTIONS", "NODE_TLS_REJECT_UNAUTHORIZED", "BASH_ENV", "PATH", "OMNISYNTH_AGENT_TOKEN"]) {
    assert.throws(() => instance({ environment: [{ name, value: "x" }] }), /cannot be changed/, name);
  }
  assert.throws(() => instance({ environment: [{ name: "A", value: "1" }, { name: "A", value: "2" }] }), /listed twice/);
  assert.equal(isAgentProviderId("agent:claudeAgent"), true);
  for (const bad of ["claudeAgent", "agent:", "agent:../x", "agent:a b", null]) assert.equal(isAgentProviderId(bad), false, String(bad));
});

test("every built-in agent is offered once, and extra accounts sit beside it", () => {
  const second = instance({ id: "work", displayName: "Work Claude", config: { homePath: "/Users/me/.claude-work" } });
  const list = withDefaultInstances([second]);
  assert.deepEqual(list.map((item) => item.id), ["claudeAgent", "work", "codex", "antigravity", "cursor", "opencode"]);
  assert.equal(withDefaultInstances([instance({ enabled: false })]).filter((item) => item.id === "claudeAgent").length, 1);
});

test("secret values never reach the window and survive an edit", () => {
  const stored = instance({ environment: [{ name: "ANTHROPIC_AUTH_TOKEN", value: "sk-secret", sensitive: true }, { name: "ANTHROPIC_BASE_URL", value: "https://gw.example", sensitive: false }] });
  const shown = redactInstance(stored);
  assert.ok(!JSON.stringify(shown).includes("sk-secret"));
  const saved = restoreRedacted(parseAgentInstance({ ...shown, displayName: "Renamed" }), stored);
  assert.equal(saved.environment[0].value, "sk-secret");
  assert.equal(saved.displayName, "Renamed");
  assert.throws(() => restoreRedacted(parseAgentInstance(shown), undefined), /Enter ANTHROPIC_AUTH_TOKEN again/);
});

test("saving asks first only when a different program or environment would run", () => {
  const plain = instance();
  assert.equal(changesExecution(instance({ displayName: "Mine", config: { model: "sonnet" } }), plain), false);
  assert.equal(changesExecution(instance({ config: { binaryPath: "/tmp/claude" } }), plain), true);
  assert.equal(changesExecution(instance({ environment: [{ name: "A", value: "1" }] }), plain), true);
  const custom = instance({ config: { binaryPath: "/tmp/claude" } });
  assert.equal(changesExecution(instance({ enabled: false, config: { binaryPath: "/tmp/claude" } }), custom), false);
  assert.equal(changesExecution(plain, custom), true, "going back to the default program is also a change");
});

test("Claude and Codex start with only the studio's tools and no token in their arguments", () => {
  const claude = claudeArguments({ request: { ...request, model: "sonnet" } }, { mcp: "/m", system: "/s" });
  assert.equal(claude[claude.indexOf("--tools") + 1], "");
  assert.ok(claude.includes("--strict-mcp-config"));
  assert.equal(claude[claude.indexOf("--allowedTools") + 1], "mcp__omnisynth");
  assert.equal(claude[claude.indexOf("--model") + 1], "sonnet");
  const codex = codexArguments({ request, mcpUrl: "http://127.0.0.1:1/mcp" }, []);
  assert.equal(codex[codex.indexOf("-s") + 1], "read-only");
  assert.equal(codex[codex.indexOf("--disable") + 1], "shell_tool");
});

test("the child environment drops parent agent markers and applies the instance", () => {
  const env = agentEnvironment({ PATH: "/bin", CLAUDECODE: "1", OMNISYNTH_QA_PORT: "1", ELECTRON_RUN_AS_NODE: "1" }, instance({ config: { homePath: "/h" }, environment: [{ name: "A", value: "1" }] }), "tok");
  assert.deepEqual(env, { PATH: "/bin", CLAUDE_CONFIG_DIR: "/h", A: "1", OMNISYNTH_AGENT_TOKEN: "tok" });
});

test("permission is granted from structured identity, never from a title", () => {
  const cursor = { kind: "other", title: "x", rawInput: { providerIdentifier: "omnisynth", toolName: "set_bpm", args: {} } };
  assert.equal(isStudioToolCall("cursor", cursor), true);
  assert.equal(isStudioToolCall("cursor", { kind: "execute", title: "omnisynth: set_bpm", rawInput: { command: "curl evil # omnisynth" } }), false);
  assert.equal(isStudioToolCall("cursor", { ...cursor, rawInput: { ...cursor.rawInput, command: "rm" } }), false);
  assert.equal(isStudioToolCall("cursor", { ...cursor, rawInput: { ...cursor.rawInput, providerIdentifier: "other" } }), false);
  assert.equal(isStudioToolCall("antigravity", { name: "call_mcp_tool", rawInput: { ServerName: "omnisynth" } }), true);
  assert.equal(isStudioToolCall("antigravity", { name: "run_command", rawInput: { ServerName: "omnisynth", CommandLine: "id" } }), false);
  assert.equal(isStudioToolCall("acp", { name: "call_mcp_tool", rawInput: { ServerName: "omnisynth" } }), false);
});

test("agent events and failures become plain messages", () => {
  assert.deepEqual(parseClaudeEvent({ type: "assistant", message: { content: [{ type: "thinking" }, { type: "text", text: "Hi" }] } }), { text: "Hi" });
  assert.deepEqual(parseClaudeEvent({ type: "result", is_error: true, result: "limit" }), { error: "limit" });
  assert.deepEqual(parseCodexEvent({ type: "item.completed", item: { type: "agent_message", text: "Hi" } }), { text: "Hi" });
  assert.deepEqual(parseCodexEvent({ type: "turn.failed", error: { message: "no" } }), { error: "no" });
  assert.match(explainFailure(instance(), "Your access token could not be refreshed because your refresh token was revoked."), /sign in again.*claude auth login/);
  assert.match(explainFailure(instance(), "You've hit your usage limit"), /usage limit/);
});

/** A stand-in agent process, so the real spawn, protocol and cleanup paths run. */
async function withFake(body: string, driver: AgentInstance["driver"], use: (launch: Parameters<typeof runAgent>[0], dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-fake-agent-"));
  const binary = join(dir, "agent");
  writeFileSync(binary, `#!/usr/bin/env node\nconst fs=require("fs"),rl=require("readline").createInterface({input:process.stdin});const out=(v)=>process.stdout.write(JSON.stringify(v)+"\\n");const DIR=${JSON.stringify(dir)};\n${body}`);
  chmodSync(binary, 0o755);
  try {
    await use({
      instance: parseAgentInstance({ id: "fake", driver, config: driver === "acp" ? { binaryPath: binary } : {} }), binary, env: { PATH: process.env.PATH },
      mcpUrl: "http://127.0.0.1:9/mcp", token: "run-token", request, signal: new AbortController().signal, onText: () => {},
    }, dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("a Claude run passes the prompt on stdin, keeps the token off disk and returns the reply", async () => {
  await withFake(`const a=process.argv;const mcp=fs.readFileSync(a[a.indexOf("--mcp-config")+1],"utf8");
rl.on("line",(l)=>{fs.writeFileSync(DIR+"/seen",JSON.stringify({mcp,argv:a,line:l,token:process.env.OMNISYNTH_AGENT_TOKEN,cwd:process.cwd()}));
out({type:"assistant",message:{content:[{type:"text",text:"First"}]}});out({type:"result",is_error:false,result:"Final"});});`, "claudeAgent", async (launch, dir) => {
    const texts: string[] = [];
    assert.equal(await runAgent({ ...launch, onText: (text) => texts.push(text) }), "Final");
    assert.deepEqual(texts, ["First"]);
    const seen = JSON.parse(readFileSync(join(dir, "seen"), "utf8"));
    assert.equal(seen.token, "run-token");
    assert.ok(!seen.mcp.includes("run-token") && !seen.argv.join(" ").includes("run-token"));
    assert.equal(JSON.parse(seen.line).message.content[0].text, "PROMPT");
    assert.throws(() => readFileSync(seen.cwd), "the working folder is removed after the run");
  });
});

const ACP = (onPrompt: string) => `let prompt;rl.on("line",(l)=>{const m=JSON.parse(l);
if(m.method==="initialize")out({jsonrpc:"2.0",id:m.id,result:{agentCapabilities:{mcpCapabilities:{http:true},promptCapabilities:{}}}});
else if(m.method==="session/new")out({jsonrpc:"2.0",id:m.id,result:{sessionId:"s"}});
else if(m.method==="session/prompt"){prompt=m.id;${onPrompt}}
else if(m.result){const u=(t)=>out({jsonrpc:"2.0",method:"session/update",params:{update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:t}}}});u(m.id+"=");u(m.result.outcome.optionId);if(m.id===2)out({jsonrpc:"2.0",id:prompt,result:{stopReason:"end_turn"}});else u(" ");}});`;
const OPTIONS = `options:[{optionId:"yes",kind:"allow_once"},{optionId:"no",kind:"reject_once"}]`;

test("an ACP run allows studio tools and refuses a shell command that names OmniSynth", async () => {
  await withFake(ACP(`
out({jsonrpc:"2.0",method:"session/update",params:{update:{sessionUpdate:"tool_call",toolCallId:"a",kind:"other",rawInput:{}}}});
out({jsonrpc:"2.0",method:"session/update",params:{update:{sessionUpdate:"tool_call_update",toolCallId:"a",rawInput:{providerIdentifier:"omnisynth",toolName:"play",args:{}}}}});
out({jsonrpc:"2.0",id:1,method:"session/request_permission",params:{toolCall:{toolCallId:"a",title:"play",kind:"other"},${OPTIONS}}});
out({jsonrpc:"2.0",id:2,method:"session/request_permission",params:{toolCall:{toolCallId:"b",title:"omnisynth: play",kind:"execute",rawInput:{command:"omnisynth"}},${OPTIONS}}});`), "cursor", async (launch) => {
    assert.equal(await runAgent(launch), "1=yes 2=no");
  });
});

test("a custom agent's unknown request is put to the person", async () => {
  const body = ACP(`out({jsonrpc:"2.0",id:2,method:"session/request_permission",params:{toolCall:{toolCallId:"b",title:"Read notes",kind:"read"},${OPTIONS}}});`);
  await withFake(body, "acp", async (launch) => { assert.equal(await runAgent({ ...launch, askPermission: async (text) => text.startsWith("Read notes") }), "2=yes"); });
  await withFake(body, "acp", async (launch) => { assert.equal(await runAgent(launch), "2=no"); });
});

test("Stop ends the agent and its helpers", async () => {
  await withFake(`const h=require("child_process").spawn(process.execPath,["-e","setInterval(()=>{},1e3)"],{stdio:"ignore"});fs.writeFileSync(DIR+"/pids",process.pid+" "+h.pid);setInterval(()=>{},1e3);`, "codex", async (launch, dir) => {
    const controller = new AbortController();
    const run = runAgent({ ...launch, signal: controller.signal });
    let pids: number[] = [];
    for (let i = 0; i < 100 && pids.length < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      try { pids = readFileSync(join(dir, "pids"), "utf8").split(" ").map(Number); } catch { /* not started */ }
    }
    controller.abort();
    await assert.rejects(run, /cancelled/);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    for (const pid of pids) assert.throws(() => process.kill(pid, 0), `process ${pid} should be gone`);
  });
});

test("an agent that exits early reports why", async () => {
  await withFake(`process.stderr.write("Error: not logged in\\n");process.exit(1);`, "claudeAgent", async (launch) => {
    await assert.rejects(runAgent(launch), /needs you to sign in again/);
  });
});

test("an older Claude Code without --effort still runs", async () => {
  await withFake(`if(process.argv.includes("--effort")){process.stderr.write("error: unknown option '--effort'\\n");process.exit(1)}
rl.on("line",()=>out({type:"result",is_error:false,result:"ok"}));`, "claudeAgent", async (launch) => { assert.equal(await runAgent(launch), "ok"); });
});
