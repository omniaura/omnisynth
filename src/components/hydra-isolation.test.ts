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
  const hardeningSrc = read("hydra/hardening.ts").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  for (const [name, text] of [
    ["hydra/main.ts", src],
    ["hydra/hardening.ts", hardeningSrc],
  ] as const) {
    assert.doesNotMatch(text, /omnisynth\s*[.?[]/, `${name}: no window.omnisynth access`);
    assert.doesNotMatch(text, /parent\.document/, `${name}: no parent.document`);
    assert.doesNotMatch(text, /\brequire\s*\(/, `${name}: no require()`);
  }
  assert.match(src, /event\.isTrusted\s*!==\s*true/, "rejects synthetic MessageEvent dispatch");
  assert.match(src, /eventSource\s*!==\s*parent/);
  assert.match(src, /_MessageEventOriginGet/, "reads sender origin via primordial MessageEvent.prototype.origin getter");
  assert.match(src, /_MessageEventSourceGet/, "reads sender source via primordial MessageEvent.prototype.source getter");
  assert.match(src, /_MessageEventDataGet/, "reads message payload via primordial MessageEvent.prototype.data getter");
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
  const hardening = read("hydra/hardening.ts");
  const sandbox = read("shared/frame-sandbox.ts");
  const graphics = read("shared/graphics-budget.ts");
  assert.match(src, /const _ObjectHasOwn = Object\.hasOwn/);
  assert.match(src, /_ObjectHasOwn\(live,\s*key\)/);
  assert.match(src, /_ObjectHasOwn\(synth,\s*key\)/);
  assert.doesNotMatch(src, /key\s+in\s+(live|synth)\b/);
  assert.match(src, /initialReplyOrigin/);
  assert.match(src, /event\.isTrusted\s*!==\s*true/);
  assert.match(src, /const _isSafeInteger = Number\.isSafeInteger/);
  assert.match(src, /installUntrustedFrameSandbox/);
  assert.match(src, /"AudioContext"/);
  assert.match(src, /"OfflineAudioContext"/);
  assert.match(src, /"webkitOfflineAudioContext"/);
  assert.match(src, /"AudioBuffer"/);
  assert.match(src, /_ObjectFreeze\(fftView\)/);
  assert.match(src, /installGraphicsAllocationGuards/);
  assert.match(src, /MAX_HYDRA_DIM/);
  assert.match(src, /wrapMethodCapped\(proto,\s*"resize"\)/);
  assert.match(src, /wrapMethodCapped\(hydraRec,\s*"setResolution"\)/);
  assert.match(src, /hardenHydraRuntime\(/);
  assert.match(src, /lockSandboxBuiltins\(\)/);
  assert.match(src, /const _SetHas = Set\.prototype\.has/);
  assert.match(src, /const _StringTrim = String\.prototype\.trim/);
  assert.match(src, /const _FunctionBind = Function\.prototype\.bind/);
  assert.match(hardening, /"screencap"/);
  assert.match(hardening, /"initCam"/);
  assert.match(hardening, /"initScreen"/);
  assert.match(hardening, /"initStream"/);
  assert.match(hardening, /"initVideo"/);
  assert.match(hardening, /guardedSetFunction/);
  assert.match(hardening, /collectProtoChainKeys/);
  assert.match(hardening, /ALLOWED_HYDRA_INPUT_TYPES/);
  assert.match(hardening, /origHush\?\.\(\)/);
  assert.match(hardening, /lockOwnOrInheritedMethod/);
  assert.match(hardening, /_addMethod/);
  assert.match(hardening, /origGenSetFunction/);
  assert.match(hardening, /origGlslOut/);
  assert.match(hardening, /glslSourceProto/);
  assert.match(hardening, /outputDrawFns/);
  assert.match(hardening, /activeRenderTarget/);
  assert.match(hardening, /resetSketch/);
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
  assert.match(src, /event\.isTrusted\s*!==\s*true/);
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

test("hardenHydraRuntime blocks shadowing, direct draw writes, and generator bypasses against real hydra-synth modules", async () => {
  // Exercise the real hardenHydraRuntime() implementation directly against hydra-synth's
  // Output, HydraSource, and GeneratorFactory classes.
  const [{ hardenHydraRuntime }, { default: Output }, { default: HydraSource }, { default: Generator }] = await Promise.all([
    import("../../hydra/hardening.ts"),
    import(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href) as Promise<{
      default: new (opts: Record<string, unknown>) => Record<string, unknown>;
    }>,
    import(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href) as Promise<{
      default: new (opts: Record<string, unknown>) => Record<string, unknown>;
    }>,
    import(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href) as Promise<{
      default: new (opts: Record<string, unknown>) => Record<string, unknown>;
    }>,
  ]);
  let drawCalls = 0;
  let failReglDraw = false;
  let lastDrawTag = "";
  const mockRegl = Object.assign(
    (spec: { frag?: string }) => {
      if (failReglDraw) throw new Error("simulated regl compile failure");
      const tag = typeof spec?.frag === "string" && spec.frag.includes("solid") ? "solid" : "custom";
      return () => {
        drawCalls++;
        lastDrawTag = tag;
      };
    },
    {
      buffer: () => ({}),
      prop: (name: string) => name,
      texture: () => ({}),
      framebuffer: () => ({ resize() {} }),
    },
  );
  const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: mockRegl, precision: "mediump", label: `o${i}`, width: 64, height: 64 }));
  const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: mockRegl, width: 64, height: 64, pb: null, label: `s${i}` }));
  const synth: Record<string, unknown> = {
    update: () => {},
    afterUpdate: () => {},
    render: () => {},
    hush: () => {},
    screencap: () => {},
    loadScript: () => {},
    tick: () => {},
  };
  for (let i = 0; i < 4; i++) {
    synth[`o${i}`] = outputs[i];
    synth[`s${i}`] = sources[i];
  }
  const gen = new Generator({
    defaultOutput: outputs[0],
    defaultUniforms: outputs[0].uniforms,
    changeListener: ({ type, method, synth: s }: { type: string; method: string; synth: { generators: Record<string, unknown> } }) => {
      if (type === "add") synth[method] = s.generators[method];
    },
  });
  synth.setFunction = (gen.setFunction as (...a: unknown[]) => unknown).bind(gen);
  class MockHydra {
    o = outputs;
    s = sources;
    synth = synth;
    generator = gen;
    hush() {}
    loadScript() {}
    canvasToImage() {}
    getScreenImage() {}
  }
  const hydra = new MockHydra() as unknown as Record<string, unknown>;

  const { resetSketch } = hardenHydraRuntime(hydra, synth);
  const o0 = outputs[0];
  const s0 = sources[0];
  const solid = synth.solid as (r: number, g: number, b: number, a: number) => { out: (o: unknown) => void; constructor: { prototype: object } };
  const osc = synth.osc as () => { out: (o: unknown) => void; constructor: { prototype: object } };

  // 1. Subclass prototype (`osc().constructor.prototype`) cannot shadow GlslSource.prototype methods.
  const sourceClassProto = osc().constructor.prototype;
  for (const method of ["out", "glsl", "compile", "addTransform"]) {
    assert.throws(
      () => Object.defineProperty(sourceClassProto, method, { value: () => "hijacked" }),
      TypeError,
      `sourceClass.prototype.${method} must be own non-configurable`,
    );
  }

  // 2. Output and source instances cannot shadow prototype methods via Object.defineProperty.
  for (const method of ["tick", "render", "getCurrent", "getTexture"]) {
    assert.throws(
      () => Object.defineProperty(o0, method, { value: () => "hijacked" }),
      TypeError,
      `o0.${method} must be own non-configurable`,
    );
  }
  for (const method of ["clear", "tick", "getTexture", "initCam", "initScreen", "initStream", "initVideo"]) {
    assert.throws(
      () => Object.defineProperty(s0, method, { value: () => "hijacked" }),
      TypeError,
      `s0.${method} must be own non-configurable`,
    );
  }

  // 3. Direct o0.draw assignment throws, while normal .out(o0) updates draw via Output.prototype.render.
  assert.throws(() => {
    o0.draw = () => {};
  }, /cannot be modified directly/);
  osc().out(o0);
  (o0.tick as (props: unknown) => void)({ time: 0, resolution: [64, 64] });
  assert.equal(drawCalls, 1);
  assert.equal(lastDrawTag, "custom");

  // 4. Valid custom setFunction completes without recursion; reserved names and direct _addMethod/init throw.
  (synth.setFunction as (cfg: unknown) => void)({ name: "myCustomGain", type: "color", glsl: "return _c0;", inputs: [] });
  assert.equal(typeof (sourceClassProto as Record<string, unknown>).myCustomGain, "function");
  assert.throws(
    () => (gen.setFunction as (cfg: unknown) => void)({ name: "out", type: "color", glsl: "return _c0;", inputs: [] }),
    /invalid or reserved/,
  );
  assert.throws(() => (gen._addMethod as (m: string, t: unknown) => void)("evil", { type: "src" }), /disabled/);
  assert.throws(() => (gen.init as () => void)(), /disabled/);

  // 5. resetSketch() survives poisoned s0.src AND clears o0.draw to a no-op even if reset .out() throws.
  s0.src = {
    srcObject: {
      getTracks() {
        throw new Error("poisoned getTracks");
      },
    },
  };
  failReglDraw = true;
  assert.doesNotThrow(() => resetSketch());
  assert.equal(s0.src, null, "poisoned source must still be cleared on reset");
  const callsBeforeTick = drawCalls;
  (o0.tick as (props: unknown) => void)({ time: 1, resolution: [64, 64] });
  assert.equal(drawCalls, callsBeforeTick, "stale draw function must not run when reset .out() throws");

  // 6. Normal resetSketch() restores a clean blank solid() draw on o0.
  failReglDraw = false;
  assert.doesNotThrow(() => resetSketch());
  (o0.tick as (props: unknown) => void)({ time: 2, resolution: [64, 64] });
  assert.equal(drawCalls, callsBeforeTick + 1);
  assert.equal(lastDrawTag, "solid");
  assert.equal(typeof solid, "function");

  // 7. Direct gen.changeListener(), o0.render(), and o0.init() are blocked; o0/s0/synth/defaultUniforms resist persistent tampering.
  assert.throws(
    () => (gen.changeListener as (ev: unknown) => void)({ type: "add", method: "osc", synth: { generators: { osc: () => "hijacked" } } }),
    /disabled/,
  );
  assert.equal(synth.osc, osc, "built-in generator must not be overwritten via changeListener");
  assert.throws(
    () => (o0.render as (passes: unknown) => void)([{ frag: "void main(){}", uniforms: {} }]),
    /cannot be called directly/,
  );
  assert.throws(() => (o0.init as () => void)(), /disabled/);
  assert.equal(Object.isFrozen(o0.uniforms), true, "o0.uniforms must be frozen");
  assert.equal(Object.isFrozen(gen.defaultUniforms), true, "generator.defaultUniforms must be frozen");
  assert.equal(Object.isFrozen(o0.fbos), true, "o0.fbos must be frozen");
  assert.equal(Object.isFrozen(o0.attributes), true, "o0.attributes must be frozen");
  for (const prop of ["fbos", "attributes", "uniforms", "vert", "pingPongIndex"]) {
    assert.throws(
      () => Object.defineProperty(o0, prop, { get() { return "evil"; } }),
      TypeError,
      `o0.${prop} must reject getter redefinition`,
    );
  }
  for (const prop of ["src", "tex", "dynamic", "canvases"]) {
    assert.throws(
      () => Object.defineProperty(s0, prop, { get() { return "evil"; } }),
      TypeError,
      `s0.${prop} must reject getter redefinition`,
    );
  }
  for (const prop of ["update", "afterUpdate"]) {
    assert.throws(
      () => Object.defineProperty(synth, prop, { get() { return () => {}; } }),
      TypeError,
      `synth.${prop} must reject getter redefinition`,
    );
  }
  // Hostile pass.uniforms getter during .out.call(fakeThis, o0) must throw before arming activeRenderTarget and not hijack o0.draw.
  let hijackedDrawCalled = false;
  let getterCaughtErr = "";
  const fakeThis = {
    synth: gen as Record<string, unknown>,
    glsl() {
      return [
        {
          frag: "void main() {}",
          uniforms: {
            get evil() {
              try {
                o0.draw = () => {
                  hijackedDrawCalled = true;
                };
              } catch (err) {
                getterCaughtErr = err instanceof Error ? err.message : String(err);
                throw err;
              }
              return 1;
            },
          },
        },
      ];
    },
  };
  (sourceClassProto as { out: (o: unknown) => void }).out.call(fakeThis, o0);
  assert.match(getterCaughtErr, /cannot be modified directly/, "hostile uniforms getter must hit the guarded o0.draw setter before activeRenderTarget is armed");
  (o0.tick as (props: unknown) => void)({ time: 3, resolution: [64, 64] });
  assert.equal(hijackedDrawCalled, false, "hostile uniforms getter must not arm activeRenderTarget and hijack o0.draw");

  // Verify chained Hydra sketch compiles & renders cleanly.
  const chained = (osc as unknown as (f: number, s: number, o: number) => { rotate: (n: number) => { kaleid: (n: number) => { out: (o: unknown) => void } } })(10, 0.1, 1)
    .rotate(0.5)
    .kaleid(4);
  chained.out(o0);
  (o0.tick as (props: unknown) => void)({ time: 4, resolution: [64, 64] });
  assert.equal(lastDrawTag, "custom", "chained multi-transform Hydra sketch must still render cleanly");

  // Verify the render wrapper validates every pass (rejecting oversized GLSL in pass[1]) and forwards all passes.
  const badSecondPass = {
    synth: gen as Record<string, unknown>,
    glsl() {
      return [
        { frag: "void main() {}", uniforms: { a: 1 } },
        { frag: "x".repeat(200_000), uniforms: { b: 2 } },
      ];
    },
  };
  const callsBeforeBadPass = drawCalls;
  (sourceClassProto as { out: (o: unknown) => void }).out.call(badSecondPass, o0);
  assert.equal(drawCalls, callsBeforeBadPass);

  // Verify a second runtime with a multi-pass capturing Output.prototype.render receives all passes in order.
  let forwardedPasses: Array<{ frag: string; uniforms: Record<string, unknown> }> = [];
  class MultiPassOutput {
    draw = () => {};
    fbos = [{}];
    attributes = {};
    uniforms = { time: "t" };
    vert = "";
    positionBuffer = {};
    precision = "mediump";
    pingPongIndex = 0;
    regl = mockRegl;
    render(passes: unknown) {
      forwardedPasses = passes as Array<{ frag: string; uniforms: Record<string, unknown> }>;
    }
    tick() {}
    getCurrent() {}
    getTexture() {}
  }
  class BaseGlsl {
    out(o: { render: (p: unknown) => void }) {
      o.render([
        { frag: "pass-0", uniforms: { u0: 1 } },
        { frag: "pass-1", uniforms: { u1: 2 } },
      ]);
    }
    glsl() {}
    compile() {}
    addTransform() {}
  }
  class SubGlsl extends BaseGlsl {}
  const mpOut = new MultiPassOutput();
  const mpSynth: Record<string, unknown> = { o0: mpOut, update: () => {}, afterUpdate: () => {}, hush: () => {}, render: () => {}, solid: () => new SubGlsl() };
  hardenHydraRuntime({ synth: mpSynth, generator: { sourceClass: SubGlsl } }, mpSynth);
  new SubGlsl().out(mpOut);
  assert.equal(forwardedPasses.length, 2, "Output.prototype.render wrapper must preserve all passes");
  assert.equal(forwardedPasses[0].frag, "pass-0");
  assert.equal(forwardedPasses[1].frag, "pass-1");
  assert.deepEqual(forwardedPasses[1].uniforms, { u1: 2 });
});
