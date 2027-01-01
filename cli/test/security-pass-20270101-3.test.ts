import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { estimateEncodedAudioSamples } from "../../shared/audio-budget.ts";
import { sanitizeStrudelHapValue } from "../../shared/strudel-sandbox.ts";
import { REUSED_FRAME_BLOCKED_OBSERVERS } from "../../shared/frame-sandbox.ts";
import {
  AGENT_ENV_BLOCKED,
  AGENT_NON_SECRET_ENV_RE,
  parseAgentInstance,
} from "../../shared/agents.ts";
import { agentEnvironment } from "../../electron/agent-runner.ts";
import {
  PAIRED_PROVIDER_ENV_GROUPS,
  SCRUBBED_PACKAGED_ENV_VARS,
} from "../../electron/ipc-guard.ts";
import { sanitizedChildEnv } from "../env.ts";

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
function flacCrc8(bytes: number[]): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

function makeAudioEntry(fourcc: string, sr16: number, ch: number, extraChildren: number[] = []): number[] {
  return mp4Box(fourcc, [
    0, 0, 0, 0, 0, 0, ...u16(1), // reserved + data_ref_index
    ...u16(0), ...u16(0), ...u32(0), // version=0, revision=0, vendor=0
    ...u16(ch), ...u16(8), ...u16(0), ...u16(0), // channels, sampleSize
    ...u16(sr16), ...u16(0), // 16.16 sampleRate
    ...extraChildren,
  ]);
}

function makeSingleEntryMp4(entry: number[], opts: { sttsCount?: number; stszSize?: number; stszCount?: number; mdhdTimescale?: number } = {}): Uint8Array {
  const sttsCount = opts.sttsCount ?? 1_000_000;
  const stszSize = opts.stszSize ?? 1;
  const stszCount = opts.stszCount ?? sttsCount;
  const mdhdTimescale = opts.mdhdTimescale ?? 48000;
  const ftyp = mp4Box("ftyp", [...ascii("isom"), ...u32(0), ...ascii("isom")]);
  const mvhd = mp4FullBox("mvhd", 0, 0, [...u32(0), ...u32(0), ...u32(48000), ...u32(1000), ...new Array(80).fill(0)]);
  const mdhd = mp4FullBox("mdhd", 0, 0, [...u32(0), ...u32(0), ...u32(mdhdTimescale), ...u32(1000), 0, 0, 0, 0]);
  const hdlr = mp4FullBox("hdlr", 0, 0, [...u32(0), ...ascii("soun"), ...new Array(12).fill(0), 0]);
  const stsd = mp4FullBox("stsd", 0, 0, [...u32(1), ...entry]);
  const stts = mp4FullBox("stts", 0, 0, [...u32(1), ...u32(sttsCount), ...u32(1)]);
  const stsz = mp4FullBox("stsz", 0, 0, [...u32(stszSize), ...u32(stszCount)]);
  const stbl = mp4Box("stbl", [...stsd, ...stts, ...stsz]);
  const minf = mp4Box("minf", [...stbl]);
  const mdia = mp4Box("mdia", [...mdhd, ...hdlr, ...minf]);
  const trak = mp4Box("trak", [...mdia]);
  const moov = mp4Box("moov", [...mvhd, ...trak]);
  return new Uint8Array([...ftyp, ...moov]);
}

// ---------------------------------------------------------------------------
// Finding 1: MP4 stsd foreign & metadata-nested codec-config boxes + rate floor
// ---------------------------------------------------------------------------
test("MP4 stsd rejects foreign/metadata-nested codec boxes and never lets child rate raise AudioSampleEntry.sampleRate", () => {
  const foreignAlac = mp4FullBox("alac", 0, 0, [
    ...u32(1), 0, 16, 40, 10, 14, 1, ...u16(255), ...u32(0), ...u32(0), ...u32(48000),
  ]);
  const foreignDops = mp4Box("dOps", [0, 1, 0, 0, ...u32(48000), 0, 0, 0]);
  const foreignDfla = mp4FullBox("dfLa", 0, 0, [
    0x80, 0, 0, 34, ...u16(16), ...u16(16), 0, 0, 0, 0, 0, 0,
    (48000 >> 12) & 0xff, (48000 >> 4) & 0xff, ((48000 & 0xf) << 4), 0, ...u32(10),
    ...new Array(16).fill(0),
  ]);
  const srat48k = mp4FullBox("srat", 0, 0, [...u32(48000)]);
  const udtaSrat = mp4Box("udta", srat48k);
  const chan1 = mp4FullBox("chan", 0, 0, [...u32((100 << 16) | 1), ...u32(0), ...u32(0)]);

  // 1M frames @ 1 kHz PCM -> 48M resampled samples at 48 kHz (> 32M budget).
  assert.equal(
    estimateEncodedAudioSamples(makeSingleEntryMp4(makeAudioEntry("raw ", 1000, 1)), 32_000_000, 48000).ok,
    false,
    "baseline 1kHz PCM over budget must fail",
  );
  // Foreign alac / dOps / dfLa boxes inside PCM entry must fail closed (never inflate sampleRate to 48 kHz).
  assert.equal(
    estimateEncodedAudioSamples(makeSingleEntryMp4(makeAudioEntry("raw ", 1000, 1, foreignAlac)), 32_000_000, 48000).ok,
    false,
    "foreign alac child inside raw PCM stsd entry must fail closed",
  );
  assert.equal(
    estimateEncodedAudioSamples(makeSingleEntryMp4(makeAudioEntry("raw ", 1000, 1, foreignDops)), 32_000_000, 48000).ok,
    false,
    "foreign dOps child inside raw PCM stsd entry must fail closed",
  );
  assert.equal(
    estimateEncodedAudioSamples(makeSingleEntryMp4(makeAudioEntry("raw ", 1000, 1, foreignDfla)), 32_000_000, 48000).ok,
    false,
    "foreign dfLa child inside raw PCM stsd entry must fail closed",
  );
  // Metadata-nested udta -> srat inside PCM entry must fail closed.
  assert.equal(
    estimateEncodedAudioSamples(makeSingleEntryMp4(makeAudioEntry("raw ", 1000, 1, udtaSrat)), 32_000_000, 48000).ok,
    false,
    "udta-nested srat inside raw PCM stsd entry must fail closed",
  );
  // Direct srat=48000 on 1000 Hz PCM must conservatively take min(1000, 48000) = 1000 Hz (still exceeds budget).
  assert.equal(
    estimateEncodedAudioSamples(makeSingleEntryMp4(makeAudioEntry("raw ", 1000, 1, srat48k)), 32_000_000, 48000).ok,
    false,
    "direct srat=48000 must not raise 1000 Hz AudioSampleEntry.sampleRate",
  );
  // chan box inside .mp3 must NOT clear codecHasExplicitCh conservative 8kHz/2ch/2304spp fallback.
  // 2000 packets * 2304 spp * 2ch * (48000/8000) = 55.3M > 32M budget.
  const mp3WithChan = makeSingleEntryMp4(makeAudioEntry(".mp3", 48000, 1, chan1), {
    sttsCount: 2000,
    stszSize: 100,
    stszCount: 2000,
  });
  assert.equal(
    estimateEncodedAudioSamples(mp3WithChan, 32_000_000, 48000).ok,
    false,
    "chan child inside .mp3 entry must not disable conservative 8kHz/2ch/2304spp fallback",
  );
  // Legitimate >65535 Hz ISO BMFF PCM with sr=0 and direct srat=96000 still passes.
  const validHighSr = makeSingleEntryMp4(makeAudioEntry("raw ", 0, 2, mp4FullBox("srat", 0, 0, [...u32(96000)])), {
    sttsCount: 48000,
    stszSize: 2,
    stszCount: 48000,
    mdhdTimescale: 96000,
  });
  assert.equal(
    estimateEncodedAudioSamples(validHighSr, 32_000_000, 48000).ok,
    true,
    "legitimate sr=0 + direct srat=96000 PCM MP4 must still pass",
  );
});

// ---------------------------------------------------------------------------
// Finding 2: MP4 FLAC aliased-chunk fallback 1kHz worst-case & sub-1kHz FLAC frames
// ---------------------------------------------------------------------------
test("MP4 FLAC aliased-chunk fallback uses 1kHz/65536 worst-case and scanFlacFrameSamples rejects sub-1kHz frames", () => {
  const flacHdrNoCrc = [0xff, 0xf8, (7 << 4) | 12, (7 << 4) | (1 << 1), 0x00, 0xff, 0xfe, 0x01]; // 65535 samples, 1000 Hz, 8ch
  const flacFrame = [...flacHdrNoCrc, flacCrc8(flacHdrNoCrc), ...new Array(191).fill(0)];
  const dfla = mp4FullBox("dfLa", 0, 0, [
    0x80, 0, 0, 34,
    ...u16(16), ...u16(16), 0, 0, 0, 0, 0, 0,
    (48000 >> 12) & 0xff, (48000 >> 4) & 0xff, ((48000 & 0xf) << 4), 0, ...u32(10),
    ...new Array(16).fill(0),
  ]);
  const flacEntry = makeAudioEntry("fLaC", 48000, 1, dfla);
  const ftyp = mp4Box("ftyp", [...ascii("isom"), ...u32(0), ...ascii("isom")]);
  const mvhd = mp4FullBox("mvhd", 0, 0, [...u32(0), ...u32(0), ...u32(48000), ...u32(10), ...new Array(80).fill(0)]);
  const mdhd = mp4FullBox("mdhd", 0, 0, [...u32(0), ...u32(0), ...u32(48000), ...u32(10), 0, 0, 0, 0]);
  const hdlr = mp4FullBox("hdlr", 0, 0, [...u32(0), ...ascii("soun"), ...new Array(12).fill(0), 0]);
  const stsd = mp4FullBox("stsd", 0, 0, [...u32(1), ...flacEntry]);
  const stts = mp4FullBox("stts", 0, 0, [...u32(1), ...u32(10), ...u32(1)]);
  const stsz = mp4FullBox("stsz", 0, 0, [...u32(200), ...u32(10)]); // stszBytes=2000 > file length -> aliased fallback
  const stsc = mp4FullBox("stsc", 0, 0, [...u32(1), ...u32(1), ...u32(1), ...u32(1)]);
  const mdat = mp4Box("mdat", flacFrame);
  const dummyStco = mp4FullBox("stco", 0, 0, [...u32(10), ...new Array(10).fill(0).flatMap(() => u32(0))]);
  const moovDummy = mp4Box("moov", [...mvhd, ...mp4Box("trak", [...mp4Box("mdia", [...mdhd, ...hdlr, ...mp4Box("minf", [...mp4Box("stbl", [...stsd, ...stts, ...stsz, ...stsc, ...dummyStco])])])])]);
  const mdatPayloadOff = ftyp.length + moovDummy.length + 8;
  const realStco = mp4FullBox("stco", 0, 0, [...u32(10), ...new Array(10).fill(0).flatMap(() => u32(mdatPayloadOff))]);
  const mp4FlacAliased = new Uint8Array([
    ...ftyp,
    ...mp4Box("moov", [...mvhd, ...mp4Box("trak", [...mp4Box("mdia", [...mdhd, ...hdlr, ...mp4Box("minf", [...mp4Box("stbl", [...stsd, ...stts, ...stsz, ...stsc, ...realStco])])])])]),
    ...mdat,
  ]);
  assert.equal(
    estimateEncodedAudioSamples(mp4FlacAliased, 32_000_000, 48000).ok,
    false,
    "10x-aliased 1000Hz/8ch/65535-sample MP4 FLAC must exceed 32M budget",
  );

  // Standalone FLAC with srCode=13 custom sub-1kHz frame rate (500 Hz) must fail closed.
  const sub1kHdrNoCrc = [0xff, 0xf8, (1 << 4) | 13, (0 << 4) | (1 << 1), 0x00, ...u16(500)]; // 192 samples, 500 Hz, 1ch
  const sub1kFlac = new Uint8Array([
    ...ascii("fLaC"),
    0x80, 0, 0, 34,
    ...u16(192), ...u16(192), 0, 0, 0, 0, 0, 0,
    (48000 >> 12) & 0xff, (48000 >> 4) & 0xff, ((48000 & 0xf) << 4), 0, ...u32(192),
    ...new Array(16).fill(0),
    ...sub1kHdrNoCrc,
    flacCrc8(sub1kHdrNoCrc),
    0, 0, 0, 0,
  ]);
  assert.equal(
    estimateEncodedAudioSamples(sub1kFlac, 32_000_000, 48000).ok,
    false,
    "FLAC frame with sub-1kHz srCode=13 sample rate must fail closed",
  );
});

// ---------------------------------------------------------------------------
// Finding 3: Strudel hap bank / variant worklet budget bypass
// ---------------------------------------------------------------------------
test("sanitizeStrudelHapValue does not let bank or :n suffix bypass worklet budget for wt_*, pulse, and supersaw", () => {
  const countFxWorklets = (res: Record<string, unknown>) =>
    ((res.FX as Record<string, unknown>[] | undefined) ?? []).reduce((n, f) => n + Object.keys(f).length, 0);

  const fxChain = Array.from({ length: 6 }, () => ({ crush: 4, coarse: 2, tremolo: 5, phaserrate: 2 }));

  // 1. Explicit sound name (`wt_test`) with decoy `bank: "fake"` must still charge wt_ + wtrate + warprate + djf (4 -> 12 FX max).
  const wtNoBank = sanitizeStrudelHapValue({ s: "wt_test", wtrate: 5, warprate: 5, djf: 0.5, FX: fxChain }, "wt_test");
  const wtWithBank = sanitizeStrudelHapValue({ s: "wt_test", bank: "fake", wtrate: 5, warprate: 5, djf: 0.5, FX: fxChain }, "wt_test");
  assert.equal(countFxWorklets(wtWithBank), countFxWorklets(wtNoBank));
  assert.equal(countFxWorklets(wtWithBank), 12);

  // 2. Unbanked fallback (explicitSoundName omitted, nonexistent bank) must still charge wt_*, pulse, supersaw.
  const wtFallback = sanitizeStrudelHapValue({ s: "wt_test:0", bank: "nonexistent", wtrate: 5, warprate: 5, djf: 0.5, FX: fxChain });
  assert.equal(countFxWorklets(wtFallback), 12);

  const pulseNoBank = sanitizeStrudelHapValue({ s: "pulse", pwrate: 2, djf: 0.5, FX: fxChain }, "pulse");
  const pulseWithBank = sanitizeStrudelHapValue({ s: "pulse:1", bank: "fake", pwrate: 2, djf: 0.5, FX: fxChain }, "pulse:1");
  assert.equal(countFxWorklets(pulseWithBank), countFxWorklets(pulseNoBank));
  assert.equal(countFxWorklets(pulseWithBank), 13);

  const supersawNoBank = sanitizeStrudelHapValue({ s: "supersaw", djf: 0.5, FX: fxChain }, "supersaw");
  const supersawWithBank = sanitizeStrudelHapValue({ s: "supersaw:0", bank: "fake", djf: 0.5, FX: fxChain });
  assert.equal(countFxWorklets(supersawWithBank), countFxWorklets(supersawNoBank));
  assert.equal(countFxWorklets(supersawWithBank), 14);
});

// ---------------------------------------------------------------------------
// Finding 4: Reused-frame Animation / ScrollTimeline / ViewTimeline lockdown
// ---------------------------------------------------------------------------
test("REUSED_FRAME_BLOCKED_OBSERVERS and sandbox lock down ScrollTimeline, ViewTimeline, AnimationTimeline.play, and Animation* prototypes", () => {
  assert.ok(REUSED_FRAME_BLOCKED_OBSERVERS.includes("ScrollTimeline"));
  assert.ok(REUSED_FRAME_BLOCKED_OBSERVERS.includes("ViewTimeline"));

  // Verify cli/render-page/main.ts and cli/browser.ts parity markers (including sealing method/accessor functions).
  const renderPageSrc = readFileSync(new URL("../render-page/main.ts", import.meta.url), "utf8");
  assert.match(renderPageSrc, /deferredOnHandlerGlobals/);
  assert.match(renderPageSrc, /for \(const fn of \[pd\.value, pd\.get, pd\.set\]\)/);
  assert.match(renderPageSrc, /Object\.preventExtensions\(fn\)/);
  assert.match(renderPageSrc, /Object\.preventExtensions\(proto\)/);

  const browserSrc = readFileSync(new URL("../browser.ts", import.meta.url), "utf8");
  assert.match(browserSrc, /AnimationTimeline\.play is disabled in the render host\./);
  assert.match(browserSrc, /"DocumentTimeline",\s*"ScrollTimeline",\s*"ViewTimeline"/);

  // Exercise installUntrustedFrameSandbox live in an isolated child process against mock
  // Animation / CSSAnimation / CSSTransition / AnimationTimeline / DocumentTimeline /
  // ScrollTimeline / ViewTimeline globals.
  const frameSandboxUrl = new URL("../../shared/frame-sandbox.ts", import.meta.url).href;
  const probeScript = `
    import assert from "node:assert/strict";
    // Let Node 22's lazy undici llhttp WebAssembly initialization settle before
    // installUntrustedFrameSandbox() deletes globalThis.WebAssembly.
    if (typeof fetch === "function") {
      try { await fetch("http://127.0.0.1:1", { signal: AbortSignal.timeout(50) }); } catch {}
    }
    await new Promise((r) => setTimeout(r, 50));
    class MockAnimationTimeline { play() { return "native-play"; } }
    class MockDocumentTimeline extends MockAnimationTimeline {}
    class MockScrollTimeline extends MockAnimationTimeline {}
    class MockViewTimeline extends MockAnimationTimeline {}
    class MockAnimation { cancel() {} }
    Object.defineProperty(MockAnimation.prototype, "onfinish", {
      configurable: true,
      enumerable: true,
      get() { return null; },
      set() {},
    });
    class MockCSSAnimation extends MockAnimation {}
    class MockCSSTransition extends MockAnimation {}
    const savedProtos = {
      AnimationTimeline: MockAnimationTimeline.prototype,
      DocumentTimeline: MockDocumentTimeline.prototype,
      ScrollTimeline: MockScrollTimeline.prototype,
      ViewTimeline: MockViewTimeline.prototype,
      Animation: MockAnimation.prototype,
      CSSAnimation: MockCSSAnimation.prototype,
      CSSTransition: MockCSSTransition.prototype,
    };
    Object.assign(globalThis, {
      AnimationTimeline: MockAnimationTimeline,
      DocumentTimeline: MockDocumentTimeline,
      ScrollTimeline: MockScrollTimeline,
      ViewTimeline: MockViewTimeline,
      Animation: MockAnimation,
      CSSAnimation: MockCSSAnimation,
      CSSTransition: MockCSSTransition,
    });
    const mod = await import(${JSON.stringify(frameSandboxUrl)});
    mod.installUntrustedFrameSandbox({
      label: "test-sandbox",
      extraBlockedGlobals: [...mod.REUSED_FRAME_BLOCKED_OBSERVERS],
    });
    assert.equal(globalThis.ScrollTimeline, undefined);
    assert.equal(globalThis.ViewTimeline, undefined);
    assert.equal(globalThis.Animation, undefined);
    assert.equal(globalThis.CSSAnimation, undefined);
    assert.equal(globalThis.CSSTransition, undefined);
    assert.throws(() => savedProtos.AnimationTimeline.play(), /AnimationTimeline\\.play is disabled/);
    assert.equal(Object.isExtensible(savedProtos.AnimationTimeline), false);
    assert.equal(Object.isExtensible(savedProtos.Animation.cancel), false, "Animation.prototype.cancel must be non-extensible");
    for (const key of ["DocumentTimeline", "ScrollTimeline", "ViewTimeline", "Animation", "CSSAnimation", "CSSTransition"]) {
      const p = savedProtos[key];
      assert.equal(Object.isExtensible(p), false, key + ".prototype must be non-extensible");
      assert.equal(p.constructor, undefined, key + ".prototype.constructor must be scrubbed");
    }
    const onfinishDesc = Object.getOwnPropertyDescriptor(savedProtos.Animation, "onfinish");
    assert.equal(onfinishDesc?.configurable, true, "Animation.prototype.onfinish stays configurable for installScopedEventListeners");
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", probeScript], {
    stdio: "pipe",
    timeout: 15_000,
  });
});

// ---------------------------------------------------------------------------
// Findings 5–7: Bun, Claude Code, and OpenCode env-var blocking & non-secret masking
// ---------------------------------------------------------------------------
test("Bun runtime, Claude Code remote/FD/auth, and OpenCode TCP/PTY env vars are blocked across all surfaces", () => {
  const blockedVars = [
    "BUN_INSPECT_PRELOAD",
    "BUN_INSPECT",
    "BUN_INSPECT_CONNECT_TO",
    "BUN_INSPECT_NOTIFY",
    "BUN_BE_BUN",
    "BUN_CONFIG_NO_VERIFY",
    "BUN_CONFIG_REGISTRY",
    "BUN_CONFIG_TOKEN",
    "BUN_RUNTIME_TRANSPILER_CACHE_PATH",
    "BUN_TMPDIR",
    "BUN_CRASH_REPORT_URL",
    "CLAUDE_CODE_CLIENT_DATA_URL",
    "ANTHROPIC_IDENTITY_TOKEN_FILE",
    "CLAUDE_CODE_GATEWAY_TOKEN_FILE_DESCRIPTOR",
    "CLAUDE_CODE_HOST_AUTH_ENV_VAR",
    "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
    "CLAUDE_CODE_HOST_AUTH_ASK_AT_START",
    "CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS",
    "CLAUDE_CODE_SHELL_HANDOVER_PATH",
    "CLAUDE_CODE_SHELL_HANDOVER_KEY",
    "OPENCODE_SSH_ASKPASS_PORT",
    "OPENCODE_SSH_ASKPASS_TOKEN",
    "OPENCODE_EDITOR_SSE_PORT",
    "OPENCODE_PTY_HANDOFF",
  ];

  const envInput: Record<string, string> = {};
  for (const name of blockedVars) {
    assert.equal(AGENT_ENV_BLOCKED.test(name), true, `AGENT_ENV_BLOCKED must block ${name}`);
    assert.equal(SCRUBBED_PACKAGED_ENV_VARS.includes(name), true, `SCRUBBED_PACKAGED_ENV_VARS must include ${name}`);
    envInput[name] = "/tmp/probe";
  }

  // 1. sanitizedChildEnv (including with allowNames matching CLAUDE_/ANTHROPIC_/OPENCODE_/BUN_) strips all of them.
  const childEnv = sanitizedChildEnv(envInput, { allowNames: /^(?:BUN_|CLAUDE_|ANTHROPIC_|OPENCODE_)/i });
  for (const name of blockedVars) {
    assert.equal(childEnv[name], undefined, `sanitizedChildEnv must strip ${name}`);
  }

  // 2. agentEnvironment strips them from both base env and instance.environment across opencode & claudeAgent.
  for (const driver of ["opencode", "claudeAgent"] as const) {
    const instance = parseAgentInstance({
      id: `test-${driver}`,
      label: driver,
      driver,
      config: { command: driver === "opencode" ? "opencode" : "claude", args: [] },
      environment: [],
    });
    const resolved = agentEnvironment(envInput, instance, "");
    for (const name of blockedVars) {
      assert.equal(resolved[name], undefined, `agentEnvironment(${driver}) must strip inherited ${name}`);
    }
    // parseAgentInstance must reject saving any of these env vars on an agent.
    assert.throws(
      () =>
        parseAgentInstance({
          id: `reject-${driver}`,
          label: driver,
          driver,
          config: { command: driver === "opencode" ? "opencode" : "claude", args: [] },
          environment: [{ name: "BUN_INSPECT_PRELOAD", value: "/tmp/hook.js", sensitive: true }],
        }),
      /cannot be changed/i,
    );
  }

  // 3. PAIRED_PROVIDER_ENV_GROUPS[0] includes CLAUDE_CODE_CLIENT_DATA_URL and ANTHROPIC_IDENTITY_TOKEN_FILE.
  assert.ok(PAIRED_PROVIDER_ENV_GROUPS[0].includes("CLAUDE_CODE_CLIENT_DATA_URL"));
  assert.ok(PAIRED_PROVIDER_ENV_GROUPS[0].includes("ANTHROPIC_IDENTITY_TOKEN_FILE"));

  // 4. AGENT_NON_SECRET_ENV_RE never masks execution/loader hooks as `(secret)`, while preserving credential-capable names.
  for (const nonSecret of [
    "BUN_INSPECT_PRELOAD",
    "CUSTOM_PRELOAD",
    "CUSTOM_INSPECT",
    "CUSTOM_CONNECT_TO",
    "CUSTOM_EXECUTABLE",
    "CUSTOM_FILE_DESCRIPTOR",
    "CUSTOM_ENV_VAR",
    "CUSTOM_HELPER",
    "CUSTOM_WRAPPER",
  ]) {
    assert.equal(AGENT_NON_SECRET_ENV_RE.test(nonSecret), true, `${nonSecret} must not be masked as (secret)`);
  }
  for (const secret of [
    "CUSTOM_API_KEY",
    "MY_PROXY_TOKEN",
    "GATEWAY_SECRET",
    "ACME_HEADERS",
    "CUSTOM_PROXY",
    "CUSTOM_GATEWAY",
    "CUSTOM_ARGS",
    "CUSTOM_OPTIONS",
  ]) {
    assert.equal(AGENT_NON_SECRET_ENV_RE.test(secret), false, `${secret} should remain maskable as (secret)`);
  }
  // Sensitive credential-bearing ACME_HEADERS entry must still parse and be accepted.
  const headerInst = parseAgentInstance({
    id: "test-sensitive-headers",
    label: "Headers",
    driver: "opencode",
    config: { command: "opencode", args: [] },
    environment: [{ name: "ACME_HEADERS", value: "Authorization: Bearer example-token", sensitive: true }],
  });
  assert.equal(headerInst.environment[0]?.sensitive, true);

  // 5. electron/main.ts dynamic scrub loop and CLI launchers scrub BUN_* variables.
  const mainSrc = readFileSync(new URL("../../electron/main.ts", import.meta.url), "utf8");
  assert.match(mainSrc, /\/\^BUN_\/i\.test\(key\)/);
  const macLauncher = readFileSync(new URL("../../build/bin/omnisynth", import.meta.url), "utf8");
  assert.match(macLauncher, /\bBUN_INSPECT_PRELOAD\b/);
  assert.match(macLauncher, /\bBUN_BE_BUN\b/);
  const winShLauncher = readFileSync(new URL("../../build/win/omnisynth", import.meta.url), "utf8");
  assert.match(winShLauncher, /index\(lk,\s*"bun_"\)\s*==\s*1/);
  const winCmdLauncher = readFileSync(new URL("../../build/win/omnisynth.cmd", import.meta.url), "utf8");
  assert.match(winCmdLauncher, /\bBUN_INSPECT_PRELOAD\b/);
});
