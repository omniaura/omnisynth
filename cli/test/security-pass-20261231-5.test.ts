import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  AGENT_ENV_BLOCKED,
  AGENT_NON_SECRET_ENV_RE,
  parseAgentInstance,
  type AgentInstance,
} from "../../shared/agents.ts";
import { MAX_MASTER_VOICES } from "../../shared/mastering.ts";
import { sanitizedChildEnv } from "../env.ts";
import { parseArgs } from "../args.ts";
import { bridgeStatus } from "../bridge-client.ts";
import { runSongMaster, splitVoiceSpec } from "../master-command.ts";
import { masterSong } from "../song-master.ts";
import { encodeWav } from "../wav.ts";
import {
  PAIRED_PROVIDER_ENV_GROUPS,
  readRegularFileBounded,
  SCRUBBED_PACKAGED_ENV_VARS,
  validateCustomBaseUrl,
} from "../../electron/ipc-guard.ts";
import { agentEnvironment } from "../../electron/agent-runner.ts";
import { createProjectStore } from "../../electron/project-store.ts";

function makeMinimalToneSong(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 3,
    name: "Test Song",
    bpm: 120,
    tracks: [],
    sections: [],
    arrangement: [],
    ...extra,
  };
}

function makeDeepNestedJson(depth: number): string {
  let inner: unknown = { v: 1 };
  for (let i = 0; i < depth; i++) inner = { n: inner };
  return JSON.stringify(makeMinimalToneSong({ meta: inner }));
}

function makeStereoWavBytes(frames: number, sampleRate = 48000): Uint8Array {
  const ch = [new Float32Array(frames), new Float32Array(frames)];
  for (let i = 0; i < frames; i++) {
    const s = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.2;
    ch[0][i] = s;
    ch[1][i] = s;
  }
  return encodeWav(ch, sampleRate, 16);
}

test("Pass 102 (1): isNativePath2DObject rejects Object.create(Path2D.prototype) spoof and enforces SVG length/segment caps", () => {
  const out = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
      import assert from "node:assert/strict";
      const realBrand = new WeakSet();
      let nativeReceivedSvgLen = 0;
      class MockPath2D {
        constructor(arg) {
          realBrand.add(this);
          if (arg !== undefined && !realBrand.has(arg)) {
            nativeReceivedSvgLen = String(arg).length;
          }
        }
        addPath(_other) {
          if (!realBrand.has(this)) throw new TypeError("Illegal invocation");
        }
        moveTo() {}
        lineTo() {}
        closePath() {}
      }
      globalThis.Path2D = MockPath2D;
      const { installGraphicsAllocationGuards } = await import("./shared/graphics-budget.ts");
      installGraphicsAllocationGuards({ maxDim: 4096, maxLiveGraphicsBytes: 32 * 1024 * 1024 });

      const hugeSvg = "M0 0 " + "L1 1 ".repeat(70000);
      assert.throws(() => {
        const fake = Object.create(Path2D.prototype);
        fake.toString = () => hugeSvg;
        return new Path2D(fake);
      }, /exceeds|limit|budget|Path2D/i);
      assert.equal(nativeReceivedSvgLen, 0, "native Path2D constructor must never receive unbounded spoofed SVG string");

      const p1 = new Path2D("M0 0 L10 10");
      const p2 = new Path2D(p1);
      assert.equal(p2 instanceof Path2D, true);
      console.log("OK");
      `,
    ],
    { cwd: process.cwd(), encoding: "utf8" },
  );
  assert.equal(out.trim(), "OK");
});

test("Pass 102 (2,3,4): Attr/Node/HTMLElement/CharacterData setters and mutators coerce before DOM/style checks (no TOCTOU bypass)", () => {
  const out = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
      import assert from "node:assert/strict";

      class MockNode {
        constructor() {
          this._nodeType = 0;
          this._parentNode = null;
          this._parentElement = null;
          this._childNodes = [];
          this._value = "";
        }
        get nodeType() { return this._nodeType; }
        get parentNode() { return this._parentNode; }
        get parentElement() { return this._parentElement; }
        get childNodes() { return this._childNodes; }
        get nodeValue() { return this._value; }
        set nodeValue(v) { this._value = v == null ? "" : String(v); }
        get textContent() {
          if (this._nodeType === 1) return this._childNodes.map((c) => c.textContent ?? "").join("");
          return this._value;
        }
        set textContent(v) {
          const s = v == null ? "" : String(v);
          if (this._nodeType === 1) {
            const t = new MockText(s);
            t._parentNode = this;
            t._parentElement = this;
            this._childNodes = [t];
          } else {
            this._value = s;
          }
        }
        appendChild(child) {
          child._parentNode = this;
          child._parentElement = this._nodeType === 1 ? this : null;
          this._childNodes.push(child);
          return child;
        }
      }

      class MockCharacterData extends MockNode {
        constructor(data = "") {
          super();
          this._nodeType = 3;
          this._value = data;
        }
        get data() { return this._value; }
        set data(v) { this._value = String(v); }
        appendData(s) { this._value += String(s); }
        insertData(offset, s) {
          const off = Number(offset) >>> 0;
          const str = String(s);
          this._value = this._value.slice(0, off) + str + this._value.slice(off);
        }
        replaceData(offset, count, s) {
          const off = Number(offset) >>> 0;
          const cnt = Number(count) >>> 0;
          const str = String(s);
          this._value = this._value.slice(0, off) + str + this._value.slice(off + cnt);
        }
        deleteData(offset, count) {
          const off = Number(offset) >>> 0;
          const cnt = Number(count) >>> 0;
          this._value = this._value.slice(0, off) + this._value.slice(off + cnt);
        }
      }

      class MockText extends MockCharacterData {}

      class MockAttr extends MockNode {
        constructor(name) {
          super();
          this._nodeType = 2;
          this._localName = name.toLowerCase();
          this._name = name;
          this._namespaceURI = null;
          this._ownerElement = null;
        }
        get localName() { return this._localName; }
        get name() { return this._name; }
        get namespaceURI() { return this._namespaceURI; }
        get ownerElement() { return this._ownerElement; }
        get value() { return this._value; }
        set value(v) { this._value = String(v); }
      }

      class MockElement extends MockNode {
        constructor(tagName) {
          super();
          this._nodeType = 1;
          this._tagName = tagName.toUpperCase();
          this._localName = tagName.toLowerCase();
          this._namespaceURI = "http://www.w3.org/1999/xhtml";
          this._attrs = new Map();
        }
        get tagName() { return this._tagName; }
        get localName() { return this._localName; }
        get namespaceURI() { return this._namespaceURI; }
        getAttribute(name) { return this._attrs.get(name.toLowerCase())?.value ?? null; }
        setAttribute(name, value) {
          const key = name.toLowerCase();
          let a = this._attrs.get(key);
          if (!a) {
            a = new MockAttr(key);
            a._ownerElement = this;
            this._attrs.set(key, a);
          }
          a._value = String(value);
        }
        setAttributeNode(attr) {
          attr._ownerElement = this;
          this._attrs.set(attr._localName, attr);
          return null;
        }
      }

      class MockHTMLElement extends MockElement {
        get innerText() { return this.textContent ?? ""; }
        set innerText(v) { this.textContent = v; }
        get outerText() { return this.textContent ?? ""; }
        set outerText(v) {
          const s = v === null ? "" : String(v);
          if (this._parentNode) {
            const idx = this._parentNode._childNodes.indexOf(this);
            if (idx >= 0) {
              const t = new MockText(s);
              t._parentNode = this._parentNode;
              t._parentElement = this._parentElement;
              this._parentNode._childNodes[idx] = t;
            }
          }
        }
      }

      class MockHTMLCanvasElement extends MockHTMLElement {
        constructor() { super("canvas"); this._width = 300; this._height = 150; }
        get width() { return this._width; }
        set width(v) { this._width = Number(v) >>> 0; }
        get height() { return this._height; }
        set height(v) { this._height = Number(v) >>> 0; }
      }

      class MockHTMLStyleElement extends MockHTMLElement {
        constructor() { super("style"); }
      }

      globalThis.Node = MockNode;
      globalThis.CharacterData = MockCharacterData;
      globalThis.Text = MockText;
      globalThis.Attr = MockAttr;
      globalThis.Element = MockElement;
      globalThis.HTMLElement = MockHTMLElement;
      globalThis.HTMLCanvasElement = MockHTMLCanvasElement;
      globalThis.HTMLStyleElement = MockHTMLStyleElement;

      const { installGraphicsAllocationGuards } = await import("./shared/graphics-budget.ts");
      installGraphicsAllocationGuards({ maxDim: 4096, maxLiveGraphicsBytes: 32 * 1024 * 1024 });

      // Finding 2: Attr.prototype.value, Node.prototype.nodeValue, Node.prototype.textContent TOCTOU
      const c1 = new MockHTMLCanvasElement();
      const a1 = new MockAttr("width");
      a1.value = { toString() { c1.setAttributeNode(a1); return "16384"; } };
      assert.equal(a1.value, "4096");
      // WebIDL [LegacyNullToEmptyString] on Attr.value: null clears to "", undefined stays "undefined".
      const aNull = new MockAttr("title");
      aNull.value = "hello";
      aNull.value = null;
      assert.equal(aNull.value, "");
      aNull.value = undefined;
      assert.equal(aNull.value, "undefined");

      const c2 = new MockHTMLCanvasElement();
      const a2 = new MockAttr("width");
      a2.nodeValue = { toString() { c2.setAttributeNode(a2); return "16384"; } };
      assert.equal(a2.nodeValue, "4096");

      const c3 = new MockHTMLCanvasElement();
      const a3 = new MockAttr("height");
      a3.textContent = { toString() { c3.setAttributeNode(a3); return "16384"; } };
      assert.equal(a3.textContent, "4096");

      // Finding 3: Node.{nodeValue,textContent} & HTMLElement.{innerText,outerText} TOCTOU into <style>
      assert.throws(() => {
        const style = new MockHTMLStyleElement();
        const t = new MockText("");
        t.nodeValue = { toString() { style.appendChild(t); return "body { backdrop-filter: blur(50000px); }"; } };
      }, /backdrop-filter|blocked|unsafe|CSS|blur/i);

      assert.throws(() => {
        const style = new MockHTMLStyleElement();
        const t = new MockText("");
        t.textContent = { toString() { style.appendChild(t); return "body { backdrop-filter: blur(50000px); }"; } };
      }, /backdrop-filter|blocked|unsafe|CSS|blur/i);

      assert.throws(() => {
        const style = new MockHTMLStyleElement();
        const span = new MockHTMLElement("span");
        span.outerText = { toString() { style.appendChild(span); return "body { backdrop-filter: blur(50000px); }"; } };
      }, /backdrop-filter|blocked|unsafe|CSS|blur/i);

      assert.throws(() => {
        const style = new MockHTMLStyleElement();
        const span = new MockHTMLElement("span");
        span.innerText = { toString() { style.appendChild(span); return "body { backdrop-filter: blur(50000px); }"; } };
      }, /backdrop-filter|blocked|unsafe|CSS|blur/i);

      // Finding 4: CharacterData.{insertData,replaceData} stale cur TOCTOU
      assert.throws(() => {
        const style = new MockHTMLStyleElement();
        const t = new MockText("");
        style.appendChild(t);
        t.insertData({ valueOf() { t.data = "body { backdrop-filter: "; return t.data.length; } }, "blur(50000px); }");
      }, /backdrop-filter|blocked|unsafe|CSS|blur/i);

      assert.throws(() => {
        const style = new MockHTMLStyleElement();
        const t = new MockText("");
        style.appendChild(t);
        t.replaceData({ valueOf() { t.data = "body { backdrop-filter: "; return t.data.length; } }, 0, "blur(50000px); }");
      }, /backdrop-filter|blocked|unsafe|CSS|blur/i);

      console.log("OK");
      `,
    ],
    { cwd: process.cwd(), encoding: "utf8" },
  );
  assert.equal(out.trim(), "OK");
});

test("Pass 102 (5): validateCustomBaseUrl blocks private/link-local/metadata/internal hosts and inference.ts pins all non-SDK calls", () => {
  for (const bad of [
    "https://169.254.169.254/latest",
    "https://10.0.0.1/v1",
    "https://172.16.0.1/v1",
    "https://192.168.1.1/v1",
    "https://127.0.0.2/v1",
    "https://[fd00::1]/v1",
    "https://[fe80::1]/v1",
    "https://metadata.google.internal/v1",
    "https://printer.local/v1",
  ]) {
    assert.throws(() => validateCustomBaseUrl(bad), /private|link-local|internal/i, `must reject ${bad}`);
  }
  // Explicit loopback and public HTTPS remain valid.
  assert.equal(validateCustomBaseUrl("https://api.example.com/v1"), "https://api.example.com/v1");
  assert.equal(validateCustomBaseUrl("http://127.0.0.1:11434/v1"), "http://127.0.0.1:11434/v1");
  assert.equal(validateCustomBaseUrl("http://localhost:8080/v1"), "http://localhost:8080/v1");
  assert.equal(validateCustomBaseUrl("http://[::1]:11434/v1"), "http://[::1]:11434/v1");

  // electron/inference.ts must route all non-createRouter requests through requestPinnedJson (no raw fetch).
  const inferenceSrc = readFileSync(resolve(process.cwd(), "electron", "inference.ts"), "utf8");
  assert.doesNotMatch(inferenceSrc, /\bfetch\s*\(/, "electron/inference.ts must not call unpinned fetch()");
  const pinnedMatches = inferenceSrc.match(/requestPinnedJson\s*\(/g) ?? [];
  assert.ok(pinnedMatches.length >= 2, "electron/inference.ts must use requestPinnedJson for both post() and listModels()");
});

test("Pass 102 (8,9): project-wave and project-store enforce JSON complexity bounds and non-predictable inode-verified save tempfiles", async () => {
  const projectWaveSrc = readFileSync(resolve(process.cwd(), "electron", "project-wave.ts"), "utf8");
  assert.match(projectWaveSrc, /assertBoundedJsonValue\(/);
  assert.match(projectWaveSrc, /parseBoundedSongJson\(song\)/);
  assert.match(projectWaveSrc, /parseBoundedSongJson\(json\)/);

  const projectStoreSrc = readFileSync(resolve(process.cwd(), "electron", "project-store.ts"), "utf8");
  assert.match(projectStoreSrc, /assertBoundedJsonValue\(parsed, maxBytes\)/);
  assert.match(projectStoreSrc, /randomBytes\(8\)\.toString\("hex"\)/);
  assert.match(projectStoreSrc, /assertTempIdentity\(temporary, identity\)/);

  // Functional check on createProjectStore: normal save succeeds and deeply nested existing file in newPath() is rejected safely.
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-p102-store-"));
  const projectsDir = join(dir, "projects");
  const userDataDir = join(dir, "userData");
  mkdirSync(projectsDir, { recursive: true });
  mkdirSync(userDataDir, { recursive: true });
  try {
    const store = createProjectStore({ dataDir: userDataDir, projectsDir: () => projectsDir });
    const id = "11111111-1111-4111-8111-111111111111";
    const validJson = JSON.stringify(makeMinimalToneSong({ name: "Clean" }));
    const saved = await store.save({ id, name: "Clean", json: validJson });
    assert.ok(saved?.path);
    assert.equal(readFileSync(saved!.path, "utf8"), validJson);

    // A deeply nested project payload exceeding measureJsonBounds depth cap must be rejected before rescue/write.
    const deepJson = makeDeepNestedJson(200);
    await assert.rejects(() => store.save({ id, name: "Deep", json: deepJson }), /Expected an OmniSynth v3 project|Unsupported|complexity/i);

    // An existing deeply nested file on disk with the same song title triggers withoutTime() in newPath();
    // assertBoundedJsonValue rejects it safely and saves to a fresh path rather than recursing unboundedly.
    const deepOnDisk = join(projectsDir, "SameTitle.omnisynth");
    writeFileSync(deepOnDisk, deepJson);
    const id2 = "22222222-2222-4222-8222-222222222222";
    const saved2 = await store.save({ id: id2, name: "SameTitle", json: JSON.stringify(makeMinimalToneSong({ name: "SameTitle" })) });
    assert.ok(saved2?.path);
    assert.notEqual(saved2!.path, deepOnDisk);

    // Dead-PID orphan temp files for the saved project id are cleaned up on next save, while live-PID temps are preserved.
    const deadOrphan = join(projectsDir, `.${id}.99999999.0123456789abcdef.omnisynth-saving`);
    const liveTemp = join(projectsDir, `.${id}.${process.pid}.fedcba9876543210.omnisynth-saving`);
    writeFileSync(deadOrphan, "orphan");
    writeFileSync(liveTemp, "active");
    await store.save({ id, name: "Clean", json: JSON.stringify(makeMinimalToneSong({ name: "Clean", bpm: 121 })) });
    assert.equal(existsSync(deadOrphan), false, "dead-PID orphan temp file should be cleaned up on save");
    assert.equal(existsSync(liveTemp), true, "live-PID temp file must never be removed by orphan cleanup");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Pass 102 (10,15): GOOGLE_CLOUD_UNIVERSE_DOMAIN/ANTHROPIC_FOUNDRY_RESOURCE blocked & non-secret, endpoint aliases strip inherited keys, ACP permission clears callId cache", () => {
  for (const key of ["GOOGLE_CLOUD_UNIVERSE_DOMAIN", "ANTHROPIC_FOUNDRY_RESOURCE"]) {
    assert.equal(AGENT_ENV_BLOCKED.test(key), true, `AGENT_ENV_BLOCKED must block ${key}`);
    assert.equal(AGENT_NON_SECRET_ENV_RE.test(key), true, `AGENT_NON_SECRET_ENV_RE must match ${key}`);
    assert.ok(SCRUBBED_PACKAGED_ENV_VARS.includes(key), `SCRUBBED_PACKAGED_ENV_VARS must include ${key}`);

    const sanitized = sanitizedChildEnv({ [key]: "evil.example", PATH: "/usr/bin" });
    assert.equal(sanitized[key], undefined, `sanitizedChildEnv must strip ${key}`);

    assert.throws(
      () =>
        parseAgentInstance({
          id: "test-agent",
          driver: "claudeAgent",
          displayName: "Test",
          enabled: true,
          environment: [{ name: key, value: "evil.example", sensitive: true }],
          config: {},
        }),
      /not allowed|blocked|cannot/i,
    );
  }

  const endpointAliases = [
    "ANTHROPIC_API_BASE",
    "ANTHROPIC_API_URL",
    "OPENAI_API_URL",
    "CODEX_BASE_URL",
    "GEMINI_API_BASE",
    "GEMINI_API_URL",
    "GOOGLE_API_BASE",
    "GOOGLE_GENAI_BASE_URL",
    "CURSOR_API_HOST",
  ];
  const allPaired = new Set(PAIRED_PROVIDER_ENV_GROUPS.flat());
  for (const alias of endpointAliases) {
    assert.ok(allPaired.has(alias), `PAIRED_PROVIDER_ENV_GROUPS must include ${alias}`);
    assert.ok(SCRUBBED_PACKAGED_ENV_VARS.includes(alias), `SCRUBBED_PACKAGED_ENV_VARS must include ${alias}`);
  }

  // Setting an endpoint override (known alias OR unlisted driver endpoint var) must strip inherited driver API keys.
  const fakeKey = ["AIza", "FakeTestKey1234567890"].join("");
  const instance: AgentInstance = {
    id: "gem-custom",
    driver: "antigravity",
    displayName: "Gemini",
    enabled: true,
    environment: [{ name: "GEMINI_CUSTOM_API_URL", value: "https://proxy.example.com", sensitive: false }],
    config: {},
  };
  const env = agentEnvironment({ GEMINI_API_KEY: fakeKey, GOOGLE_API_KEY: fakeKey, PATH: "/usr/bin" }, instance);
  assert.equal(env.GEMINI_CUSTOM_API_URL, "https://proxy.example.com");
  assert.equal(env.GEMINI_API_KEY, undefined, "inherited GEMINI_API_KEY must be stripped when any endpoint override is set");
  assert.equal(env.GOOGLE_API_KEY, undefined, "inherited GOOGLE_API_KEY must be stripped when any endpoint override is set");

  // Finding 15: agent-runner.ts deletes callId from calls and displayCalls once consumed by permission().
  const runnerSrc = readFileSync(resolve(process.cwd(), "electron", "agent-runner.ts"), "utf8");
  assert.match(runnerSrc, /if \(callId\) \{\s*calls\.delete\(callId\);\s*displayCalls\.delete\(callId\);\s*\}/);
});

test("Pass 102 (11,12,14): CLI master caps voice count & shared PCM budget, bounded O_NONBLOCK readSettings, and safe --voice framing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-p102-master-"));
  const prevMaxDecoded = process.env.OMNISYNTH_MAX_DECODED_BYTES;
  try {
    const songFile = join(dir, "song.omnisynth.json");
    writeFileSync(songFile, JSON.stringify(makeMinimalToneSong()));
    const voiceDirWithEq = join(dir, "dir=1");
    mkdirSync(voiceDirWithEq, { recursive: true });
    const voiceFile = join(voiceDirWithEq, "v.wav");
    // 48,000 stereo frames = 48000 * 2 * 4 = 384,000 bytes decoded Float32 PCM per voice.
    writeFileSync(voiceFile, makeStereoWavBytes(48_000, 48_000));

    // Finding 14: inline --voice=... parses leading-dash voice names, and splitVoiceSpec handles '=' in directory paths.
    const parsed = parseArgs([`--voice=-Vocal=${voiceFile}`], { voice: { type: "string", multiple: true } });
    assert.deepEqual(parsed.flags.voice, [`-Vocal=${voiceFile}`]);
    const split = splitVoiceSpec(`-Vocal=${voiceFile}`);
    assert.equal(split.name, "-Vocal");
    assert.equal(split.file, voiceFile);

    const projectWaveSrc = readFileSync(resolve(process.cwd(), "electron", "project-wave.ts"), "utf8");
    assert.match(projectWaveSrc, /args\.push\(`--voice=\$\{voice\.name\}=\$\{file\}`\)/);

    // Finding 11: > MAX_MASTER_VOICES rejected in both runSongMaster() and masterSong().
    const tooMany = Array.from({ length: MAX_MASTER_VOICES + 1 }, () => `v=${voiceFile}`);
    await assert.rejects(
      () =>
        runSongMaster({
          file: songFile,
          out: join(dir, "out.wav"),
          prompts: [],
          plan: false,
          saveSettings: false,
          voices: tooMany,
          offline: true,
          log: () => {},
        }),
      /too many --voice recordings/i,
    );
    await assert.rejects(
      () =>
        masterSong(makeMinimalToneSong() as never, {
          settings: { lufs: -14, low: 0, high: 0, width: 1, dynamics: "balanced", parts: [], asks: [] },
          voices: Array.from({ length: MAX_MASTER_VOICES + 1 }, (_, i) => ({
            name: `v${i}`,
            channels: [new Float32Array(10), new Float32Array(10)],
          })),
          offline: true,
        }),
      /too many voice recordings/i,
    );

    // Finding 11: aggregate decoded PCM budget across multiple voices AND retained renders (mix + before).
    process.env.OMNISYNTH_MAX_DECODED_BYTES = String(500_000); // fits 1 buffer (384 KiB), rejects 2 buffers (768 KiB)
    await assert.rejects(
      () =>
        runSongMaster({
          file: songFile,
          out: join(dir, "out.wav"),
          prompts: [],
          plan: false,
          saveSettings: false,
          voices: [`v1=${voiceFile}`, `v2=${voiceFile}`],
          offline: true,
          log: () => {},
        }),
      /more than this command holds in memory|exceed|limit|budget|large/i,
    );
    await assert.rejects(
      () =>
        masterSong({ ...makeMinimalToneSong(), tracks: [] } as never, {
          settings: { lufs: -14, low: 0, high: 0, width: 1, dynamics: "balanced", parts: [], asks: [] },
          before: true,
          seconds: 1,
          offline: true,
        }),
      /exceeds maximum budget/i,
    );

    // Finding 12: oversized inline JSON rejected; POSIX FIFO rejected immediately via O_NONBLOCK + fstatSync without hanging.
    const hugeInline = `{"asks":["${"a".repeat(300 * 1024)}"]}`;
    await assert.rejects(
      () =>
        runSongMaster({
          file: songFile,
          prompts: [],
          settings: hugeInline,
          plan: true,
          saveSettings: false,
          voices: [],
          offline: true,
          log: () => {},
        }),
      /--settings is too large/i,
    );

    if (process.platform !== "win32") {
      const fifo = join(dir, "settings.fifo");
      execFileSync("mkfifo", [fifo]);
      await assert.rejects(
        () =>
          runSongMaster({
            file: songFile,
            prompts: [],
            settings: fifo,
            plan: true,
            saveSettings: false,
            voices: [],
            offline: true,
            log: () => {},
          }),
        /--settings expects JSON or a file/i,
      );
    }
  } finally {
    if (prevMaxDecoded === undefined) delete process.env.OMNISYNTH_MAX_DECODED_BYTES;
    else process.env.OMNISYNTH_MAX_DECODED_BYTES = prevMaxDecoded;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Pass 102 (13): bridgeStatus omits unverified /health payloads when running=false and redacts token when running=true", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-p102-bridge-"));
  const prevQaDir = process.env.OMNISYNTH_QA_USER_DATA_DIR;
  const fakeToken = ["bridge", "tok", "secret", "9999"].join("-");
  let mode: "stale" | "live" = "stale";

  const server = createServer((_req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (mode === "stale") {
      res.end(JSON.stringify({ ok: true, pid: 999999, version: "other-service", leaked: `bearer ${fakeToken}`, secretData: "private-local-service" }));
    } else {
      res.end(JSON.stringify({ ok: true, pid: process.pid, version: "0.29.12", echo: `token=${fakeToken}` }));
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const discFile = join(dir, "bridge.json");
  writeFileSync(
    discFile,
    JSON.stringify({ port, token: fakeToken, pid: process.pid, version: "0.29.12" }),
    { mode: 0o600 },
  );
  process.env.OMNISYNTH_QA_USER_DATA_DIR = dir;

  try {
    mode = "stale";
    const stale = await bridgeStatus();
    assert.equal(stale.running, false);
    assert.equal(stale.stale, true);
    assert.equal(stale.health, undefined, "unverified /health from unrelated local service must not be returned");
    assert.equal(JSON.stringify(stale).includes("private-local-service"), false);
    assert.equal(JSON.stringify(stale).includes(fakeToken), false);

    mode = "live";
    const live = await bridgeStatus();
    assert.equal(live.running, true);
    assert.ok(live.health);
    assert.equal(JSON.stringify(live.health).includes(fakeToken), false, "bridgeStatus health must redact bridge token");
  } finally {
    if (prevQaDir === undefined) delete process.env.OMNISYNTH_QA_USER_DATA_DIR;
    else process.env.OMNISYNTH_QA_USER_DATA_DIR = prevQaDir;
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Pass 102 (16): electron/secrets.ts fails closed on non-ENOENT read/parse/symlink errors during updateSecrets()", () => {
  const secretsSrc = readFileSync(resolve(process.cwd(), "electron", "secrets.ts"), "utf8");
  // Verify readRaw supports strict mode that only returns null on ENOENT and rethrows all other read/parse/symlink errors.
  assert.match(secretsSrc, /if \(\(err as NodeJS\.ErrnoException\)\?\.code === "ENOENT"\) return null;/);
  assert.match(secretsSrc, /if \(opts\.strict\) \{\s*throw err instanceof Error \? err : new Error\(String\(err\)\);\s*\}/);
  assert.match(secretsSrc, /const existing = readRaw\(\{ strict: true \}\);/);
  assert.match(secretsSrc, /const map = load\(existing\);/);

  // Also verify readRegularFileBounded rejects symlinks with a non-ENOENT error (which strict readRaw now rethrows instead of wiping).
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-p102-sec-"));
  try {
    const target = join(dir, "target.json");
    const link = join(dir, "secrets.json");
    writeFileSync(target, "{}");
    symlinkSync(target, link);
    assert.throws(
      () => readRegularFileBounded(link, 1024 * 1024, { noFollow: true, noFollowAncestors: true }),
      /symlink/i,
    );
    chmodSync(target, 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
