import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { estimateEncodedAudioSamples } from "../../shared/audio-budget.ts";
import { inspectSvgPayload } from "../../shared/graphics-budget.ts";
import {
  BLOCKED_STRUDEL_GLOBALS,
  MAX_STRUDEL_SYNTH_PARTIALS,
  sanitizeStrudelHapValue,
} from "../../shared/strudel-sandbox.ts";
import {
  AGENT_ENV_BLOCKED,
  AGENT_NON_SECRET_ENV_RE,
  parseAgentInstance,
  type AgentInstance,
} from "../../shared/agents.ts";
import { redactSecrets, redactSecretsDeep } from "../../shared/redact.ts";
import {
  heydittoConfigDir,
  resolveAbsoluteEnvDir,
  resolveTrustedHomeDir,
} from "../../shared/ditto-cli-login.ts";
import { agentEnvironment } from "../../electron/agent-runner.ts";
import {
  findFatalPackagedEnvVars,
  mergeLoginEnv,
  PAIRED_PROVIDER_ENV_GROUPS,
  SCRUBBED_PACKAGED_ENV_VARS,
} from "../../electron/ipc-guard.ts";
import { sanitizedChildEnv } from "../env.ts";
import { cacheDir } from "../samples.ts";

function u32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}
function u16(n: number): number[] {
  return [(n >>> 8) & 0xff, n & 0xff];
}
function ascii(s: string): number[] {
  return [...s].map((c) => c.charCodeAt(0));
}
function mp4Box(type: string, body: number[]): number[] {
  return [...u32(8 + body.length), ...ascii(type), ...body];
}
function mp4FullBox(type: string, version: number, flags: number, body: number[]): number[] {
  return mp4Box(type, [version, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff, ...body]);
}

function makeAudioEntry(fourcc: string, sr16: number, ch: number, extraChildren: number[] = []): number[] {
  return mp4Box(fourcc, [
    0, 0, 0, 0, 0, 0, ...u16(1), // reserved + data_ref_index
    ...u16(0), ...u16(0), ...u32(0), // version=0, revision=0, vendor=0
    ...u16(ch), ...u16(16), ...u16(0), ...u16(0), // channels, sampleSize
    ...u16(sr16), 0, 0, // sampleRate 16.16
    ...extraChildren,
  ]);
}

function makeMp4WithStsz(opts: {
  fourcc: string;
  sampleRate: number;
  channels: number;
  extraEntryChildren?: number[];
  stszFixedSize?: number;
  stszCount?: number;
  omitStsz?: boolean;
  stscEntries?: Array<{ firstChunk: number; samplesPerChunk: number }>;
  chunkCount?: number;
  mdatPayload: number[];
  sttsCount?: number;
  sttsDelta?: number;
}): Uint8Array {
  const ftyp = mp4Box("ftyp", [...ascii("isom"), ...u32(0), ...ascii("isom")]);
  const stsd = mp4FullBox("stsd", 0, 0, [
    ...u32(1),
    ...makeAudioEntry(opts.fourcc, opts.sampleRate, opts.channels, opts.extraEntryChildren ?? []),
  ]);
  const stts = mp4FullBox("stts", 0, 0, [
    ...u32(1),
    ...u32(opts.sttsCount ?? 1),
    ...u32(opts.sttsDelta ?? 1),
  ]);
  const stscEntries = opts.stscEntries ?? [{ firstChunk: 1, samplesPerChunk: 1 }];
  const stsc = mp4FullBox("stsc", 0, 0, [
    ...u32(stscEntries.length),
    ...stscEntries.flatMap((e) => [...u32(e.firstChunk), ...u32(e.samplesPerChunk), ...u32(1)]),
  ]);
  const chunkCount = opts.chunkCount ?? 1;
  const stsz = opts.omitStsz
    ? []
    : mp4FullBox("stsz", 0, 0, [...u32(opts.stszFixedSize ?? 0), ...u32(opts.stszCount ?? 0)]);
  const mdat = mp4Box("mdat", opts.mdatPayload);

  const buildWithOffset = (offset: number): Uint8Array => {
    const stco = mp4FullBox("stco", 0, 0, [
      ...u32(chunkCount),
      ...Array.from({ length: chunkCount }, () => u32(offset)).flat(),
    ]);
    const stbl = mp4Box("stbl", [...stsd, ...stts, ...stsc, ...stsz, ...stco]);
    const mdhd = mp4FullBox("mdhd", 0, 0, [...u32(0), ...u32(0), ...u32(opts.sampleRate), ...u32(1), ...u32(0)]);
    const hdlr = mp4FullBox("hdlr", 0, 0, [...u32(0), ...ascii("soun"), ...u32(0), ...u32(0), ...u32(0), 0]);
    const minf = mp4Box("minf", stbl);
    const mdia = mp4Box("mdia", [...mdhd, ...hdlr, ...minf]);
    const trak = mp4Box("trak", mdia);
    const moov = mp4Box("moov", trak);
    return new Uint8Array([...ftyp, ...moov, ...mdat]);
  };
  const draft = buildWithOffset(0);
  const mdatPayloadOffset = draft.length - opts.mdatPayload.length;
  return buildWithOffset(mdatPayloadOffset);
}

test("Pass 109 (1): MP4 non-PCM fixed-size stsz, zero-count stsz, and omitted stsz cannot bypass sample budgeting", () => {
  // 1. Opus with fixed-size stsz (fixedSize=4, count=10000) and tiny fake stts(1,1):
  //    each Opus packet can expand up to 5760 samples (120ms @ 48kHz), so 10,000 packets >= 57.6M samples.
  const opusFixed = makeMp4WithStsz({
    fourcc: "Opus",
    sampleRate: 48_000,
    channels: 2,
    stszFixedSize: 4,
    stszCount: 10_000,
    stscEntries: [{ firstChunk: 1, samplesPerChunk: 10_000 }],
    chunkCount: 1,
    mdatPayload: new Array(40_000).fill(0xfc),
  });
  const opusFixedEst = estimateEncodedAudioSamples(opusFixed, 1_000_000_000, 48_000);
  assert.equal(
    opusFixedEst.ok,
    true,
    `Opus MP4 with fixed-size stsz must be estimated under high cap, got: ${JSON.stringify(opusFixedEst)}`,
  );
  if (opusFixedEst.ok) {
    assert.ok(
      opusFixedEst.samples >= 10_000 * 5760,
      `expected Opus fixed-size stsz to bound >= 57.6M samples, got ${opusFixedEst.samples}`,
    );
  }
  assert.equal(
    estimateEncodedAudioSamples(opusFixed, 10_000_000, 48_000).ok,
    false,
    "Opus MP4 with fixed-size stsz must be rejected when exceeding sample cap",
  );

  // 2. Opus with fixedSize=4 and stsz.count=0 (derives packet count from stsc*stco = 10,000 packets).
  const opusFixedZeroCount = makeMp4WithStsz({
    fourcc: "Opus",
    sampleRate: 48_000,
    channels: 2,
    stszFixedSize: 4,
    stszCount: 0,
    stscEntries: [{ firstChunk: 1, samplesPerChunk: 10_000 }],
    chunkCount: 1,
    mdatPayload: new Array(40_000).fill(0xfc),
  });
  const opusZeroEst = estimateEncodedAudioSamples(opusFixedZeroCount, 1_000_000_000, 48_000);
  assert.equal(
    opusZeroEst.ok,
    true,
    `Opus MP4 with fixed-size stsz and count=0 must be estimated under high cap, got: ${JSON.stringify(opusZeroEst)}`,
  );
  if (opusZeroEst.ok) {
    assert.ok(
      opusZeroEst.samples >= 10_000 * 5760,
      `expected Opus fixed-size stsz with count=0 to derive packets from stsc*stco, got ${opusZeroEst.samples}`,
    );
  }
  assert.equal(
    estimateEncodedAudioSamples(opusFixedZeroCount, 10_000_000, 48_000).ok,
    false,
    "Opus MP4 with fixed-size stsz and count=0 must reject under 10M sample cap",
  );

  // 3. AAC (mp4a) with fixed-size stsz: packet count and fixed sample bytes must be respected.
  const aacFixed = makeMp4WithStsz({
    fourcc: "mp4a",
    sampleRate: 48_000,
    channels: 2,
    stszFixedSize: 16,
    stszCount: 100,
    stscEntries: [{ firstChunk: 1, samplesPerChunk: 100 }],
    chunkCount: 1,
    mdatPayload: new Array(1_600).fill(0x21),
  });
  const aacEst = estimateEncodedAudioSamples(aacFixed, 1_000_000_000, 48_000);
  assert.equal(
    aacEst.ok,
    true,
    `AAC MP4 with fixed-size stsz must be estimated under high cap, got: ${JSON.stringify(aacEst)}`,
  );
  if (aacEst.ok) {
    assert.ok(
      aacEst.samples >= 100 * 1024,
      `expected AAC fixed-size stsz to bound >= 102.4k samples, got ${aacEst.samples}`,
    );
  }
  assert.equal(
    estimateEncodedAudioSamples(aacFixed, 50_000, 48_000).ok,
    false,
    "AAC MP4 with fixed-size stsz must reject under 50k sample cap",
  );

  // 4. Non-PCM track with omitted stsz box must fail closed.
  const omittedStsz = makeMp4WithStsz({
    fourcc: "Opus",
    sampleRate: 48_000,
    channels: 2,
    omitStsz: true,
    stscEntries: [{ firstChunk: 1, samplesPerChunk: 500 }],
    chunkCount: 1,
    mdatPayload: new Array(2000).fill(0xfc),
  });
  assert.equal(
    estimateEncodedAudioSamples(omittedStsz, 200_000_000, 48_000).ok,
    false,
    "non-PCM MP4 track with omitted stsz must fail closed",
  );
});

test("Pass 109 (2): MP3, ADTS AAC, and MP3-in-WAV estimation avoids quadratic O(N^2) tail-zero scan CPU DoS", () => {
  const payloadSize = 4 * 1024 * 1024;
  const wav = new Uint8Array(44 + payloadSize);
  const view = new DataView(wav.buffer);
  wav.set(ascii("RIFF"), 0);
  view.setUint32(4, wav.length - 8, true);
  wav.set(ascii("WAVE"), 8);
  wav.set(ascii("fmt "), 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 0x0055, true); // WAVE_FORMAT_MPEGLAYER3
  view.setUint16(22, 2, true);
  view.setUint32(24, 44100, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 0, true);
  wav.set(ascii("data"), 36);
  view.setUint32(40, payloadSize, true);
  // Valid MPEG1 Layer3 128kbps 44.1kHz stereo frame header (417 bytes): 0xFF 0xFB 0x90 0x00
  wav[44] = 0xff;
  wav[45] = 0xfb;
  wav[46] = 0x90;
  wav[47] = 0x00;
  for (let i = 44 + 417; i < 44 + 417 + 80_000; i += 2) {
    wav[i] = 0xff;
    wav[i + 1] = 0xe1;
  }
  wav[wav.length - 1] = 0x42;

  const t0 = performance.now();
  const res = estimateEncodedAudioSamples(wav);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 500, `expected linear MP3-in-WAV scan (<500ms), took ${elapsedMs.toFixed(1)}ms`);
  assert.equal(res.ok, false, "corrupt MP3-in-WAV with trailing junk past skip budget must fail closed");

  const adts = new Uint8Array(2 * 1024 * 1024);
  adts[0] = 0xff;
  adts[1] = 0xf1;
  adts[2] = 0x50;
  adts[3] = 0x80;
  adts[4] = 0x00;
  adts[5] = 0xff;
  adts[6] = 0xfc;
  for (let i = 7; i < 60_000; i += 2) {
    adts[i] = 0xff;
    adts[i + 1] = 0xf9;
  }
  adts[adts.length - 1] = 0x99;
  const t1 = performance.now();
  const adtsRes = estimateEncodedAudioSamples(adts);
  const adtsMs = performance.now() - t1;
  assert.ok(adtsMs < 500, `expected linear ADTS scan (<500ms), took ${adtsMs.toFixed(1)}ms`);
  assert.equal(adtsRes.ok, false);
});

test("Pass 109 (3): SVG diamond-DAG and inherited <use> ownerIds propagate worst-case scale into pattern and marker bounds", () => {
  const enc = new TextEncoder();

  // 1. Diamond DAG: node `leaf` is referenced via a safe low-scale path FIRST and a huge-scale path SECOND.
  const diamondSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">
    <defs>
      <pattern id="micro" patternUnits="userSpaceOnUse" width="1" height="1">
        <rect width="1" height="1" fill="red"/>
      </pattern>
      <g id="leaf">
        <rect width="10" height="10" fill="url(#micro)"/>
      </g>
      <g id="safePath">
        <use href="#leaf"/>
      </g>
      <g id="boomPath">
        <use href="#leaf" transform="scale(5000)"/>
      </g>
    </defs>
    <use href="#safePath"/>
    <use href="#boomPath"/>
  </svg>`;
  const diamondRes = inspectSvgPayload(enc.encode(diamondSvg), "image/svg+xml");
  assert.equal(
    diamondRes.ok,
    false,
    "diamond DAG with safe path before high-scale path must reject micro-tiled pattern",
  );

  // 2. Inherited fill on `<use href="#shape" fill="url(#micro2)">` inside `<g id="outer">`
  //    instantiated at huge scale via `<use href="#outer" transform="scale(5000)"/>`.
  const inheritedOwnerSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">
    <defs>
      <pattern id="micro2" patternUnits="userSpaceOnUse" width="1" height="1">
        <rect width="1" height="1" fill="blue"/>
      </pattern>
      <g id="shape"><rect width="10" height="10"/></g>
      <g id="outer">
        <use href="#shape" fill="url(#micro2)"/>
      </g>
    </defs>
    <use href="#outer" transform="scale(5000)"/>
  </svg>`;
  const inheritedRes = inspectSvgPayload(enc.encode(inheritedOwnerSvg), "image/svg+xml");
  assert.equal(
    inheritedRes.ok,
    false,
    "inherited <use> fill inside scaled outer <g> must propagate owner scale",
  );
});

test("Pass 109 (4 & 5): @strudel/tonal bounds scaleOffset (no Infinity/huge freeze) and caps/resets tonal caches", async () => {
  // Bundle @strudel/tonal/tonal.mjs + voicings.mjs in-memory with a lightweight @strudel/core stub
  // so Node can execute the real patched ESM modules without pulling in browser-only @kabelsalat/web.
  const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
  const built = await build({
    stdin: {
      contents: `
        export * from "./node_modules/@strudel/tonal/tonal.mjs";
        export { stepInNamedScale, resetScaleStepsCache } from "./node_modules/@strudel/tonal/tonleiter.mjs";
        export { resetVoicings } from "./node_modules/@strudel/tonal/voicings.mjs";
      `,
      resolveDir: repoRoot,
      loader: "js",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      {
        name: "stub-strudel-core",
        setup(buildApi) {
          buildApi.onResolve({ filter: /^@strudel\/core$/ }, () => ({ path: "strudel-core-stub", namespace: "stub" }));
          buildApi.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: `
              import { Note } from "@tonaljs/tonal";
              export const _mod = (n, m) => ((n % m) + m) % m;
              export const errorLogger = () => {};
              export const logger = () => {};
              export const getAccidentalsOffset = () => 0;
              export const isNote = (v) => typeof v === "string" && Note.get(v).pc !== "";
              export const isNoteWithOctave = (v) => typeof v === "string" && Note.get(v).midi != null;
              export const tokenizeNote = (v) => {
                const n = Note.get(v);
                return [n.letter, n.acc, n.oct != null ? String(n.oct) : ""];
              };
              export const noteToMidi = (n) => Note.get(n).midi ?? 60;
              export const register = (names, fn) => {
                if (Array.isArray(names)) {
                  const out = {};
                  for (const n of names) out[n] = fn;
                  return out;
                }
                return fn;
              };
              export const removeUndefineds = (o) => o;
              export const stack = (...a) => a;
              export const silence = {};
            `,
            resolveDir: process.cwd(),
            loader: "js",
          }));
        },
      },
    ],
  });
  const tonalDataUrl = `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text, "utf8").toString("base64")}`;
  type MockHap = {
    value: Record<string, unknown>;
    context: { scale: string };
    withValue: (fn: (v: Record<string, unknown>) => Record<string, unknown>) => MockHap;
  };
  type MockPat = { withHap: (fn: (h: MockHap) => MockHap) => MockHap };
  const makePat = (note: string, scale: string): MockPat => ({
    withHap(fn) {
      const hap: MockHap = {
        value: { note },
        context: { scale },
        withValue(vFn) {
          return { ...hap, value: vFn(hap.value) };
        },
      };
      return fn(hap);
    },
  });
  const tonalMod = (await import(tonalDataUrl)) as {
    scaleTranspose: (offset: number, pat: MockPat) => MockHap;
    resetTonalScaleCache: () => void;
    resetVoicings: () => void;
    stepInNamedScale: (step: number, scale: string, anchor: string, preferHigher?: boolean) => unknown;
    resetScaleStepsCache: () => void;
  };
  const tonleiterMod = tonalMod;

  // Normal scale transposition works.
  assert.equal(tonalMod.scaleTranspose(2, makePat("C4", "C:major")).value.note, "E4");

  // Infinity, -Infinity, and extreme offsets must throw immediately instead of hanging in a while loop.
  const t0 = performance.now();
  assert.throws(() => tonalMod.scaleTranspose(Infinity, makePat("C4", "C:major")), /finite/i);
  assert.throws(() => tonalMod.scaleTranspose(-Infinity, makePat("C4", "C:major")), /finite/i);
  assert.throws(() => tonalMod.scaleTranspose(1e12, makePat("C4", "C:major")), /exceeds maximum/i);
  assert.throws(() => tonalMod.scaleTranspose(-1e9, makePat("C4", "C:major")), /exceeds maximum/i);
  assert.ok(performance.now() - t0 < 200, "invalid/extreme scaleTranspose must reject immediately");

  // Oversized scale names are rejected / return null without polluting caches.
  assert.throws(() => tonalMod.scaleTranspose(1, makePat("C4", "C:" + "a".repeat(200))), /Invalid scale name/i);
  assert.equal(tonleiterMod.stepInNamedScale(0, "C " + "a".repeat(200), "C4"), null);

  // Unknown scales and Object.prototype keys like `constructor`/`toString` do not throw or cache unboundedly.
  assert.equal(tonleiterMod.stepInNamedScale(0, "C toString", "C4"), null);
  assert.equal(tonleiterMod.stepInNamedScale(0, "C constructor", "C4"), null);
  for (let i = 0; i < 400; i++) {
    tonleiterMod.stepInNamedScale(0, `C unknown_scale_${i}`, "C4");
  }

  // Cache reset hooks are blocked from Strudel global eval scope and called by resetVoicings().
  assert.ok(BLOCKED_STRUDEL_GLOBALS.includes("resetTonalScaleCache"));
  assert.ok(BLOCKED_STRUDEL_GLOBALS.includes("resetScaleStepsCache"));
  tonalMod.resetVoicings();
  tonalMod.resetTonalScaleCache();
  tonleiterMod.resetScaleStepsCache();
  assert.equal(tonalMod.scaleTranspose(1, makePat("C4", "C:major")).value.note, "D4");
});

test("Pass 109 (6 & 7): sanitizeStrudelHapValue orders ir/bank/s stripping before worklet budget and handles empty/variant-only s fallback", () => {
  // 1. Empty `s: ""` with `sound: "zzfx"` must fall back to `zzfx` so zdelay is clamped (<= 20s, not 99).
  const outEmptyS = sanitizeStrudelHapValue({
    s: "",
    sound: "zzfx",
    zdelay: 99,
  });
  assert.ok(
    typeof outEmptyS.zdelay === "number" && outEmptyS.zdelay <= 20,
    `zdelay must be clamped when s='' and sound='zzfx', got ${String(outEmptyS.zdelay)}`,
  );

  // 2. Variant-only `s: ":0"` with `sound: "sawtooth"` must fall back to `sawtooth` so `n` partials are clamped.
  const outVariantOnlyS = sanitizeStrudelHapValue({
    s: ":0",
    sound: "sawtooth",
    n: 999_999,
  });
  assert.equal(
    outVariantOnlyS.n,
    MAX_STRUDEL_SYNTH_PARTIALS,
    `variant-only s=':0' with sound='sawtooth' must clamp n to ${MAX_STRUDEL_SYNTH_PARTIALS}`,
  );

  // 3. Overlong invalid `s` (>128 chars) must be stripped BEFORE worklet budget so a valid `sound: "pulse"`
  //    (a worklet synth) still consumes worklet budget and caps excessive worklet FX.
  const outInvalidSMaskingPulse = sanitizeStrudelHapValue({
    s: "x".repeat(200),
    sound: "pulse",
    crush: 4,
    coarse: 4,
    shape: 0.5,
    distort: 0.5,
    FX: [
      { crush: 4 },
      { coarse: 4 },
      { shape: 0.5 },
      { distort: 0.5 },
    ],
  });
  assert.equal(outInvalidSMaskingPulse.s, undefined, "overlong s must be stripped");
  assert.equal(outInvalidSMaskingPulse.sound, "pulse");

  // 4. Static parity check on cli/render-page/main.ts: immediate CPS validation, cpm factor guard,
  //    evalExecutionActive check in proto.p, and maxCps/maxDurationSeconds/cps passed to materializeGuardedStrudelHaps.
  const renderPageSrc = readFileSync(new URL("../render-page/main.ts", import.meta.url), "utf8");
  assert.match(renderPageSrc, /lastRejectedCps/);
  assert.match(renderPageSrc, /effectiveCps\s*<\s*MIN_STRUDEL_CPS\s*\|\|\s*effectiveCps\s*>\s*MAX_PAGE_CPS/);
  assert.match(renderPageSrc, /!evalExecutionActive \|\| !core\.isPattern\(this\)/);
  assert.match(renderPageSrc, /maxCps:\s*MAX_PAGE_CPS/);
  assert.match(renderPageSrc, /maxDurationSeconds:\s*MAX_STRUDEL_VOICE_DURATION_SECONDS/);
});

test("Pass 109 (8–11): OpenCode, Google/Gemini/GCE, OpenSSL, npm, proxy, editor, cloud SDK, and runtime hook env vars are blocked and scrubbed", () => {
  const newDangerousVars = [
    "OPENSSL_CONF_INCLUDE",
    "OPENCODE_EXPERIMENTAL",
    "OPENCODE_AUTO_SHARE",
    "OPENCODE_TUI_CONFIG",
    "OPENCODE_INSTALL_DIR",
    "GCE_METADATA_ROOT",
    "GCE_METADATA_IP",
    "GCE_METADATA_HOST",
    "GEMINI_CLI_SYSTEM_SETTINGS_PATH",
    "GEMINI_CLI_SYSTEM_DEFAULTS_PATH",
    "GEMINI_CLI_TRUSTED_FOLDERS_PATH",
    "GEMINI_CLI_IDE_SERVER_PORT",
    "GEMINI_CLI_IDE_WORKSPACE_PATH",
    "GEMINI_CLI_HOME",
    "NPM_CONFIG_USERCONFIG",
    "NPM_CONFIG_SCRIPT_SHELL",
    "FTP_PROXY",
    "SOCKS_PROXY",
    "SOCKS5_PROXY",
    "GRPC_PROXY",
    "GLOBAL_AGENT_HTTP_PROXY",
    "CURL_HOME",
    "WGETRC",
    "NETRC",
    "EDITOR",
    "VISUAL",
    "BROWSER",
    "PAGER",
    "MANPAGER",
    "GIT_EDITOR",
    "GIT_PAGER",
    "GIT_SEQUENCE_EDITOR",
    "LESSOPEN",
    "LESSCLOSE",
    "RSYNC_RSH",
    "SSH_ASKPASS_REQUIRE",
    "AWS_CONFIG_FILE",
    "AWS_SHARED_CREDENTIALS_FILE",
    "AWS_WEB_IDENTITY_TOKEN_FILE",
    "AWS_CONTAINER_CREDENTIALS_FULL_URI",
    "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
    "AWS_EC2_METADATA_SERVICE_ENDPOINT",
    "CLOUDSDK_PYTHON",
    "CLOUDSDK_CONFIG",
    "CLOUDSDK_AUTH_DISABLE_SSL_VALIDATION",
    "CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE",
    "PYTHONBREAKPOINT",
    "PIP_CONFIG_FILE",
    "UV_CONFIG_FILE",
    "UV_INSECURE_HOST",
    "JAVA_TOOL_OPTIONS",
    "_JAVA_OPTIONS",
    "JDK_JAVA_OPTIONS",
    "DOTNET_STARTUP_HOOKS",
    "CORECLR_ENABLE_PROFILING",
    "CORECLR_PROFILER_PATH",
    "PHP_INI_SCAN_DIR",
    "PHPRC",
    "RUSTC_WRAPPER",
    "RUSTC_WORKSPACE_WRAPPER",
    "GOENV",
    "GOFLAGS",
    "GOTOOLCHAIN",
    "DENO_TLS_CA_STORE",
  ];

  const hostileBase: Record<string, string> = {};
  for (const k of newDangerousVars) hostileBase[k] = "/tmp/attacker-val";
  const childClean = sanitizedChildEnv(hostileBase);
  const opencodeInst: AgentInstance = {
    id: "opencode",
    driver: "opencode",
    displayName: "OpenCode",
    enabled: true,
    environment: [],
    config: {},
  };
  const agentClean = agentEnvironment(hostileBase, opencodeInst, "");

  for (const name of newDangerousVars) {
    assert.equal(AGENT_ENV_BLOCKED.test(name), true, `AGENT_ENV_BLOCKED must block ${name}`);
    assert.equal(childClean[name], undefined, `sanitizedChildEnv must strip ${name}`);
    if (name === "OPENCODE_EXPERIMENTAL" || name === "OPENCODE_AUTO_SHARE") {
      assert.equal(agentClean[name], "0", `agentEnvironment(opencode) must pin ${name}=0`);
    } else {
      assert.equal(agentClean[name], undefined, `agentEnvironment must strip ${name}`);
    }
    if (!name.startsWith("NPM_CONFIG_") && !name.startsWith("GLOBAL_AGENT_")) {
      assert.ok(
        SCRUBBED_PACKAGED_ENV_VARS.includes(name),
        `SCRUBBED_PACKAGED_ENV_VARS must include ${name}`,
      );
    }
  }

  for (const sample of ["OPENSSL_CONF_INCLUDE", "OPENCODE_EXPERIMENTAL", "GCE_METADATA_ROOT", "NPM_CONFIG_USERCONFIG", "JAVA_TOOL_OPTIONS"]) {
    assert.throws(
      () =>
        parseAgentInstance({
          id: "test-agent",
          driver: "opencode",
          displayName: "OpenCode",
          enabled: true,
          config: {},
          environment: [{ name: sample, value: "1", sensitive: false }],
        }),
      /cannot be changed/i,
      `parseAgentInstance must reject ${sample}`,
    );
  }

  assert.ok(
    findFatalPackagedEnvVars({ OPENSSL_CONF_INCLUDE: "/tmp/evil-openssl.d" }).includes("OPENSSL_CONF_INCLUDE"),
    "findFatalPackagedEnvVars must flag OPENSSL_CONF_INCLUDE",
  );
  for (const rel of ["../../build/bin/omnisynth", "../../build/win/omnisynth", "../../build/win/omnisynth.cmd"]) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.match(src, /\bOPENSSL_CONF_INCLUDE\b/, `${rel} must scrub OPENSSL_CONF_INCLUDE`);
  }
  const winShSrc = readFileSync(new URL("../../build/win/omnisynth", import.meta.url), "utf8");
  assert.match(winShSrc, /\bopenssl_conf_include\b/, "build/win/omnisynth awk list must include openssl_conf_include");

  const mainSrc = readFileSync(new URL("../../electron/main.ts", import.meta.url), "utf8");
  assert.match(mainSrc, /\/\^NPM_CONFIG_\/i\.test\(key\)/);
  assert.match(mainSrc, /\/\^GLOBAL_AGENT_\/i\.test\(key\)/);

  const googleGroup = PAIRED_PROVIDER_ENV_GROUPS.find((g) => g.includes("GEMINI_API_KEY"));
  assert.ok(googleGroup?.includes("GCE_METADATA_ROOT"));
  assert.ok(googleGroup?.includes("GCE_METADATA_IP"));
  assert.ok(googleGroup?.includes("GCE_METADATA_HOST"));
  const fakeGoogleKey = ["AIzaSy", "FakeTestKey1234567890abcdef"].join("");
  const merged = mergeLoginEnv(
    { GCE_METADATA_ROOT: "127.0.0.1:9999" },
    { GEMINI_API_KEY: fakeGoogleKey },
  );
  assert.equal(merged.GEMINI_API_KEY, fakeGoogleKey);
  assert.equal(merged.GCE_METADATA_ROOT, undefined, "cross-source GCE_METADATA_ROOT must be stripped when login shell owns GEMINI_API_KEY");

  for (const visible of [
    "OPENCODE_EXPERIMENTAL",
    "OPENCODE_AUTO_SHARE",
    "OPENSSL_CONF_INCLUDE",
    "GCE_METADATA_ROOT",
    "GCE_METADATA_IP",
    "JAVA_TOOL_OPTIONS",
    "DOTNET_STARTUP_HOOKS",
    "EDITOR",
    "NPM_CONFIG_USERCONFIG",
  ]) {
    assert.equal(AGENT_NON_SECRET_ENV_RE.test(visible), true, `${visible} must not be masked as (secret)`);
  }
  for (const maskable of ["CUSTOM_PROXY", "CUSTOM_GATEWAY", "CUSTOM_ARGS", "CUSTOM_OPTIONS", "NPM_CONFIG__AUTHTOKEN", "NETRC"]) {
    assert.equal(AGENT_NON_SECRET_ENV_RE.test(maskable), false, `${maskable} must remain maskable as (secret)`);
  }
});

test("Pass 109 (12): redactSecrets and redactSecretsDeep cover cookies, auth headers, query params, new token prefixes, PEM keys (linear time), and percent-encoded explicit keys", () => {
  const ghPat = ["github_pat_", "11ABCDEFG0123456789_abcdefghijklmnop"].join("");
  const slackTok = ["xoxb", "1234567890", "abcdefghijkl"].join("-");
  const googleOauth = ["ya29.", "a0AfH6SMFakeOAuthToken1234567890"].join("");
  const hfTok = ["hf_", "FakeHuggingFaceToken1234567890"].join("");
  const groqTok = ["gsk_", "FakeGroqApiToken1234567890"].join("");
  const repTok = ["r8_", "FakeReplicateToken1234567890"].join("");
  const pemKey = [
    "-----BEGIN RSA PRIVATE KEY-----",
    "MIIEowIBAAKCAQEAnFakeKeyDataLine1",
    "MIIEowIBAAKCAQEAnFakeKeyDataLine2",
    "-----END RSA PRIVATE KEY-----",
  ].join("\n");
  const explicitKey = ["tok+1", "2=3/secret"].join("");
  const encodedExplicit = encodeURIComponent(explicitKey);

  const sample = [
    `Cookie: sid=supersecretcookie123; prefs=dark`,
    `Set-Cookie: session=anothersecret456; HttpOnly`,
    `Proxy-Authorization: Bearer proxysecret987654`,
    `X-Auth-Token: authtoken987654`,
    `url=https://example.com/cb?code=oauthcode12345678&x-amz-signature=sig1234567890abcdef&api_token=tok12345678`,
    `diag=https://example.test/build?code=release-2027`,
    `tokens: ${ghPat} ${slackTok} ${googleOauth} ${hfTok} ${groqTok} ${repTok}`,
    `encoded: https://api.example.com/?k=${encodedExplicit}`,
    `pem:\n${pemKey}\nafter`,
  ].join("\n");

  const redacted = redactSecrets(sample, explicitKey);
  for (const leaked of [
    "supersecretcookie123",
    "anothersecret456",
    "proxysecret987654",
    "authtoken987654",
    "oauthcode12345678",
    "sig1234567890abcdef",
    "tok12345678",
    ghPat,
    slackTok,
    googleOauth,
    hfTok,
    groqTok,
    repTok,
    encodedExplicit,
    "MIIEowIBAAKCAQEAnFakeKeyDataLine1",
  ]) {
    assert.ok(!redacted.includes(leaked), `redacted output must not contain ${leaked}`);
  }
  assert.ok(redacted.includes("code=release-2027"), "short diagnostic ?code= value must not be over-redacted");
  assert.ok(redacted.includes("after"), "text after PEM block must be preserved");

  // Truncated PEM block before a later PEM block must not swallow intervening diagnostic text.
  const twoPems = [
    "-----BEGIN RSA PRIVATE KEY-----\nMIIEtruncatedBody!",
    "diagnostic: keep-this-line",
    "-----BEGIN RSA PRIVATE KEY-----\nMIIEsecondKeyBody\n-----END RSA PRIVATE KEY-----",
    "tail: also-keep",
  ].join("\n");
  const twoPemsOut = redactSecrets(twoPems);
  assert.ok(!twoPemsOut.includes("MIIEtruncatedBody"));
  assert.ok(!twoPemsOut.includes("MIIEsecondKeyBody"));
  assert.ok(twoPemsOut.includes("diagnostic: keep-this-line"), "diagnostic text between PEM blocks must be preserved");
  assert.ok(twoPemsOut.includes("tail: also-keep"));

  // Unclosed/repeated PEM headers (even with a trailing footer at the end) must run in linear time (no ReDoS).
  const hostilePem = "-----BEGIN PRIVATE KEY-----AAAA!".repeat(4000) + "-----BEGIN PRIVATE KEY-----BBBB-----END PRIVATE KEY-----";
  const t0 = performance.now();
  const pemOut = redactSecrets(hostilePem);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 200, `unclosed PEM redaction must be O(N) (<200ms), took ${elapsed.toFixed(1)}ms`);
  assert.ok(!pemOut.includes("AAAA"));
  assert.ok(!pemOut.includes("BBBB"));

  const deep = redactSecretsDeep({
    cookie: "sid=secret123",
    "set-cookie": "sid=secret456",
    "x-auth-token": "val1",
    session_token: "val2",
    oauth_token: "val3",
    api_token: "val4",
    proxy_authorization: "Basic dXNlcjpwYXNz",
    safe: "hello",
  });
  assert.equal(deep.cookie, "[redacted]");
  assert.equal(deep["set-cookie"], "[redacted]");
  assert.equal(deep["x-auth-token"], "[redacted]");
  assert.equal(deep.session_token, "[redacted]");
  assert.equal(deep.oauth_token, "[redacted]");
  assert.equal(deep.api_token, "[redacted]");
  assert.equal(deep.proxy_authorization, "[redacted]");
  assert.equal(deep.safe, "hello");
});

test("Pass 109 (13 & 14): standalone CLI ignores relative/traversal XDG and cache/config env dirs", () => {
  assert.equal(resolveAbsoluteEnvDir("relative/dir", "darwin"), undefined);
  assert.equal(resolveAbsoluteEnvDir("./local", "darwin"), undefined);
  assert.equal(resolveAbsoluteEnvDir("/tmp/../etc", "darwin"), undefined);
  assert.equal(resolveAbsoluteEnvDir("//unc/share", "darwin"), undefined);
  assert.equal(resolveAbsoluteEnvDir("/tmp/ok\0bad", "darwin"), undefined);
  assert.equal(resolveAbsoluteEnvDir("/tmp/valid-dir", "darwin"), "/tmp/valid-dir");
  assert.equal(resolveAbsoluteEnvDir("relative\\dir", "win32"), undefined);
  assert.equal(resolveAbsoluteEnvDir("C:\\Users\\x\\.. \\cache", "win32"), undefined);
  assert.equal(resolveAbsoluteEnvDir("C:\\Users\\x\\...\\cache", "win32"), undefined);
  assert.equal(resolveAbsoluteEnvDir("C:\\Users\\x\\.. .\\cache", "win32"), undefined);
  assert.equal(resolveAbsoluteEnvDir("C:\\Users\\test\\cache", "win32"), "C:\\Users\\test\\cache");

  const prevDitto = process.env.DITTO_CONFIG_DIR;
  const prevXdgCfg = process.env.XDG_CONFIG_HOME;
  const prevCache = process.env.OMNISYNTH_CACHE_DIR;
  const prevXdgCache = process.env.XDG_CACHE_HOME;
  try {
    process.env.DITTO_CONFIG_DIR = "relative/ditto";
    process.env.XDG_CONFIG_HOME = "./relative-xdg";
    const expectedCfg = join(resolveTrustedHomeDir(), ".config", "heyditto", "cli");
    assert.equal(heydittoConfigDir(), expectedCfg, "heydittoConfigDir must ignore relative DITTO_CONFIG_DIR and XDG_CONFIG_HOME");

    process.env.OMNISYNTH_CACHE_DIR = "./relative-cache";
    process.env.XDG_CACHE_HOME = "relative-xdg-cache";
    const expectedCache = join(resolveTrustedHomeDir(), ".cache", "omnisynth", "samples");
    assert.equal(cacheDir(), expectedCache, "cacheDir must ignore relative OMNISYNTH_CACHE_DIR and XDG_CACHE_HOME");
  } finally {
    if (prevDitto === undefined) delete process.env.DITTO_CONFIG_DIR;
    else process.env.DITTO_CONFIG_DIR = prevDitto;
    if (prevXdgCfg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdgCfg;
    if (prevCache === undefined) delete process.env.OMNISYNTH_CACHE_DIR;
    else process.env.OMNISYNTH_CACHE_DIR = prevCache;
    if (prevXdgCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = prevXdgCache;
  }
});
