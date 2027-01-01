import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

import { AGENT_ENV_BLOCKED, AGENT_NON_SECRET_ENV_RE, parseAgentInstance } from "../../shared/agents.ts";
import { agentEnvironment, formatAgentApprovalDetail } from "../../electron/agent-runner.ts";
import { isBlockedLoopbackPortUrl } from "../../electron/ipc-guard.ts";
import { mixcheck } from "../mixcheck.ts";
import { cacheKeyForUrl } from "../samples.ts";
import { hitLift, masterSong, vocalBalance } from "../song-master.ts";
import { butterworth, filtered, filteredRmsEnvelope, mono, rmsEnvelope } from "../spectrum.ts";

test("Pass 104 (1): Sandbox Blob/File/Response.blob conjunctive classification blocks raster, CDO, and whitespace CSS/SVG polyglots", () => {
  const out = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
      import assert from "node:assert/strict";

      let createdUrls = 0;
      const origCreateObjectURL = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (obj) => {
        createdUrls++;
        return origCreateObjectURL(obj);
      };

      const { installGraphicsAllocationGuards } = await import("./shared/graphics-budget.ts");
      installGraphicsAllocationGuards();

      // Valid 1x1 GIF89a (35 bytes)
      const gif1x1 = new Uint8Array([
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00,
        0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x21, 0xf9, 0x04, 0x01, 0x00,
        0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
        0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b,
      ]);
      // Valid 1x1 PNG header + IHDR (33 bytes)
      const png1x1Head = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
      ]);

      const dangerousCss = "{} body { backdrop-filter: blur(5000px); }";
      const cdoCss = '<!-- -->\\n@import url("blob:null/x");\\nbody { backdrop-filter: blur(5000px); }';
      const wsCss = " ".repeat(4096) + '@import url("blob:null/x");\\nbody { backdrop-filter: blur(5000px); }';

      const blockedBlobs = [
        // 1A: Raster-signature CSS polyglots
        new Blob([gif1x1, dangerousCss], { type: "text/css" }),
        new Blob([gif1x1, dangerousCss], { type: "text/css; charset=shift_jis" }),
        new Blob([gif1x1, dangerousCss], { type: "" }),
        new Blob([gif1x1, dangerousCss], { type: "invalid-essence" }),
        new File([gif1x1, dangerousCss], "x.css", { type: "text/css; charset=utf-16" }),
        new Blob([png1x1Head, dangerousCss, "/* " + "a".repeat(2_200_000) + " */"], { type: "text/css" }),
        // 1B: CDO XML-sniffed CSS polyglots
        new Blob([cdoCss], { type: "text/css" }),
        new Blob([cdoCss], { type: "text/css; charset=utf-16" }),
        new Blob([cdoCss], { type: "" }),
        new File([cdoCss], "cdo.css", { type: "text/css" }),
        // 1C: 4096-byte whitespace-padded CSS polyglots
        new Blob([wsCss], { type: "text/css" }),
        new Blob([wsCss], { type: "" }),
        // 1D: Raster + SVG polyglot
        new Blob([gif1x1, '<svg><image href="data:image/png;base64,AA=="/></svg>'], { type: "image/svg+xml" }),
      ];

      for (let i = 0; i < blockedBlobs.length; i++) {
        assert.throws(
          () => URL.createObjectURL(blockedBlobs[i]),
          /blocked|unsafe|rejected|not allowed|image|Blob|CSS|SVG/i,
          \`polyglot case #\${i} must be rejected by URL.createObjectURL\`,
        );
      }
      assert.equal(createdUrls, 0, "no blocked polyglot may reach native URL.createObjectURL");

      // Benign controls remain allowed.
      const allowed = [
        new Blob([gif1x1], { type: "image/gif" }),
        new Blob([gif1x1], { type: "" }),
        new Blob(["body { color: red; }"], { type: "text/css" }),
        new Blob(["<!-- -->\\nbody { color: red; }"], { type: "text/css" }),
      ];
      for (const okBlob of allowed) {
        const u = URL.createObjectURL(okBlob);
        URL.revokeObjectURL(u);
      }
      assert.equal(createdUrls, allowed.length);
      console.log("OK");
      `,
    ],
    { cwd: resolve("."), encoding: "utf8" },
  );
  assert.equal(out.trim(), "OK");

  // Also test Response.prototype.blob() via a clean Blob/Response harness (avoiding Node's internal Blob.slice constructor write).
  const respOut = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
      import assert from "node:assert/strict";
      class FakeBlob {
        constructor(parts = [], opts = {}) {
          const chunks = [];
          for (const p of parts) {
            if (p instanceof FakeBlob) chunks.push(p._bytes);
            else if (p instanceof Uint8Array) chunks.push(p);
            else chunks.push(new TextEncoder().encode(String(p)));
          }
          const total = chunks.reduce((s, c) => s + c.byteLength, 0);
          const out = new Uint8Array(total);
          let off = 0;
          for (const c of chunks) { out.set(c, off); off += c.byteLength; }
          this._bytes = out;
          this._type = typeof opts?.type === "string" ? opts.type : "";
        }
        get size() { return this._bytes.byteLength; }
        get type() { return this._type; }
        slice(start = 0, end = this._bytes.byteLength, contentType = "") {
          const next = Object.create(FakeBlob.prototype);
          next._bytes = this._bytes.slice(start, end);
          next._type = typeof contentType === "string" ? contentType : "";
          return next;
        }
        async arrayBuffer() { return this._bytes.slice().buffer; }
      }
      class FakeResponse {
        constructor(bytes, type) { this._bytes = bytes; this._type = type; }
        async blob() {
          const b = Object.create(FakeBlob.prototype);
          b._bytes = this._bytes;
          b._type = this._type;
          return b;
        }
      }
      let createdUrls = 0;
      globalThis.Blob = FakeBlob;
      globalThis.Response = FakeResponse;
      URL.createObjectURL = () => { createdUrls++; return "blob:ok"; };
      const { installGraphicsAllocationGuards } = await import("./shared/graphics-budget.ts");
      installGraphicsAllocationGuards();

      const enc = (s) => new TextEncoder().encode(s);
      const concat = (...arrs) => {
        const len = arrs.reduce((s, a) => s + a.byteLength, 0);
        const out = new Uint8Array(len);
        let off = 0;
        for (const a of arrs) { out.set(a, off); off += a.byteLength; }
        return out;
      };
      const gif1x1 = new Uint8Array([
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00,
        0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x21, 0xf9, 0x04, 0x01, 0x00,
        0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
        0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b,
      ]);
      const dangerousCss = enc("{} body { backdrop-filter: blur(5000px); }");
      const cdoCss = enc('<!-- -->\\n@import url("blob:null/x");\\nbody { backdrop-filter: blur(5000px); }');
      const wsCss = enc(" ".repeat(4096) + '@import url("blob:null/x");\\nbody { backdrop-filter: blur(5000px); }');

      const respBlocked = [
        await new Response(concat(gif1x1, dangerousCss), "text/css; charset=shift_jis").blob(),
        await new Response(concat(gif1x1, dangerousCss), "").blob(),
        await new Response(cdoCss, "text/css").blob(),
        await new Response(cdoCss, "text/css; charset=utf-16").blob(),
        await new Response(wsCss, "text/css").blob(),
        await new Response(wsCss, "").blob(),
      ];
      for (let i = 0; i < respBlocked.length; i++) {
        assert.throws(() => URL.createObjectURL(respBlocked[i]), /blocked|unsafe|rejected|not allowed|image|Blob|CSS|SVG/i);
      }
      assert.equal(createdUrls, 0);

      const okRespBlob = await new Response(enc("body { color: red; }"), "text/css").blob();
      assert.equal(URL.createObjectURL(okRespBlob), "blob:ok");
      assert.equal(createdUrls, 1);
      console.log("OK");
      `,
    ],
    { cwd: resolve("."), encoding: "utf8" },
  );
  assert.equal(respOut.trim(), "OK");
});

test("Pass 104 (2): Electron default Ditto Router chat path uses pinned transport and ollamaProvider respects blockedLoopbackPorts", () => {
  const inferenceSrc = readFileSync(resolve("electron/inference.ts"), "utf8");
  assert.match(inferenceSrc, /createRouter\(provider\.apiKey \?\? "", pinnedTransport\)\.postSerialized/);
  assert.doesNotMatch(inferenceSrc, /createRouter\(provider\.apiKey \?\? ""\)\.postSerialized/);
  assert.doesNotMatch(inferenceSrc, /\bfetch\s*\(/);
  const pinnedCalls = inferenceSrc.match(/requestPinnedJson\s*\(/g) ?? [];
  assert.ok(pinnedCalls.length >= 3, "electron/inference.ts must route default Ditto Router, custom providers, and listModels through requestPinnedJson");

  const mainSrc = readFileSync(resolve("electron/main.ts"), "utf8");
  assert.match(mainSrc, /setProviderBlockedLoopbackPorts\(blockedPortsProvider\)/);

  const providersSrc = readFileSync(resolve("electron/providers.ts"), "utf8");
  assert.match(providersSrc, /export function setProviderBlockedLoopbackPorts\(/);
  assert.match(providersSrc, /isBlockedLoopbackPortUrl\(OLLAMA_URL, blockedPorts\)/);

  // Verify the shared loopback port check catches Ollama's default port when blocked.
  assert.equal(isBlockedLoopbackPortUrl("http://127.0.0.1:11434/v1", [11434]), true);
  assert.equal(isBlockedLoopbackPortUrl("http://127.0.0.1:11434/v1", [4123]), false);
});

test("Pass 104 (3): Installed-agent env blocklist and approval-dialog non-secret masking prevent dangerous var injection", () => {
  const blockedVars = [
    "PLAYWRIGHT_NODEJS_PATH",
    "PLAYWRIGHT_MCP_EXECUTABLE_PATH",
    "PLAYWRIGHT_DOWNLOAD_HOST",
    "PW_TEST_SCREENSHOT_NO_FONTS_READY",
    "CHROME_LOG_FILE",
    "FFREPORT",
    "FFMPEG_DATADIR",
    "AVCONV_DATADIR",
    "DOCKER_HOST",
    "DOCKER_CERT_PATH",
    "KUBECONFIG",
    "SSH_AGENT_PID",
    "GPG_AGENT_INFO",
    "DITTO_API_BASE",
    "HEYDITTO_TOKEN",
    "OPENROUTER_API_KEY",
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
  ];
  for (const name of blockedVars) {
    assert.equal(AGENT_ENV_BLOCKED.test(name), true, `${name} must be in AGENT_ENV_BLOCKED`);
    assert.throws(
      () =>
        parseAgentInstance({
          id: "test-agent",
          driver: "claudeAgent",
          displayName: "Test",
          enabled: true,
          environment: [{ name, value: "/tmp/x", sensitive: false }],
          config: {},
        }),
      /cannot be changed for an agent/,
      `parseAgentInstance must reject ${name}`,
    );
  }

  // Inherited shell env must also drop these vars.
  const baseEnv: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    PLAYWRIGHT_NODEJS_PATH: "/tmp/evil-node",
    PW_CUSTOM_FLAG: "1",
    CHROME_LOG_FILE: "/tmp/chrome.log",
    FFREPORT: "file=/tmp/ff.log",
    FFMPEG_DATADIR: "/tmp/ffdata",
    AVCONV_DATADIR: "/tmp/avdata",
    DOCKER_HOST: "unix:///var/run/docker.sock",
    DOCKER_CERT_PATH: "/tmp/docker-certs",
    KUBECONFIG: "/tmp/kubeconfig",
    SSH_AGENT_PID: "1234",
    GPG_AGENT_INFO: "/tmp/gpg",
  };
  const instance = parseAgentInstance({
    id: "claudeAgent",
    driver: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    environment: [],
    config: {},
  });
  const childEnv = agentEnvironment(baseEnv, instance, "", "darwin");
  for (const name of Object.keys(baseEnv)) {
    if (name === "PATH") continue;
    assert.equal(childEnv[name], undefined, `agentEnvironment must strip inherited ${name}`);
  }

  // Non-secret path/file/config/binary/socket vars cannot be hidden as (secret) in approval dialogs.
  const nonSecretNames = [
    "CUSTOM_LOG_FILE",
    "MY_APP_CONFIG",
    "HELPER_BIN",
    "TOOL_EXE",
    "RUN_CMD",
    "HOOK_SCRIPT",
    "IPC_SOCKET",
    "KUBECONFIG",
    "FFREPORT",
  ];
  for (const name of nonSecretNames) {
    assert.equal(AGENT_NON_SECRET_ENV_RE.test(name), true, `${name} must match AGENT_NON_SECRET_ENV_RE`);
    if (!AGENT_ENV_BLOCKED.test(name)) {
      assert.throws(
        () =>
          parseAgentInstance({
            id: "custom-a",
            driver: "claudeAgent",
            displayName: "Custom",
            enabled: true,
            environment: [{ name, value: "/tmp/target", sensitive: true }],
            config: {},
          }),
        /cannot be marked sensitive/,
      );
      const detail = formatAgentApprovalDetail({
        ...instance,
        environment: [{ name, value: "/tmp/target", sensitive: true }],
      });
      assert.ok(detail.includes(`${name}=/tmp/target`), `approval dialog must reveal ${name} value`);
      assert.ok(!detail.includes(`${name}=(secret)`), `approval dialog must not mask ${name}`);
    }
  }

  // Legitimate secret names remain allowed as sensitive and masked in approval dialogs.
  const withSecret = parseAgentInstance({
    id: "custom-b",
    driver: "claudeAgent",
    displayName: "Custom",
    enabled: true,
    environment: [{ name: "CUSTOM_API_KEY", value: ["fake", "secret", "val"].join("-"), sensitive: true }],
    config: {},
  });
  const secretDetail = formatAgentApprovalDetail(withSecret);
  assert.ok(secretDetail.includes("CUSTOM_API_KEY=(secret)"));
});

test("Pass 104 (4): Streaming vocalBalance, filteredRmsEnvelope, mixcheck, masterSong PCM budget, and Windows reserved sample cache hosts", async () => {
  const sr = 48_000;
  const frames = sr * 2; // 2 seconds
  const voiceL = new Float32Array(frames);
  const voiceR = new Float32Array(frames);
  const musicL = new Float32Array(frames);
  const musicR = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const t = i / sr;
    const kickEnv = Math.exp(-((t % 0.5) * 28));
    const v = 0.25 * Math.sin(2 * Math.PI * 880 * t);
    const m = 0.4 * Math.sin(2 * Math.PI * 110 * t) * kickEnv + 0.15 * Math.sin(2 * Math.PI * 1500 * t) * kickEnv;
    voiceL[i] = v;
    voiceR[i] = v * 0.9;
    musicL[i] = m;
    musicR[i] = m * 0.95;
  }

  // 4A: Streaming vocalBalance matches reference full-buffer calculation exactly.
  const band = [...butterworth("highpass", 300, sr, 2), ...butterworth("lowpass", 5000, sr, 2)];
  const refSung = filtered(mono([voiceL, voiceR]), band);
  const refPlayed = filtered(mono([musicL, musicR]), band);
  const block = Math.round(sr * 0.4);
  const levels: Array<[number, number]> = [];
  for (let from = 0; from + block <= frames; from += block) {
    let v = 0, m = 0;
    for (let i = from; i < from + block; i++) { v += refSung[i] ** 2; m += refPlayed[i] ** 2; }
    levels.push([v / block, m / block]);
  }
  const loudest = levels.reduce((most, [v]) => Math.max(most, v), 0);
  let rv = 0, rm = 0;
  for (const [a, b] of levels) if (a > loudest / 100) { rv += a; rm += b; }
  const refDb = Math.round((10 * Math.log10(rv / rm)) * 10) / 10;
  assert.equal(vocalBalance([voiceL, voiceR], [musicL, musicR], sr), refDb);

  // 4B: hitLift produces non-zero transient boost on percussive input.
  const lifted = hitLift([musicL, musicR], sr, 1);
  assert.equal(lifted.length, 2);
  assert.equal(lifted[0].length, frames);
  assert.ok(lifted[0].some((x) => Math.abs(x) > 1e-4));

  // 4C: filteredRmsEnvelope matches rmsEnvelope(filtered(...)) bit-for-bit within float tolerance.
  const clickFilters = [...butterworth("highpass", 1000, sr, 4), ...butterworth("lowpass", 4000, sr, 4)];
  const mSig = mono([musicL, musicR]);
  const refEnv = rmsEnvelope(filtered(mSig, clickFilters), sr, 5, 10);
  const streamEnv = filteredRmsEnvelope(mSig, clickFilters, sr, 5, 10);
  assert.equal(streamEnv.length, refEnv.length);
  for (let i = 0; i < refEnv.length; i++) {
    assert.ok(Math.abs(streamEnv[i] - refEnv[i]) < 1e-6, `mismatch at step ${i}: ${streamEnv[i]} vs ${refEnv[i]}`);
  }

  // 4D: mixcheck with stems reports accurate stemsMatch without full-mix sum buffer.
  const sumL = new Float32Array(frames);
  const sumR = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    sumL[i] = voiceL[i] + musicL[i];
    sumR[i] = voiceR[i] + musicR[i];
  }
  const report = mixcheck({ name: "mix", path: "mix.wav", channels: [sumL, sumR], sampleRate: sr }, {
    stems: [
      { name: "voice", path: "voice.wav", channels: [voiceL, voiceR], sampleRate: sr },
      { name: "music", path: "music.wav", channels: [musicL, musicR], sampleRate: sr },
    ],
  });
  assert.ok(report.stemsMatch, "stemsMatch should be computed");
  assert.ok(report.stemsMatch.correlation > 0.999, `expected ~1.0 correlation, got ${report.stemsMatch.correlation}`);
  assert.ok(Math.abs(report.stemsMatch.levelDb) < 0.1, `expected ~0 dB level diff, got ${report.stemsMatch.levelDb}`);

  // 4E: masterSong enforces OMNISYNTH_MAX_DECODED_BYTES across voice working buffers (`all` and `sung`).
  const origBudget = process.env.OMNISYNTH_MAX_DECODED_BYTES;
  // 2 seconds stereo float32 = 2 * 48000 * 2 * 4 = 768,000 bytes.
  // Give 1.6 MiB: fits `voices` (768 KiB) + silent `mix` (768 KiB) = 1.5 MiB, leaving no room for `all` (768 KiB).
  process.env.OMNISYNTH_MAX_DECODED_BYTES = String(Math.round(1.6 * 1024 * 1024));
  try {
    await assert.rejects(
      () =>
        masterSong(
          { version: 3, timestamp: 0, bpm: 120, timeSignature: [4, 4], key: "C", scale: "minor", tracks: [], customPatches: [], sections: [], arrangement: [] },
          {
            seconds: 2,
            offline: true,
            settings: { lufs: -14, dynamics: "balanced", width: 1, low: 0, high: 0, asks: [], parts: [{ part: "vocals", gain: 0, bright: 2, punch: 0.5 }] },
            voices: [{ id: "v1", name: "Vocals", channels: [voiceL, voiceR] }],
          },
        ),
      /exceeds maximum budget/i,
    );
  } finally {
    if (origBudget === undefined) delete process.env.OMNISYNTH_MAX_DECODED_BYTES;
    else process.env.OMNISYNTH_MAX_DECODED_BYTES = origBudget;
  }

  // 4F: Windows reserved DOS device names in sample cache host directories are prefixed with `_`.
  for (const host of ["con.example.com", "nul.cdn.org", "aux.site", "prn.host", "com1.example.com", "lpt9.example.com"]) {
    const key = cacheKeyForUrl(`https://${host}/kit.wav`);
    assert.equal(basename(key.dir), `_${host}`, `${host} cache dir must be prefixed with _`);
  }
  assert.equal(basename(cacheKeyForUrl("https://cdn.example.com/kit.wav").dir), "cdn.example.com");
});

test("Pass 104 (5): Browser Studio sign-out/eviction disposes SolidJS root, portals, mic capture, AudioDeck unsaved takes, and Strudel iframe", () => {
  const indexSrc = readFileSync(resolve("src/index.tsx"), "utf8");
  assert.match(indexSrc, /onStudioClear\(/);
  assert.match(indexSrc, /disposeRoot\s*=\s*render\(/);
  assert.match(indexSrc, /dispose\?\.\(\)/);

  const dittoFilesSrc = readFileSync(resolve("src/components/DittoFiles.tsx"), "utf8");
  assert.match(dittoFilesSrc, /onCleanup\(onStudioClear\(/);
  assert.match(dittoFilesSrc, /dialog\?\.open/);

  const micSrc = readFileSync(resolve("src/components/Microphone.tsx"), "utf8");
  assert.match(micSrc, /onCleanup\(onStudioLeave\(\(\)\s*=>\s*cancel\?\.\(\)\)\)/);

  const appStoreSrc = readFileSync(resolve("src/stores/app.ts"), "utf8");
  assert.match(appStoreSrc, /engine\.clear\(\{\s*purgeUnsavedTakes:\s*true\s*\}\)/);

  const strudelSrc = readFileSync(resolve("src/engine/strudel.ts"), "utf8");
  assert.match(strudelSrc, /onStudioClear\(\(\)\s*=>\s*\{[\s\S]*runningScore\s*=\s*"";[\s\S]*resetFrame\(frame,\s*revision,[\s\S]*true\)/);

  const projectsSrc = readFileSync(resolve("src/components/Projects.tsx"), "utf8");
  assert.match(projectsSrc, /onStudioClear\(\(\)\s*=>\s*\{\s*pendingImport\s*=\s*"";\s*\}\)/);

  const transportSrc = readFileSync(resolve("src/lib/transport.ts"), "utf8");
  assert.match(transportSrc, /onStudioClear\(\(\)\s*=>\s*\{[\s\S]*setInputs\(\[\]\);[\s\S]*setDevice\(""\);[\s\S]*setArmed\(""\);/);
});
