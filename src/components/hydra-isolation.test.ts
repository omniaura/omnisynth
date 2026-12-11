// Run with `bun run test:ui`. Static checks of the visuals isolation contract:
// agent- or user-written Hydra code runs only in the sandboxed hydra/ frame,
// never in the privileged renderer that has window.omnisynth. The runtime
// check (window.omnisynth undefined inside the frame) is in
// scripts/conversation-smoke.mjs, run by Package QA on the packaged app.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

test("HydraCanvas hosts the sketch in an allow-scripts-only iframe and talks only to it", () => {
  const src = read("src/components/HydraCanvas.tsx");
  const sandboxes = [...src.matchAll(/sandbox="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(sandboxes, ["allow-scripts"], "exactly one iframe, sandboxed to allow-scripts (no allow-same-origin)");
  assert.match(src, /<iframe/);
  assert.match(src, /\/hydra\/index\.html/);
  for (const call of src.matchAll(/([\w?.]+)\.postMessage\(/g)) {
    assert.match(call[1], /frameRef\?*\.contentWindow\?*$/, `postMessage only to the hydra frame, not ${call[1]}`);
  }
  assert.match(src, /event\.source\s*!==\s*frameRef\.contentWindow/, "messages accepted only from the hydra frame");
});

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(join(ROOT, path)).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

test("the renderer never evaluates code", () => {
  for (const file of sources("src")) {
    const src = read(file);
    assert.doesNotMatch(src, /(^|[^\w.$])eval\s*\(/, `${file} calls eval`);
    assert.doesNotMatch(src, /new\s+Function\s*\(/, `${file} uses new Function`);
    assert.doesNotMatch(src, /(^|[^\w.$])Function\s*\(/, `${file} calls Function()`);
  }
});

test("the preload never reaches sub-frames", () => {
  assert.doesNotMatch(read("electron/main.ts"), /nodeIntegrationInSubFrames\s*:\s*true/);
});

test("the hydra frame has no privileged surface and checks who is talking", () => {
  const src = read("hydra/main.ts").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  assert.doesNotMatch(src, /omnisynth\s*[.?[]/, "no window.omnisynth access");
  assert.doesNotMatch(src, /parent\.document/);
  assert.doesNotMatch(src, /\brequire\s*\(/);
  assert.match(src, /event\.source\s*!==\s*parent/);
  assert.match(src, /event\.origin/, "validates the sender's origin");
});

test("the asset server's hydra CSP allows no network access", () => {
  const src = read("electron/strudel-assets.ts");
  const csp = /hydra:\s*`([^`]*)`/.exec(src)?.[1];
  assert.ok(csp, "hydra CSP defined");
  assert.match(csp!, /default-src 'none'/);
  assert.match(csp!, /frame-src 'none'/);
  assert.match(csp!, /object-src 'none'/);
  const connect = /connect-src ([^;]*)/.exec(csp!)?.[1]?.trim();
  assert.ok(connect === undefined || connect === "'none'" || connect === "'self'", `connect-src must be none/self, got ${connect}`);
  const strudelCsp = /strudel:\s*`([^`]*)`/.exec(src)?.[1];
  assert.ok(strudelCsp, "strudel CSP defined");
  assert.match(strudelCsp!, /frame-src 'none'/);
  assert.match(strudelCsp!, /object-src 'none'/);
  assert.match(strudelCsp!, /worker-src blob:/);
  assert.match(csp!, /worker-src 'none'/);
});

test("main renderer CSP disables objects, base-uri, and form-action", () => {
  const html = read("index.html");
  const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1];
  assert.ok(csp, "index.html CSP defined");
  assert.match(csp!, /object-src 'none'/);
  assert.match(csp!, /base-uri 'none'/);
  assert.match(csp!, /form-action 'none'/);
});

test("hydra scope uses own-property checks, binds primordials, installs shared sandbox/graphics caps, disables Web Audio, caps resolution, and avoids wildcard postMessage on dev origins", () => {
  const src = read("hydra/main.ts");
  const sandbox = read("shared/frame-sandbox.ts");
  const graphics = read("shared/graphics-budget.ts");
  assert.match(src, /const _ObjectHasOwn = Object\.hasOwn/);
  assert.match(src, /_ObjectHasOwn\(live,\s*key\)/);
  assert.match(src, /_ObjectHasOwn\(synth,\s*key\)/);
  assert.doesNotMatch(src, /key\s+in\s+(live|synth)\b/);
  assert.match(src, /initialReplyOrigin/);
  assert.match(src, /const _isSafeInteger = Number\.isSafeInteger/);
  assert.match(src, /installUntrustedFrameSandbox/);
  assert.match(src, /"AudioContext"/);
  assert.match(src, /"OfflineAudioContext"/);
  assert.match(src, /"AudioBuffer"/);
  assert.match(src, /installGraphicsAllocationGuards/);
  assert.match(src, /MAX_HYDRA_DIM/);
  assert.match(src, /wrapMethodCapped\(proto,\s*"resize"\)/);
  assert.match(src, /wrapMethodCapped\(hydraRec,\s*"setResolution"\)/);
  assert.match(src, /lockSandboxBuiltins\(\)/);
  assert.match(src, /const _SetHas = Set\.prototype\.has/);
  assert.match(src, /const _StringTrim = String\.prototype\.trim/);
  assert.match(src, /const _FunctionBind = Function\.prototype\.bind/);
  assert.match(src, /"screencap"/);
  assert.match(src, /"initCam"/);
  assert.match(src, /"initScreen"/);
  assert.match(src, /"initStream"/);
  assert.match(src, /"initVideo"/);
  assert.match(src, /guardedSetFunction/);
  assert.match(src, /collectProtoChainKeys/);
  assert.match(src, /ALLOWED_HYDRA_INPUT_TYPES/);
  assert.match(src, /origHush\(\)/);
  assert.match(src, /lockExistingMethod/);
  assert.match(src, /_addMethod/);
  assert.match(src, /origGenSetFunction/);
  assert.match(src, /glslSourceProto/);
  assert.match(src, /outputDrawFns/);
  assert.match(src, /activeRenderTarget/);
  assert.match(src, /resetSketch/);
  assert.match(sandbox, /RTCPeerConnection/);
  assert.match(sandbox, /"WebAssembly"/);
  assert.match(sandbox, /"XSLTProcessor"/);
  assert.match(sandbox, /XMLHttpRequest/);
  assert.match(sandbox, /DOMImplementation/);
  assert.match(graphics, /capCanvasDimensionAccessor\(CanvasCtor\.prototype,\s*"width"/);
  assert.match(graphics, /_ObjectDefineProperty\(elemProto,\s*"setAttribute"/);
  assert.match(graphics, /CappedImageData/);
  assert.match(graphics, /cappedCreateImageBitmap/);
  assert.match(graphics, /clampCanvasAttrValue/);
  assert.match(graphics, /origNodeTypeGet/);
  assert.match(graphics, /guardWebglProto/);
});

test("strudel iframe enforces pre-allocation TimeSpan/CPS/reverb/audio/live-tick bounds, installs shared sandbox/graphics guards, defers autostart, binds primordials, and avoids wildcard postMessage on dev origins", () => {
  const src = read("strudel/main.ts");
  const sandbox = read("shared/frame-sandbox.ts");
  const strudelSandbox = read("shared/strudel-sandbox.ts");
  const audioBudget = read("shared/audio-budget.ts");
  assert.match(src, /MAX_STRUDEL_CYCLE_EVENTS/);
  assert.match(src, /MAX_STRUDEL_CPS/);
  assert.match(src, /MAX_STRUDEL_SPAN_CYCLES/);
  assert.match(src, /MAX_REVERB_SECONDS/);
  assert.match(src, /installUntrustedFrameSandbox/);
  assert.match(src, /installGraphicsAllocationGuards/);
  assert.match(src, /installAudioAllocationGuards/);
  assert.match(src, /createLiveCycleOnsetTracker/);
  assert.match(src, /guardLivePattern/);
  assert.match(src, /materializeGuardedStrudelHaps/);
  assert.match(src, /fetchRemoteSampleMapJson:\s*true/);
  assert.match(src, /queryArc\(0,\s*1\s*\/\s*32\)/);
  assert.match(src, /evaluate\(code,\s*false\)/);
  assert.match(src, /origPatternAnalyze/);
  assert.match(src, /_ObjectDefineProperty\(patProto,\s*"analyze"/);
  assert.match(src, /lockdownStrudelScope\(/);
  assert.match(src, /patternProto:\s*StrudelPatternCtor\?\.prototype/);
  assert.match(src, /_PromiseRace/);
  assert.match(src, /lastEditedPattern/);
  assert.match(src, /assertNoCustomThen/);
  assert.match(src, /assertNoCustomProtoOverride\(pattern,\s*"set"\)/);
  assert.match(src, /activeEvalTicket/);
  assert.match(src, /MAX_STRUDEL_POLYPHONY/);
  assert.match(src, /initialReplyOrigin/);
  assert.match(src, /const _isSafeInteger = Number\.isSafeInteger/);
  assert.match(strudelSandbox, /BLOCKED_STRUDEL_GLOBALS/);
  assert.match(strudelSandbox, /"strudelScope"/);
  assert.match(strudelSandbox, /"registerWorklet"/);
  assert.match(strudelSandbox, /"loadWorklets"/);
  assert.match(strudelSandbox, /"rawdsp"/);
  assert.match(strudelSandbox, /"gainNode"/);
  assert.match(strudelSandbox, /"setSoundfontUrl"/);
  assert.match(strudelSandbox, /_ObjectDefineProperty\(patternProto,\s*"then"/);
  assert.match(sandbox, /"createElement"/);
  assert.match(sandbox, /RTCPeerConnection/);
  assert.match(audioBudget, /MAX_UNTRUSTED_AUDIO_SAMPLES/);
  assert.match(audioBudget, /"createBuffer"/);
  assert.match(audioBudget, /"decodeAudioData"/);
  assert.match(audioBudget, /estimateEncodedAudioSamples/);
  assert.match(audioBudget, /estimateAdtsAac/);
});

test("desktop Electron and CLI render hosts block drive-by Chromium downloads, neutralize service workers and persistent storage, harden Worklets/WebCodecs/WebGPU/modals, bound host fetches, and validate audio containers pre-decode", () => {
  const mainSrc = read("electron/main.ts");
  assert.match(mainSrc, /session\.defaultSession\.on\("will-download"/);
  assert.match(
    mainSrc,
    /clearStorageData\(\{\s*origin:\s*`http:\/\/127\.0\.0\.1:\$\{info\.port\}`[\s\S]*?storages:\s*\["serviceworkers",\s*"cookies",\s*"filesystem",\s*"indexdb",\s*"localstorage",\s*"cachestorage",\s*"websql"\][\s\S]*?catch\s*\([^)]+\)\s*\{[\s\S]*?bridge\.stop\(\);[\s\S]*?app\.quit\(\);[\s\S]*?return;/,
  );
  assert.match(read("electron/bridge.ts"), /req\.headers\["service-worker"\]/);
  const electronHostSrc = read("cli/electron-host.ts");
  assert.match(electronHostSrc, /ses\.on\("will-download",\s*onWillDownload\)/);
  assert.match(
    electronHostSrc,
    /clearStorageData\(\{\s*storages:\s*\["serviceworkers",\s*"cookies",\s*"filesystem",\s*"indexdb",\s*"localstorage",\s*"cachestorage",\s*"websql"\],?\s*\}\)/,
  );
  assert.match(electronHostSrc, /createFetchMemoryBudget\(/);
  assert.match(electronHostSrc, /buildBudgetedResponse\(/);
  assert.match(electronHostSrc, /isAllowedRenderRequestUrl\(/);
  assert.match(electronHostSrc, /!details\.isMainFrame\s*\|\|\s*!isAllowedRenderNavUrl/);
  assert.match(electronHostSrc, /__proto__:\s*null/);
  const renderPageSrc = read("cli/render-page/main.ts");
  assert.match(renderPageSrc, /lockdownStrudelScope\(/);
  assert.match(renderPageSrc, /lockdownStrudelPatternPrototype\(proto\)/);
  assert.match(renderPageSrc, /_PromiseAllSettled/);
  assert.match(renderPageSrc, /_sleep\(/);
  assert.match(renderPageSrc, /Object\.prototype,\s*Array\.prototype/);
  assert.match(renderPageSrc, /const nullProto =/);
  const browserSrc = read("cli/browser.ts");
  assert.match(browserSrc, /acceptDownloads:\s*false,\s*serviceWorkers:\s*"block"/);
  assert.match(browserSrc, /req\.headers\["service-worker"\]/);
  assert.match(browserSrc, /page\.on\("download"/);
  assert.match(browserSrc, /page\.on\("dialog"/);
  assert.match(browserSrc, /createFetchMemoryBudget\(/);
  assert.match(browserSrc, /installWorkletAddModuleGuard/);
  assert.match(browserSrc, /WORKLET_LOCKDOWN_PRELUDE/);
  assert.match(browserSrc, /DEFAULT_BLOCKED_GLOBALS/);
  assert.match(browserSrc, /BLOCKED_NAVIGATOR_GETTERS/);
  assert.match(browserSrc, /HTMLCanvasElement\.prototype,\s*"captureStream"/);
  assert.match(browserSrc, /HTMLMediaElement\.prototype,\s*"captureStream"/);
  const sandboxSrc = read("shared/frame-sandbox.ts");
  assert.match(sandboxSrc, /installWorkletAddModuleGuard/);
  assert.match(sandboxSrc, /WORKLET_LOCKDOWN_PRELUDE/);
  const workletGuardSrc = read("shared/worklet-guard.ts");
  assert.match(workletGuardSrc, /createWorkletModuleAnalyzer/);
  assert.match(workletGuardSrc, /resolveDependencyUrl/);
  assert.match(workletGuardSrc, /redirect", \{ value: "error"/);
  assert.match(workletGuardSrc, /"credentials"/);
  assert.match(sandboxSrc, /"AudioData"/);
  assert.match(sandboxSrc, /"ImageDecoder"/);
  assert.match(sandboxSrc, /"indexedDB"/);
  assert.match(sandboxSrc, /"WebSocketStream"/);
  assert.match(sandboxSrc, /"WebTransport"/);
  assert.match(sandboxSrc, /"EventSource"/);
  assert.match(sandboxSrc, /"cookieStore"/);
  assert.match(sandboxSrc, /"webkitRequestFileSystem"/);
  assert.match(sandboxSrc, /"navigation"/);
  assert.match(sandboxSrc, /"speechSynthesis"/);
  assert.match(sandboxSrc, /"gpu"/);
  assert.match(sandboxSrc, /"storage"/);
  assert.match(sandboxSrc, /"wakeLock"/);
  assert.match(sandboxSrc, /"geolocation"/);
  assert.match(sandboxSrc, /HTMLCanvasElement\.prototype,\s*"captureStream"/);
  assert.match(sandboxSrc, /lockWindowFn\(t,\s*"alert",\s*undefined\)/);
  assert.match(sandboxSrc, /Document\.prototype,\s*"cookie"/);
  const graphicsSrc = read("shared/graphics-budget.ts");
  assert.match(graphicsSrc, /isNativeBufferSource/);
  assert.match(graphicsSrc, /toGLenum/);
  assert.match(graphicsSrc, /toGLint/);
  assert.match(graphicsSrc, /"transferControlToOffscreen"/);
  const audioSrc = read("shared/audio-budget.ts");
  assert.match(audioSrc, /CappedDelayNode/);
  assert.match(audioSrc, /CappedConvolverNode/);
  assert.match(audioSrc, /CappedWaveShaperNode/);
  assert.match(audioSrc, /CappedPeriodicWave/);
  assert.match(audioSrc, /CappedAudioContext/);
  assert.match(read("hydra/main.ts"), /"Worklet"/);
  assert.match(read("src/lib/audio-analysis.ts"), /estimateEncodedAudioSamples\(/);
});

test("hydra-synth Output.render + GeneratorFactory runtime behavior matches hydra/main.ts draw/setFunction guards", async () => {
  // Verify directly against the installed hydra-synth modules that:
  // 1) GlslSource.prototype.out() updates output.draw solely through Output.prototype.render(),
  // 2) direct output.draw writes are rejected while normal .out(o0) succeeds, and
  // 3) capturing GeneratorFactory's original setFunction before locking prevents recursion.
  const [{ default: Output }, { default: Generator }] = await Promise.all([
    import(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href) as Promise<{ default: new (opts: Record<string, unknown>) => Record<string, unknown> }>,
    import(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href) as Promise<{ default: new (opts: Record<string, unknown>) => Record<string, unknown> }>,
  ]);
  let drawCalls = 0;
  const mockRegl = Object.assign(
    (_spec: unknown) => {
      return () => {
        drawCalls++;
      };
    },
    {
      buffer: () => ({}),
      prop: (name: string) => name,
      texture: () => ({}),
      framebuffer: () => ({ resize() {} }),
    },
  );
  const o0 = new Output({ regl: mockRegl, precision: "mediump", label: "o0", width: 64, height: 64 });
  const outputProto = Object.getPrototypeOf(o0) as Record<string, unknown>;
  const outputDrawFns = new WeakMap<object, (props?: unknown) => unknown>();
  let activeRenderTarget: object | null = null;
  outputDrawFns.set(o0, o0.draw as (props?: unknown) => unknown);
  Object.defineProperty(o0, "draw", {
    configurable: false,
    enumerable: true,
    get() {
      return outputDrawFns.get(this);
    },
    set(fn: unknown) {
      if (activeRenderTarget !== this) throw new Error("blocked direct draw write");
      if (typeof fn === "function") outputDrawFns.set(this, fn as (props?: unknown) => unknown);
    },
  });
  const origRender = outputProto.render as (this: object, passes: unknown) => unknown;
  outputProto.render = function (this: object, passes: unknown) {
    const prev = activeRenderTarget;
    activeRenderTarget = this;
    try {
      return origRender.call(this, passes);
    } finally {
      activeRenderTarget = prev;
    }
  };
  try {
    const synth: Record<string, unknown> = {};
    const gen = new Generator({
      defaultOutput: o0,
      defaultUniforms: o0.uniforms,
      changeListener: ({ type, method, synth: s }: { type: string; method: string; synth: { generators: Record<string, unknown> } }) => {
        if (type === "add") synth[method] = s.generators[method];
      },
    });
    const origGenSetFunction = gen.setFunction as (this: unknown, o: unknown) => unknown;
    const origGenAddMethod = gen._addMethod as (this: unknown, m: unknown, t: unknown) => unknown;
    let allowAddMethod = false;
    const guardedSetFunction = (cfg: { name: string; type: string; glsl: string; inputs: unknown[] }) => {
      if (cfg.name === "hush") throw new Error("reserved");
      allowAddMethod = true;
      try {
        return origGenSetFunction.call(gen, cfg);
      } finally {
        allowAddMethod = false;
      }
    };
    Object.defineProperty(gen, "setFunction", { value: guardedSetFunction, writable: false, configurable: false });
    Object.defineProperty(gen, "_addMethod", {
      value(this: unknown, m: unknown, t: unknown) {
        if (!allowAddMethod) throw new Error("blocked _addMethod");
        return origGenAddMethod.call(this, m, t);
      },
      writable: false,
      configurable: false,
    });

    // Valid custom setFunction completes without recursing into guardedSetFunction.
    guardedSetFunction({ name: "myCustomGain", type: "color", glsl: "return _c0;", inputs: [] });
    assert.equal(typeof (gen.sourceClass as { prototype: Record<string, unknown> }).prototype.myCustomGain, "function");
    assert.throws(() => (gen.setFunction as (c: unknown) => void)({ name: "hush", type: "color", glsl: "", inputs: [] }), /reserved/);
    assert.throws(() => (gen._addMethod as (m: string, t: unknown) => void)("evil", { type: "src" }), /blocked _addMethod/);

    // Direct o0.draw assignment throws, while normal solid().out(o0) succeeds and updates draw through Output.prototype.render.
    assert.throws(() => {
      o0.draw = () => {};
    }, /blocked direct draw write/);
    (synth.solid as (r: number, g: number, b: number, a: number) => { out: (o: unknown) => void })(0, 0, 0, 0).out(o0);
    (o0.tick as (props: unknown) => void)({ time: 0, resolution: [64, 64] });
    assert.equal(drawCalls, 1, "GlslSource.prototype.out() must update output.draw via Output.prototype.render()");
  } finally {
    outputProto.render = origRender;
  }
});
