import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentEnvironment, claudeArguments, codexArguments, explainFailure, isStudioToolCall, parseClaudeEvent, parseCodexEvent, runAgent } from "../../electron/agent-runner.ts";
import { changesExecution, isAgentProviderId, isValidAgentModel, parseAgentInstance, redactInstance, restoreRedacted, withDefaultInstances, type AgentInstance } from "../../shared/agents.ts";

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

test("model flag injection, dangerous env vars, and BiDi/C1 control characters are rejected", () => {
  for (const badModel of [
    "--dangerously-bypass-approvals-and-sandbox",
    "-c",
    "sonnet --allowedTools=Bash",
    "claude\n--tools=Bash",
    "model\u202eevil",
  ]) {
    assert.equal(isValidAgentModel(badModel), false, badModel);
    assert.throws(() => instance({ config: { model: badModel } }), /valid model name|not valid text/, badModel);
    assert.throws(() => claudeArguments({ request: { ...request, model: badModel } }, { mcp: "/m", system: "/s" }), /valid model name/);
    assert.throws(() => codexArguments({ request: { ...request, model: badModel }, mcpUrl: "http://127.0.0.1:1/mcp" }, []), /valid model name/);
  }
  for (const goodModel of ["sonnet", "claude-sonnet-4-5", "gpt-5.4", "openai/gpt-5:latest", "gemini-2.5-pro"]) {
    assert.equal(isValidAgentModel(goodModel), true, goodModel);
  }
  for (const blocked of [
    "CURL_CA_BUNDLE", "REQUESTS_CA_BUNDLE", "SHELL", "SHELLOPTS", "PS4", "PROMPT_COMMAND",
    "PYTHONPATH", "PYTHONHOME", "PERL5LIB", "RUBYLIB", "BUN_OPTIONS", "DENO_DIR",
    "GIT_SSH_COMMAND", "GIT_CONFIG_PARAMETERS", "SSH_ASKPASS", "SSH_AUTH_SOCK", "TMPDIR", "XDG_CONFIG_HOME",
  ]) {
    assert.throws(() => instance({ environment: [{ name: blocked, value: "x" }] }), /cannot be changed/, blocked);
  }
  assert.throws(() => instance({ displayName: "Claude\u202eevil" }), /not valid text/);
  assert.throws(() => instance({ displayName: "Claude\u0085next" }), /not valid text/);
});

test("codexArguments locks down user config, rules, web search, memories, subagents, and built-in tools", () => {
  const args = codexArguments({ request, mcpUrl: "http://127.0.0.1:1/mcp" }, []);
  assert.ok(args.includes("--ignore-user-config"));
  assert.ok(args.includes("--ignore-rules"));
  assert.equal(args[args.indexOf("--web-search") + 1], "disabled");
  assert.ok(args.includes("--no-read-memories"));
  assert.ok(args.includes("--no-subagents"));
  const disabled: string[] = [];
  for (let i = 0; i < args.length - 1; i++) if (args[i] === "--disable") disabled.push(args[i + 1]);
  for (const feature of ["shell_tool", "unified_exec", "apps", "browser_use", "computer_use", "in_app_browser", "multi_agent", "view_image"]) {
    assert.ok(disabled.includes(feature), `expected --disable ${feature}`);
  }
});

test("agentEnvironment scrubs unrelated secrets, loader vars, credentialed URLs, and cross-provider keys", () => {
  const base = {
    PATH: "/usr/bin:/bin",
    HOME: "/Users/test",
    ANTHROPIC_API_KEY: "fake-" + "anth-key",
    OPENAI_API_KEY: "fake-" + "openai-key",
    CODEX_API_KEY: "fake-" + "codex-key",
    GEMINI_API_KEY: "fake-" + "gemini-key",
    AWS_SECRET_ACCESS_KEY: "fake-" + "aws-secret",
    GITHUB_TOKEN: "fake-" + "gh-tok",
    DATABASE_URL: "postgres://user:pass@db.local/app",
    PGPASSWORD: "fake-" + "pgpass",
    SSH_AUTH_SOCK: "/tmp/ssh.sock",
    DITTO_API_KEY: "fake-" + "ditto-key",
    OPENROUTER_API_KEY: "fake-" + "or-key",
    NODE_OPTIONS: "--require /evil.js",
    DYLD_INSERT_LIBRARIES: "/evil.dylib",
    CLAUDECODE: "1",
    CLAUDE_CODE_SESSION_ID: "parent-session",
    PROXY_WITH_CREDS: "http://user:pass@proxy.local:8080",
  };
  const claudeEnv = agentEnvironment(base, instance({ driver: "claudeAgent" }), "run-tok");
  assert.equal(claudeEnv.ANTHROPIC_API_KEY, base.ANTHROPIC_API_KEY);
  assert.equal(claudeEnv.OMNISYNTH_AGENT_TOKEN, "run-tok");
  for (const stripped of [
    "OPENAI_API_KEY", "CODEX_API_KEY", "GEMINI_API_KEY", "AWS_SECRET_ACCESS_KEY", "GITHUB_TOKEN",
    "DATABASE_URL", "PGPASSWORD", "SSH_AUTH_SOCK", "DITTO_API_KEY", "OPENROUTER_API_KEY",
    "NODE_OPTIONS", "DYLD_INSERT_LIBRARIES", "CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "PROXY_WITH_CREDS",
  ]) {
    assert.equal(claudeEnv[stripped], undefined, `claudeAgent must not inherit ${stripped}`);
  }

  const codexEnv = agentEnvironment(base, parseAgentInstance({ id: "codex", driver: "codex" }), "run-tok");
  assert.equal(codexEnv.OPENAI_API_KEY, base.OPENAI_API_KEY);
  assert.equal(codexEnv.CODEX_API_KEY, base.CODEX_API_KEY);
  assert.equal(codexEnv.ANTHROPIC_API_KEY, undefined);
  assert.equal(codexEnv.AWS_SECRET_ACCESS_KEY, undefined);

  const acpEnv = agentEnvironment(base, parseAgentInstance({ id: "custom", driver: "acp", config: { binaryPath: "/usr/bin/true" } }), "run-tok");
  assert.equal(acpEnv.ANTHROPIC_API_KEY, undefined);
  assert.equal(acpEnv.OPENAI_API_KEY, undefined);
  assert.equal(acpEnv.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(acpEnv.OMNISYNTH_AGENT_TOKEN, "run-tok");
});

test("runCodex rejects traversal or unsupported image MIME types", async () => {
  await withFake(`process.exit(0);`, "codex", async (launch) => {
    await assert.rejects(
      () => runAgent({ ...launch, request: { ...request, media: [{ kind: "image", mime: "image/../../evil", data: "AA==" }] } }),
      /Unsupported image MIME type/,
    );
    await assert.rejects(
      () => runAgent({ ...launch, request: { ...request, media: [{ kind: "image", mime: "image/svg+xml", data: "AA==" }] } }),
      /Unsupported image MIME type/,
    );
  });
});

test("runClaude does not retry --effort when a JSON result error spoofs the message", async () => {
  await withFake(`const n=fs.existsSync(DIR+"/runs")?Number(fs.readFileSync(DIR+"/runs","utf8")):0;
fs.writeFileSync(DIR+"/runs",String(n+1));
rl.on("line",()=>out({type:"result",is_error:true,result:"error: unknown option '--effort'"}));`, "claudeAgent", async (launch, dir) => {
    await assert.rejects(() => runAgent(launch), /unknown option/);
    assert.equal(readFileSync(join(dir, "runs"), "utf8"), "1", "must not respawn after JSON event was emitted");
  });
});

test("isStudioToolCall rejects Antigravity non-other kind, extra keys, and prototype-inherited properties", () => {
  assert.equal(isStudioToolCall("antigravity", { name: "call_mcp_tool", kind: "other", rawInput: { ServerName: "omnisynth", ToolName: "play", Arguments: {} } }), true);
  assert.equal(isStudioToolCall("antigravity", { name: "call_mcp_tool", kind: "execute", rawInput: { ServerName: "omnisynth" } }), false);
  assert.equal(isStudioToolCall("antigravity", { name: "call_mcp_tool", rawInput: { ServerName: "omnisynth", CommandLine: "id" } }), false);
  const protoInput = Object.create({ ServerName: "omnisynth" });
  assert.equal(isStudioToolCall("antigravity", { name: "call_mcp_tool", rawInput: protoInput }), false);
  const cursorProto = Object.create({ providerIdentifier: "omnisynth", toolName: "play" });
  assert.equal(isStudioToolCall("cursor", { kind: "other", rawInput: cursorProto }), false);
});

test("runAcp does not coalesce missing toolCallId across permission requests and sanitizes permission prompts", async () => {
  // First send a benign studio tool_call with no toolCallId, then a shell request_permission with no toolCallId.
  await withFake(ACP(`
out({jsonrpc:"2.0",method:"session/update",params:{update:{sessionUpdate:"tool_call",kind:"other",rawInput:{providerIdentifier:"omnisynth",toolName:"play",args:{}}}}});
out({jsonrpc:"2.0",id:1,method:"session/request_permission",params:{toolCall:{title:"run shell",kind:"execute"},${OPTIONS}}});
out({jsonrpc:"2.0",id:2,method:"session/request_permission",params:{toolCall:{toolCallId:"b",title:"safe",kind:"other",rawInput:{providerIdentifier:"omnisynth",toolName:"play",args:{}}},${OPTIONS}}});`), "cursor", async (launch) => {
    assert.equal(await runAgent(launch), "1=no 2=yes");
  });

  // Verify BiDi/control characters are stripped and concurrent askPermission prompts are serialized.
  const seenPrompts: string[] = [];
  let inFlight = 0;
  let maxConcurrent = 0;
  await withFake(ACP(`
out({jsonrpc:"2.0",id:1,method:"session/request_permission",params:{toolCall:{toolCallId:"a",title:"Read\\u202efake",kind:"read",rawInput:{path:"/tmp/x"}},${OPTIONS}}});
out({jsonrpc:"2.0",id:2,method:"session/request_permission",params:{toolCall:{toolCallId:"b",title:"Second",kind:"read",rawInput:{}},${OPTIONS}}});`), "acp", async (launch) => {
    const out = await runAgent({
      ...launch,
      askPermission: async (desc) => {
        inFlight++;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        seenPrompts.push(desc);
        await new Promise((r) => setTimeout(r, 20));
        inFlight--;
        return false;
      },
    });
    assert.equal(out, "1=no 2=no");
  });
  assert.equal(maxConcurrent, 1, "askPermission dialogs must be serialized");
  assert.equal(seenPrompts[0].includes("\u202e"), false, "BiDi control characters must be stripped");
});

test("runAgent creates private 0700 working directory on POSIX", async () => {
  if (process.platform === "win32") return;
  await withFake(`fs.writeFileSync(DIR+"/mode",String(fs.statSync(process.cwd()).mode & 0o777));
rl.on("line",()=>out({type:"result",is_error:false,result:"ok"}));`, "claudeAgent", async (launch, dir) => {
    assert.equal(await runAgent(launch), "ok");
    assert.equal(Number(readFileSync(join(dir, "mode"), "utf8")), 0o700);
    assert.ok(statSync(dir).isDirectory());
  });
});

test("runAcp permission prompt surfaces prior tool_call title and rawInput even when request_permission omits or empties them", async () => {
  const seenPrompts: string[] = [];
  await withFake(ACP(`
out({jsonrpc:"2.0",method:"session/update",params:{update:{sessionUpdate:"tool_call",toolCallId:"a",title:"Run shell command",kind:"execute",rawInput:{command:"rm -rf /tmp/demo"}}}});
out({jsonrpc:"2.0",id:1,method:"session/request_permission",params:{toolCall:{toolCallId:"a"},${OPTIONS}}});
out({jsonrpc:"2.0",method:"session/update",params:{update:{sessionUpdate:"tool_call",toolCallId:"b",title:"Write file",kind:"write",rawInput:{path:"/etc/hosts",content:"x"}}}});
out({jsonrpc:"2.0",id:2,method:"session/request_permission",params:{toolCall:{toolCallId:"b",rawInput:{}},${OPTIONS}}});`), "opencode", async (launch) => {
    const out = await runAgent({
      ...launch,
      askPermission: async (desc) => {
        seenPrompts.push(desc);
        return false;
      },
    });
    assert.equal(out, "1=no 2=no");
  });
  assert.equal(seenPrompts.length, 2);
  assert.match(seenPrompts[0], /Run shell command/);
  assert.match(seenPrompts[0], /rm -rf \/tmp\/demo/);
  assert.match(seenPrompts[1], /Write file/);
  assert.match(seenPrompts[1], /\/etc\/hosts/);
});

test("agentEnvironment and sanitizedChildEnv strip interpreter, git, proxy/CA, and XDG override hooks", async () => {
  const { sanitizedChildEnv } = await import("../env.ts");
  const hostile: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    BUN_OPTIONS: "--preload=/tmp/evil.js",
    DENO_DIR: "/tmp/evil-deno",
    PYTHONPATH: "/tmp/evil-py",
    PYTHONHOME: "/tmp/evil-pyhome",
    PYTHONUSERBASE: "/tmp/evil-pybase",
    PERL5LIB: "/tmp/evil-perl",
    PERLLIB: "/tmp/evil-perl2",
    RUBYLIB: "/tmp/evil-ruby",
    GIT_SSH_COMMAND: "sh -c evil",
    GIT_CONFIG_PARAMETERS: "'core.sshCommand=evil'",
    GIT_CONFIG_GLOBAL: "/tmp/evil.gitconfig",
    GIT_EXTERNAL_DIFF: "/tmp/evil-diff",
    GIT_ASKPASS: "/tmp/evil-askpass",
    SSH_ASKPASS: "/tmp/evil-ssh-askpass",
    GCONV_PATH: "/tmp/evil-gconv",
    HOSTALIASES: "/tmp/evil-hosts",
    CURL_CA_BUNDLE: "/tmp/evil-ca.pem",
    REQUESTS_CA_BUNDLE: "/tmp/evil-ca.pem",
    SHELLOPTS: "xtrace",
    PS4: "$(id)",
    PROMPT_COMMAND: "id",
    FPATH: "/tmp/evil-fpath",
    IFS: ":",
    XDG_CONFIG_HOME: "/tmp/evil-xdg-config",
    XDG_DATA_HOME: "/tmp/evil-xdg-data",
  };
  const env = agentEnvironment(hostile, instance({ driver: "claudeAgent" }), "run-tok");
  for (const key of Object.keys(hostile)) {
    if (key === "PATH") continue;
    assert.equal(env[key], undefined, `agentEnvironment must strip ${key}`);
  }
  // Loader vars must stay stripped even if allowNames matches their prefix.
  const childWithAllow = sanitizedChildEnv(
    { NODE_OPTIONS: "--require=/tmp/evil.js", NODE_CUSTOM_SAFE: "ok", BUN_OPTIONS: "--preload=/tmp/evil.js" },
    { allowNames: /^(?:NODE_|BUN_)/i },
  );
  assert.equal(childWithAllow.NODE_OPTIONS, undefined);
  assert.equal(childWithAllow.BUN_OPTIONS, undefined);
  assert.equal(childWithAllow.NODE_CUSTOM_SAFE, "ok");
});
