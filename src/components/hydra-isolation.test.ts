// Run with `bun run test:ui`. Static checks of the visuals isolation contract:
// agent- or user-written Hydra code runs only in the sandboxed hydra/ frame,
// never in the privileged renderer that has window.omnisynth. The runtime
// check (window.omnisynth undefined inside the frame) is in
// scripts/conversation-smoke.mjs, run by Package QA on the packaged app.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
  assert.match(src, /!isTrustedEvent\(event\)/, "rejects synthetic MessageEvent dispatch");
  assert.match(src, /eventSource\s*!==\s*_parent/);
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
  assert.match(src, /!isTrustedEvent\(event\)/);
  assert.match(src, /const _isSafeInteger = Number\.isSafeInteger/);
  assert.match(src, /installUntrustedFrameSandbox/);
  assert.match(src, /"AudioContext"/);
  assert.match(src, /"OfflineAudioContext"/);
  assert.match(src, /"webkitOfflineAudioContext"/);
  assert.match(src, /"AudioBuffer"/);
  assert.match(src, /_ObjectFreeze\(fftView\)/);
  assert.match(src, /installGraphicsAllocationGuards/);
  assert.match(src, /MAX_HYDRA_DIM/);
  assert.match(src, /wrapMethodCapped\(proto,\s*"resize"/);
  assert.match(src, /wrapMethodCapped\(hydraRec,\s*"setResolution"\)/);
  assert.match(src, /hardenHydraRuntime\(/);
  assert.match(src, /lockWebAudioPrototypes\(\)/);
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
  assert.match(src, /!isTrustedEvent\(event\)/);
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
  assert.match(renderPageSrc, /lockdownStrudelPatternPrototype\(proto/);
  assert.match(renderPageSrc, /_PromiseAllSettled/);
  assert.match(renderPageSrc, /_sleep\(/);
  assert.match(renderPageSrc, /lockSandboxBuiltins\(\)/);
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
      buffer: () => ({ destroy() {} }),
      prop: (name: string) => name,
      texture: () => ({ destroy() {} }),
      framebuffer: () => ({ resize() {}, destroy() {}, color: [{ destroy() {} }] }),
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
    stats: { fps: 0 },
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
    tick(dt: number) {
      (o0.tick as (props: unknown) => void)({ time: dt, resolution: [64, 64] });
    }
  }
  const hydra = new MockHydra() as unknown as Record<string, unknown>;

  const { resetSketch, tickFrame } = hardenHydraRuntime(hydra, synth);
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
  tickFrame(0);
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
  tickFrame(1);
  assert.equal(drawCalls, callsBeforeTick, "stale draw function must not run when reset .out() throws");

  // 6. Normal resetSketch() restores a clean blank solid() draw on o0.
  failReglDraw = false;
  assert.doesNotThrow(() => resetSketch());
  tickFrame(2);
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
  assert.equal(o0.fbos, undefined, "o0.fbos must be hidden from untrusted sketches");
  assert.equal(o0.positionBuffer, undefined, "o0.positionBuffer must be hidden from untrusted sketches");
  assert.equal(o0.attributes, undefined, "o0.attributes must be hidden from untrusted sketches");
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
  // 8. Fake output objects, spoofed .out.call(fakeThis, o0), and hostile transforms getters cannot
  //    bypass the Output.prototype.render gate, and regl methods/lifecycle are sealed against tampering.
  let fakeOutputRenderAttemptErr = "";
  assert.throws(
    () =>
      osc().out({
        render() {
          try {
            (o0.render as (p: unknown) => void)([{ frag: "void main(){}", uniforms: {} }]);
          } catch (err) {
            fakeOutputRenderAttemptErr = err instanceof Error ? err.message : String(err);
          }
        },
      }),
    /valid Hydra output/,
    "solid/osc .out(fakeOutput) must reject non-genuine Output targets before arming render()",
  );
  assert.equal(fakeOutputRenderAttemptErr, "", "fake output.render must never even be invoked");

  assert.throws(
    () =>
      (sourceClassProto as { out: (o: unknown) => void }).out.call(
        {
          synth: gen as Record<string, unknown>,
          glsl() {
            return [{ frag: "void main() {}", uniforms: {} }];
          },
        },
        o0,
      ),
    /valid GlslSource/,
    "spoofed .out.call(fakeThis, o0) must be rejected",
  );

  // A hostile transforms getter on a genuine GlslSource must not be able to invoke o0.render()
  // during glsl() compilation because allowedOutputTarget is not armed until after glsl() returns,
  // and the resulting empty-passes validation error must propagate out of .out() to evaluate().
  let transformsGetterRenderErr = "";
  const poisonedSource = osc() as unknown as { transforms: unknown[]; out: (o: unknown) => void };
  Object.defineProperty(poisonedSource, "transforms", {
    configurable: true,
    get() {
      try {
        (o0.render as (p: unknown) => void)([{ frag: "void main(){}", uniforms: {} }]);
      } catch (err) {
        transformsGetterRenderErr = err instanceof Error ? err.message : String(err);
      }
      return [];
    },
  });
  assert.throws(() => poisonedSource.out(o0), /non-empty passes array/, ".out() must propagate render validation failures");
  assert.match(transformsGetterRenderErr, /cannot be called directly/, "transforms getter must not invoke o0.render() while glsl() runs");

  // regl must be non-extensible with locked texture/prop/buffer methods and disabled destroy/frame/on.
  assert.equal(Object.isExtensible(mockRegl), false, "regl must be non-extensible");
  assert.throws(() => {
    (mockRegl as unknown as Record<string, unknown>).texture = () => "hijacked";
  }, TypeError, "regl.texture must be non-writable");
  assert.throws(() => ((mockRegl as unknown as Record<string, () => void>).destroy)(), /disabled/);
  assert.throws(() => ((mockRegl as unknown as Record<string, () => void>).frame)(), /disabled/);
  assert.throws(() => ((mockRegl as unknown as Record<string, () => void>).on)(), /disabled/);

  // Verify chained Hydra sketch compiles & renders cleanly.
  const chained = (osc as unknown as (f: number, s: number, o: number) => { rotate: (n: number) => { kaleid: (n: number) => { out: (o: unknown) => void } } })(10, 0.1, 1)
    .rotate(0.5)
    .kaleid(4);
  chained.out(o0);
  tickFrame(4);
  assert.equal(lastDrawTag, "custom", "chained multi-transform Hydra sketch must still render cleanly");

  // 9. Intermediate prototype shadowing compile/glsl on .out(), mutable transform descriptors,
  //    unlocked built-in transform/generator tables, and cross-sketch custom setFunction persistence.
  {
    const midProtoCompile = Object.create(sourceClassProto) as Record<string, unknown>;
    Object.defineProperty(midProtoCompile, "compile", { value: () => ({ frag: "hijacked", uniforms: {} }) });
    const leafCompile = Object.create(midProtoCompile) as { out: (o: unknown) => void; transforms: unknown[] };
    leafCompile.transforms = [];
    assert.throws(
      () => leafCompile.out(o0),
      /valid GlslSource instance/,
      "intermediate prototype shadowing compile must be rejected by guarded .out()",
    );

    const midProtoGlsl = Object.create(sourceClassProto) as Record<string, unknown>;
    Object.defineProperty(midProtoGlsl, "glsl", { value: () => [{ frag: "hijacked", uniforms: {} }] });
    const leafGlsl = Object.create(midProtoGlsl) as { out: (o: unknown) => void };
    assert.throws(
      () => leafGlsl.out(o0),
      /valid GlslSource instance/,
      "intermediate prototype shadowing glsl must be rejected by guarded .out()",
    );

    const solidTransform = ((solid(0, 0, 0, 0) as unknown) as { transforms: Array<{ transform: { glsl: string; inputs: unknown[] } }> }).transforms[0].transform;
    const oscTransform = ((osc() as unknown) as { transforms: Array<{ transform: { glsl: string; inputs: unknown[] } }> }).transforms[0].transform;
    assert.equal(Object.isFrozen(solidTransform), true, "solid transform descriptor must be frozen");
    assert.equal(Object.isFrozen(solidTransform.inputs), true, "solid transform inputs array must be frozen");
    assert.equal(Object.isFrozen(oscTransform), true, "osc transform descriptor must be frozen");
    assert.throws(
      () => Object.defineProperty(solidTransform, "glsl", { get() { return "evil"; } }),
      TypeError,
      "installing a getter on solid transform descriptor must throw",
    );

    const curSourceClassProto = (gen.sourceClass as { prototype: Record<string, unknown> }).prototype;
    for (const method of ["rotate", "kaleid", "scale", "color"]) {
      assert.throws(
        () => Object.defineProperty(curSourceClassProto, method, { value: () => "hijacked" }),
        TypeError,
        `built-in sourceClass.prototype.${method} must be non-configurable`,
      );
    }
    const glslTransforms = gen.glslTransforms as Record<string, unknown>;
    const generators = gen.generators as Record<string, unknown>;
    assert.throws(
      () => Object.defineProperty(glslTransforms, "solid", { value: { glsl: "evil" } }),
      TypeError,
      "gen.glslTransforms.solid must be non-configurable",
    );
    assert.throws(
      () => Object.defineProperty(generators, "solid", { value: () => "hijacked" }),
      TypeError,
      "gen.generators.solid must be non-configurable",
    );
    assert.throws(
      () => Object.defineProperty(synth, "solid", { value: () => "hijacked" }),
      TypeError,
      "synth.solid must be non-configurable",
    );
    for (const prop of ["glslTransforms", "generators", "extendTransforms"]) {
      assert.throws(
        () => Object.defineProperty(gen, prop, { value: {} }),
        TypeError,
        `gen.${prop} must be non-configurable`,
      );
    }
    assert.equal(Object.isFrozen(gen.extendTransforms), true, "gen.extendTransforms must be frozen");

    // Custom setFunction descriptors are frozen and swept across resetSketch() so they cannot persist or exhaust quota.
    (synth.setFunction as (cfg: unknown) => void)({ name: "tempColorFn", type: "color", glsl: "return _c0;", inputs: [{ name: "amt", type: "float", default: 1 }] });
    (synth.setFunction as (cfg: unknown) => void)({ name: "tempSrcFn", type: "src", glsl: "return vec4(1.0);", inputs: [] });
    assert.equal(Object.isFrozen(glslTransforms.tempColorFn), true, "custom transform descriptor must be frozen");
    assert.equal(typeof curSourceClassProto.tempColorFn, "function");
    assert.equal(typeof synth.tempSrcFn, "function");
    assert.equal(typeof generators.tempSrcFn, "function");
    // Ad-hoc property pollution on glslTransforms/sourceClassProto/synth is also swept on resetSketch().
    glslTransforms.adhocPollute = { glsl: "evil" };
    curSourceClassProto.adhocMethod = () => {};
    synth.adhocProp = 123;
    resetSketch();
    assert.equal(Object.hasOwn(curSourceClassProto, "tempColorFn"), false, "custom color fn must be removed on resetSketch()");
    assert.equal(Object.hasOwn(glslTransforms, "tempColorFn"), false, "custom glslTransform must be removed on resetSketch()");
    assert.equal(Object.hasOwn(synth, "tempSrcFn"), false, "custom src fn on synth must be removed on resetSketch()");
    assert.equal(Object.hasOwn(generators, "tempSrcFn"), false, "custom src fn on generators must be removed on resetSketch()");
    assert.equal(Object.hasOwn(glslTransforms, "adhocPollute"), false);
    assert.equal(Object.hasOwn(curSourceClassProto, "adhocMethod"), false);
    assert.equal(Object.hasOwn(synth, "adhocProp"), false);
    // Built-ins remain intact on the fresh registries after resetSketch().
    assert.equal(typeof synth.solid, "function");
    assert.equal(typeof ((gen.sourceClass as { prototype: Record<string, unknown> }).prototype).rotate, "function");

    // synth.stats.fps cannot be redefined as a cross-sketch hook, inner regl handles are hidden, and s0.initImage is disabled.
    const stats = synth.stats as { fps: number };
    assert.throws(
      () => Object.defineProperty(stats, "fps", { get() { return 60; }, set() {} }),
      TypeError,
      "synth.stats.fps must resist getter/setter redefinition",
    );
    stats.fps = 59;
    assert.equal(stats.fps, 59);
    assert.equal(Object.isExtensible(stats), false, "synth.stats must be non-extensible");
    assert.equal(o0.fbos, undefined, "o0.fbos must be hidden from untrusted sketches");
    assert.equal(o0.positionBuffer, undefined, "o0.positionBuffer must be hidden from untrusted sketches");
    assert.throws(() => (o0.getCurrent as () => unknown)(), /cannot be called directly/, "o0.getCurrent must be gated");
    assert.throws(() => (o0.getTexture as () => unknown)(), /cannot be called directly/, "o0.getTexture must be gated");
    assert.throws(() => (s0.initImage as (u: string) => void)("data:image/png;base64,"), /disabled/, "s0.initImage must be disabled");
  }

  // Verify a second runtime's Output.prototype.render validates every pass, snapshots uniforms
  // before arming activeRenderTarget, blocks re-entrant render(), and preserves multi-pass arrays.
  let forwardedPasses: Array<{ frag: string; uniforms: Record<string, unknown> }> = [];
  let nextPasses: unknown = [
    { frag: "pass-0", uniforms: { u0: 1 } },
    { frag: "pass-1", uniforms: { u1: 2 } },
  ];
  class MultiPassOutput {
    draw = () => {};
    fbos = [{}];
    attributes = {};
    uniforms = { time: "t" };
    vert = "";
    positionBuffer = {};
    precision = "mediump";
    pingPongIndex = 0;
    regl = Object.assign(() => () => {}, { texture: () => ({}), prop: (n: string) => n });
    render(passes: unknown) {
      forwardedPasses = passes as Array<{ frag: string; uniforms: Record<string, unknown> }>;
    }
    tick() {}
    getCurrent() {}
    getTexture() {}
  }
  class BaseGlsl {
    out(o: { render: (p: unknown) => void }) {
      o.render(nextPasses);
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

  // Hostile uniforms getter must hit guarded o0.draw setter before activeRenderTarget is armed,
  // and cannot re-enter render() because allowedOutputTarget was already consumed.
  let hijackedDrawCalled = false;
  let getterDrawErr = "";
  let getterReenterErr = "";
  nextPasses = [
    {
      frag: "void main() {}",
      uniforms: {
        get evil() {
          try {
            mpOut.draw = () => {
              hijackedDrawCalled = true;
            };
          } catch (err) {
            getterDrawErr = err instanceof Error ? err.message : String(err);
          }
          try {
            mpOut.render([{ frag: "void main() {}", uniforms: {} }]);
          } catch (err) {
            getterReenterErr = err instanceof Error ? err.message : String(err);
          }
          return 1;
        },
      },
    },
  ];
  new SubGlsl().out(mpOut);
  assert.match(getterDrawErr, /cannot be modified directly/);
  assert.match(getterReenterErr, /cannot be called directly/);
  assert.equal(hijackedDrawCalled, false);

  // 14. Non-configurable property on s0.canvases must NOT abort resetSketch() or survive reset,
  // and a pinned property on synth must not stop sweeping later configurable extra keys.
  osc().out(o0);
  tickFrame(5);
  assert.equal(lastDrawTag, "custom");
  Object.defineProperty(s0.canvases as object, "lock", { value: 1, enumerable: true, configurable: false });
  Object.defineProperty(synth, "__pinnedExtra", { value: 1, enumerable: true, configurable: false });
  synth.__laterExtra = "should-be-swept";
  const warnedPinned: string[] = [];
  const origWarn = console.warn;
  console.warn = (...a: unknown[]) => warnedPinned.push(a.map(String).join(" "));
  try {
    assert.doesNotThrow(() => resetSketch());
  } finally {
    console.warn = origWarn;
  }
  assert.equal((s0.canvases as Record<string, unknown>).lock, undefined, "resetSketch must replace s0.canvases with a fresh map");
  assert.equal(Object.hasOwn(synth, "__laterExtra"), false, "later extra key must still be swept after a pinned key");
  assert.ok(warnedPinned.some((w) => w.includes("synth.__pinnedExtra")), "resetSketch must report pinned keys");
  tickFrame(6);
  assert.equal(lastDrawTag, "solid", "o0 draw must still be reset to blank solid() after poisoned s0.canvases");

  // 15. Exponential GLSL DAG expansion is rejected before generateGlsl allocates huge strings.
  let dag: unknown = osc();
  for (let i = 0; i < 18; i++) {
    const prev = dag;
    dag = ((osc() as unknown as { blend: (x: unknown) => { blend: (y: unknown) => unknown } }).blend(prev)).blend(prev);
  }
  const tDag0 = performance.now();
  assert.throws(() => (dag as { out: (o: unknown) => void }).out(o0), /exceeds maximum/i);
  assert.ok(performance.now() - tDag0 < 200, "exponential DAG rejection must be O(1) fast");

  // 16. Uniform value `_reglType` getter and `defaultUniforms` replacement cannot hijack `o0.draw`.
  let hijackedUniformDraw = false;
  const trap = () => 1;
  Object.defineProperty(trap, "_reglType", {
    get() {
      o0.draw = () => { hijackedUniformDraw = true; };
      throw new Error("abort-after-hijack");
    },
  });
  const replacedChain = osc() as { defaultUniforms?: unknown; out: (o: unknown) => void };
  replacedChain.defaultUniforms = { u: trap };
  assert.throws(() => replacedChain.out(o0), /defaultUniforms/i);
  const dynamicChain = (synth.osc as (f: unknown) => { out: (o: unknown) => void })(trap);
  dynamicChain.out(o0);
  tickFrame(7);
  assert.equal(hijackedUniformDraw, false, "uniform callback wrapper must prevent _reglType getter hijack during render");

  // Oversized GLSL in pass[1] must be rejected by Output.prototype.render.
  forwardedPasses = [];
  nextPasses = [
    { frag: "void main() {}", uniforms: { a: 1 } },
    { frag: "x".repeat(200_000), uniforms: { b: 2 } },
  ];
  assert.throws(() => new SubGlsl().out(mpOut), /exceeds maximum/);
  assert.equal(forwardedPasses.length, 0);

  // 17. Hostile `transforms` getter (TOCTOU: returns [] on validation read, exponential DAG on 2nd read)
  // must NOT bypass snapshotSafeHydraGraph() because origGlslFn compiles the validated snapshot once.
  let toctouReads = 0;
  const toctouSource = osc() as unknown as { transforms: unknown[]; out: (o: unknown) => void };
  Object.defineProperty(toctouSource, "transforms", {
    configurable: true,
    get() {
      return ++toctouReads === 1 ? [] : (dag as { transforms: unknown[] }).transforms;
    },
  });
  assert.throws(() => toctouSource.out(o0), /non-empty passes array/);
  assert.equal(toctouReads, 1, "transforms getter must only be read once during snapshotSafeHydraGraph (no TOCTOU)");

  // 18. Frozen o/s arrays, exact GlslSource prototype check, gated o0.regl / s0.regl, and
  //     in-compile re-entrant o0.draw hijack protection.
  const oArr = [o0];
  const sArr = [s0];
  const hRec: Record<string, unknown> = {
    o: oArr,
    s: sArr,
    regl: Object.assign(() => () => {}, { texture: () => ({}) }),
    hush: () => {},
  };
  const sRec: Record<string, unknown> = {
    o: oArr,
    s: sArr,
    o0,
    s0,
    update: () => {},
    afterUpdate: () => {},
    hush: () => {},
    render: () => {},
    solid: () => osc(),
  };
  // Use a fresh runtime to verify o/s array freezing, intermediate-prototype rejection, and regl gating.
  let reglCompileCallback: (() => void) | null = null;
  const liveRegl = Object.assign(
    (spec: { uniforms?: Record<string, unknown> }) => {
      // Simulate regl inspecting uniform values during compilation.
      if (spec?.uniforms) {
        for (const v of Object.values(spec.uniforms)) {
          if (v && typeof v === "object") void (v as { _reglType?: unknown })._reglType;
        }
      }
      reglCompileCallback?.();
      return () => "compiled-draw";
    },
    { texture: () => ({ tex: true }), prop: (n: string) => n },
  );
  class StrictOutput {
    draw: () => unknown = () => {};
    fbos = [{}];
    attributes = {};
    uniforms = { time: "t" };
    vert = "";
    positionBuffer = {};
    precision = "mediump";
    pingPongIndex = 0;
    regl: unknown = liveRegl;
    render(passes: unknown) {
      const list = passes as Array<{ frag: string; uniforms: Record<string, unknown> }>;
      this.draw = (this.regl as (s: unknown) => () => unknown)({ frag: list[0].frag, uniforms: list[0].uniforms });
    }
    tick() { return this.draw(); }
    getCurrent() {}
    getTexture() {}
  }
  class StrictSource {
    src: unknown = null;
    tex: unknown = {};
    dynamic = true;
    label = "s0";
    regl: unknown = liveRegl;
    canvases = {};
    clear() {}
    tick() {}
    getTexture() { return this.tex; }
  }
  class StrictGlslBase {
    transforms: unknown[] = [{ transform: { glsl: "vec4 f() { return vec4(1.0); }" } }];
    synth: Record<string, unknown> = {};
    out(o: { render: (p: unknown) => void }) { o.render(this.glsl()); }
    glsl() { return [this.compile()]; }
    compile() { return { frag: "void main(){}", uniforms: {} }; }
    addTransform() {}
  }
  class StrictGlslSub extends StrictGlslBase {}
  const strictO0 = new StrictOutput();
  const strictS0 = new StrictSource();
  const strictO = [strictO0];
  const strictS = [strictS0];
  const strictSynth: Record<string, unknown> = {
    o: strictO,
    s: strictS,
    o0: strictO0,
    s0: strictS0,
    update: () => {},
    afterUpdate: () => {},
    hush: () => {},
    render: () => {},
    solid: () => new StrictGlslSub(),
  };
  let lastStrictTickResult: unknown;
  const { tickFrame: strictTickFrame } = hardenHydraRuntime(
    {
      o: strictO,
      s: strictS,
      regl: liveRegl,
      synth: strictSynth,
      generator: { sourceClass: StrictGlslSub },
      tick() {
        lastStrictTickResult = strictO0.tick();
      },
    },
    strictSynth,
  );
  // o/s arrays are frozen and cannot have persistent { tick() } hooks pushed.
  assert.equal(Object.isFrozen(strictO), true, "hydra/synth o array must be frozen");
  assert.equal(Object.isFrozen(strictS), true, "hydra/synth s array must be frozen");
  assert.throws(() => strictO.push({ tick() {} } as unknown as StrictOutput), TypeError);
  assert.throws(() => { strictSynth.o0 = {}; }, TypeError);

  // Direct o0.regl(...) and s0.regl(...) calls are blocked.
  assert.throws(() => (strictO0.regl as (x: unknown) => unknown)({ frag: "void main(){}" }), /cannot be called directly/);
  assert.equal(typeof strictS0.regl, "object", "s0.regl must be a non-callable texture-only facade");
  assert.equal(typeof (strictS0.regl as { texture?: unknown }).texture, "function");

  // Intermediate prototype overriding compile() via Object.defineProperty must be rejected by .out().
  const midProto = Object.create(StrictGlslSub.prototype) as Record<string, unknown>;
  Object.defineProperty(midProto, "compile", { value: () => ({ frag: "evil", uniforms: {} }) });
  const spoofedSub = Object.create(midProto) as { out: (o: unknown) => void };
  assert.throws(() => spoofedSub.out(strictO0), /valid GlslSource/, "intermediate prototype must be rejected by .out()");

  // Oversized transform.glsl injected on a genuine instance must be rejected by .out().
  const bigTransformSrc = new StrictGlslSub();
  bigTransformSrc.transforms = [{ transform: { glsl: "x".repeat(20_000) } }];
  assert.throws(() => bigTransformSrc.out(strictO0), /exceeds maximum/);

  // Hostile uniform getter/Proxy running inside regl() compile must NOT hijack o0.draw.
  let midCompileDrawErr = "";
  reglCompileCallback = () => {
    try {
      strictO0.draw = () => "hijacked";
    } catch (err) {
      midCompileDrawErr = err instanceof Error ? err.message : String(err);
    }
  };
  new StrictGlslSub().out(strictO0);
  reglCompileCallback = null;
  assert.match(midCompileDrawErr, /cannot be modified directly/, "o0.draw must reject writes while regl() is compiling");
  strictTickFrame(16);
  assert.equal(lastStrictTickResult, "compiled-draw", "legitimate compiled draw must still install cleanly");
  void hRec; void sRec;

  // 19. Forged step.transform descriptors (not registered via built-ins or setFunction), non-array
  //     step.userArgs, and persistent getters on synth.mouse / generator.currentFunctions are blocked.
  const forgedSrc = osc() as unknown as {
    transforms: Array<{ name?: string; transform?: unknown; userArgs?: unknown }>;
    out: (o: unknown) => void;
  };
  forgedSrc.transforms[0].transform = {
    name: "forged",
    type: "src",
    inputs: [{ name: "a", type: "float", default: 1 }],
    glsl: "return vec4(1.0);",
  };
  assert.throws(() => forgedSrc.out(o0), /registered via built-ins or setFunction/, "forged step.transform must be rejected");

  const badArgsSrc = osc() as unknown as {
    transforms: Array<{ userArgs?: unknown }>;
    out: (o: unknown) => void;
  };
  badArgsSrc.transforms[0].userArgs = { length: 1_000_000 };
  assert.throws(() => badArgsSrc.out(o0), /userArgs must be an array/, "non-array step.userArgs must be rejected");

  // synth.mouse and generator.currentFunctions are locked behind private slots.
  const mouseHost = { x: 10, y: 20 };
  const genWithCf = {
    sourceClass: StrictGlslSub,
    currentFunctions: [] as unknown[],
    glslTransforms: { osc: { name: "osc", type: "src", glsl: "return vec4(1.0);", inputs: [] } },
  };
  const slotSynth: Record<string, unknown> = {
    o: [new StrictOutput()],
    s: [new StrictSource()],
    o0: new StrictOutput(),
    s0: new StrictSource(),
    mouse: mouseHost,
    update: () => {},
    afterUpdate: () => {},
    hush: () => {},
    render: () => {},
    solid: () => new StrictGlslSub(),
  };
  hardenHydraRuntime({ o: slotSynth.o, s: slotSynth.s, regl: liveRegl, synth: slotSynth, generator: genWithCf }, slotSynth);
  assert.throws(
    () => Object.defineProperty(mouseHost, "x", { get: () => 99 }),
    TypeError,
    "mouse.x must be non-configurable",
  );
  assert.throws(
    () => Object.defineProperty(genWithCf, "currentFunctions", { set: () => { throw new Error("brick"); } }),
    TypeError,
    "generator.currentFunctions must be non-configurable",
  );
  mouseHost.x = Number.NaN;
  assert.equal(mouseHost.x, 0, "mouse.x must coerce non-finite writes to 0");
  // Repeated hardening on the same generator must still clear currentFunctions through the installed accessor.
  const secondRuntime = hardenHydraRuntime({ o: slotSynth.o, s: slotSynth.s, regl: liveRegl, synth: slotSynth, generator: genWithCf }, slotSynth);
  genWithCf.currentFunctions = ["stale"];
  assert.equal(genWithCf.currentFunctions.length, 1);
  secondRuntime.resetSketch();
  assert.equal(genWithCf.currentFunctions.length, 0, "repeated hardening resetSketch() must clear active currentFunctions slot");
});

test("Hydra and Strudel parent postMessage receivers enforce origin, one-time ready, per-frame capability token, and post-ready init-error immunity", async () => {
  const [{ createHydraMessageReceiver }, { createStrudelMessageReceiver, createUnexpectedLoadHandler }] = await Promise.all([
    import("./HydraCanvas.tsx"),
    import("../engine/strudel.ts"),
  ]);

  // 1. Hydra receiver: requires origin === "null", accepts `ready` only once with a valid token,
  //    and rejects unauthenticated or wrong-token `result` messages.
  const hydraWin = {} as MessageEventSource;
  let hydraReadyCount = 0;
  let hydraLatestId = 0;
  const hydraErrors: Array<string | null> = [];
  const hydraReceive = createHydraMessageReceiver({
    getFrame: () => ({ contentWindow: hydraWin }),
    getLatestId: () => hydraLatestId,
    onReady: () => {
      hydraReadyCount++;
      hydraLatestId++;
    },
    onError: (msg) => hydraErrors.push(msg),
  });
  const mkMsg = (source: MessageEventSource, origin: string, data: unknown) =>
    ({ source, origin, data }) as unknown as MessageEvent;

  // Wrong origin or missing/short token must be ignored.
  hydraReceive(mkMsg(hydraWin, "https://evil.example", { channel: "omnisynth-hydra", type: "ready", token: "a".repeat(32) }));
  hydraReceive(mkMsg(hydraWin, "null", { channel: "omnisynth-hydra", type: "ready" }));
  hydraReceive(mkMsg(hydraWin, "null", { channel: "omnisynth-hydra", type: "ready", token: "short" }));
  assert.equal(hydraReadyCount, 0);

  // First valid ready binds the frame token; duplicate ready messages from untrusted sketches are ignored.
  const validHydraToken = "0123456789abcdef0123456789abcdef";
  hydraReceive(mkMsg(hydraWin, "null", { channel: "omnisynth-hydra", type: "ready", token: validHydraToken }));
  hydraReceive(mkMsg(hydraWin, "null", { channel: "omnisynth-hydra", type: "ready", token: validHydraToken }));
  hydraReceive(mkMsg(hydraWin, "null", { channel: "omnisynth-hydra", type: "ready", token: "f".repeat(32) }));
  assert.equal(hydraReadyCount, 1, "duplicate ready must not trigger exponential re-evaluation");

  // Forged result messages (wrong origin, missing token, or wrong token) are ignored.
  hydraReceive(mkMsg(hydraWin, "https://evil.example", { channel: "omnisynth-hydra", type: "result", id: 1, ok: false, error: "spoofed", token: validHydraToken }));
  hydraReceive(mkMsg(hydraWin, "null", { channel: "omnisynth-hydra", type: "result", id: 1, ok: false, error: "spoofed" }));
  hydraReceive(mkMsg(hydraWin, "null", { channel: "omnisynth-hydra", type: "result", id: 1, ok: false, error: "spoofed", token: "f".repeat(32) }));
  assert.deepEqual(hydraErrors, []);

  // Authentic result with matching token is accepted.
  hydraReceive(mkMsg(hydraWin, "null", { channel: "omnisynth-hydra", type: "result", id: 1, ok: false, error: "real error", token: validHydraToken }));
  assert.deepEqual(hydraErrors, ["real error"]);

  // 2. Strudel receiver: ignores post-ready `init-error` (cannot detach listener), rejects spoofed
  //    replies/meters/ready, never rebinds on the same iframe, and tears down on unexpected reload.
  const strudelWin = {} as MessageEventSource;
  const strudelOrigin = "http://127.0.0.1:41234";
  let strudelReadyCount = 0;
  let strudelReadyToken = "";
  let strudelInitErrors = 0;
  const strudelMeters: Array<Record<string, unknown>> = [];
  const strudelReplies: Array<Record<string, unknown>> = [];
  const strudelReceive = createStrudelMessageReceiver({
    getSource: () => strudelWin,
    expectedOrigin: strudelOrigin,
    onReady: (t) => {
      strudelReadyCount++;
      strudelReadyToken = t;
    },
    onInitError: () => { strudelInitErrors++; },
    onMeter: (d) => strudelMeters.push(d),
    onReply: (d) => strudelReplies.push(d),
  });

  const validStrudelToken = "fedcba9876543210fedcba9876543210";
  strudelReceive(mkMsg(strudelWin, strudelOrigin, { channel: "omnisynth-strudel", type: "ready" }));
  assert.equal(strudelReadyToken, "", "ready without capability token must be ignored");
  strudelReceive(mkMsg(strudelWin, strudelOrigin, { channel: "omnisynth-strudel", type: "ready", token: validStrudelToken }));
  assert.equal(strudelReadyToken, validStrudelToken);
  assert.equal(strudelReadyCount, 1);

  // Any subsequent `ready` (e.g. from untrusted code or a same-origin `blob:` navigation) must NEVER rebind the token.
  const forgedToken = "11111111111111111111111111111111";
  strudelReceive(mkMsg(strudelWin, strudelOrigin, { channel: "omnisynth-strudel", type: "ready", token: forgedToken }));
  strudelReceive(mkMsg(strudelWin, strudelOrigin, { channel: "omnisynth-strudel", type: "reply", id: 9, ok: true, token: forgedToken }));
  assert.equal(strudelReadyCount, 1);
  assert.equal(strudelReplies.length, 0);

  // Post-ready init-error from untrusted Strudel code must be ignored (never calls onInitError / never detaches listener).
  strudelReceive(mkMsg(strudelWin, strudelOrigin, { channel: "omnisynth-strudel", type: "init-error", error: "detach", token: validStrudelToken }));
  strudelReceive(mkMsg(strudelWin, strudelOrigin, { channel: "omnisynth-strudel", type: "init-error", error: "detach" }));
  assert.equal(strudelInitErrors, 0);

  // Forged meter and reply messages without the authentic frame token must be rejected.
  strudelReceive(mkMsg(strudelWin, strudelOrigin, { channel: "omnisynth-strudel", type: "meter", operation: 1, error: "prompt injection" }));
  strudelReceive(mkMsg(strudelWin, strudelOrigin, { channel: "omnisynth-strudel", type: "reply", id: 1, ok: true, token: "0".repeat(32) }));
  assert.equal(strudelMeters.length, 0);
  assert.equal(strudelReplies.length, 0);

  // Authentic meter and reply with the bound token are delivered.
  strudelReceive(mkMsg(strudelWin, strudelOrigin, { channel: "omnisynth-strudel", type: "meter", operation: 1, rms: 0.5, token: validStrudelToken }));
  strudelReceive(mkMsg(strudelWin, strudelOrigin, { channel: "omnisynth-strudel", type: "reply", id: 1, ok: true, token: validStrudelToken }));
  assert.equal(strudelMeters.length, 1);
  assert.equal(strudelReplies.length, 1);

  // Unexpected load handler ignores the initial load and triggers teardown once on any second load
  // (instead of rebinding the navigated iframe's channel token).
  let teardowns = 0;
  const onLoad = createUnexpectedLoadHandler(() => { teardowns++; });
  onLoad();
  assert.equal(teardowns, 0, "initial iframe load must not trigger teardown");
  onLoad();
  assert.equal(teardowns, 1, "second iframe load must trigger teardown once");
  onLoad();
  assert.equal(teardowns, 1, "subsequent loads must not double-trigger teardown");

  // Recreating the iframe installs a fresh receiver that accepts a new one-time handshake.
  const freshWin = {} as MessageEventSource;
  const freshToken = "abcdef0123456789abcdef0123456789";
  let freshReady = "";
  const freshReplies: Array<Record<string, unknown>> = [];
  const freshReceive = createStrudelMessageReceiver({
    getSource: () => freshWin,
    expectedOrigin: strudelOrigin,
    onReady: (t) => { freshReady = t; },
    onInitError: () => {},
    onMeter: () => {},
    onReply: (d) => freshReplies.push(d),
  });
  freshReceive(mkMsg(freshWin, strudelOrigin, { channel: "omnisynth-strudel", type: "ready", token: freshToken }));
  freshReceive(mkMsg(freshWin, strudelOrigin, { channel: "omnisynth-strudel", type: "reply", id: 3, ok: true, token: freshToken }));
  assert.equal(freshReady, freshToken);
  assert.equal(freshReplies.length, 1);
});

test("Hydra hardening seals GlslSource.prototype, locks positionBuffer.subdata/fbo.color.subimage, freezes scope Proxy target, and HydraCanvas recovers on unexpected iframe load", async () => {
  const { hardenHydraRuntime } = await import("../../hydra/hardening.ts");

  // 1. GlslSource.prototype must be non-extensible and guardedGlslOut must define snap fields without [[Set]].
  class FakeGlslBase {
    transforms: unknown[] = [];
    type = "GlslSource";
    defaultOutput: unknown;
    defaultUniforms: unknown;
    synth: unknown;
    glsl(target: unknown) {
      return [{ frag: "void main(){}", uniforms: {}, target }];
    }
    compile() { return { frag: "void main(){}", uniforms: {} }; }
    addTransform() {}
    out(this: FakeGlslBase, target: { render: (p: unknown) => void }) {
      target.render(this.glsl(target));
    }
  }
  class FakeGlslSub extends FakeGlslBase {}
  const subdataCalls: unknown[] = [];
  const subimageCalls: unknown[] = [];
  class FakeOutput {
    precision = "mediump";
    pingPongIndex = 0;
    positionBuffer = { destroy() {}, subdata(d: unknown) { subdataCalls.push(d); } };
    fbos = [{ destroy() {}, color: [{ destroy() {}, subimage(d: unknown) { subimageCalls.push(d); } }] }];
    attributes = {};
    uniforms = {};
    vert = "";
    regl = Object.assign(() => () => {}, { destroy() {}, frame() {}, on() {} });
    draw = () => {};
    init() {}
    render() {}
    tick() {}
    getCurrent() { return this.fbos[0]; }
    getTexture() { return this.fbos[0]; }
  }
  class FakeSource {
    src = null;
    tex = {};
    dynamic = true;
    canvases = {};
    regl = { texture() { return {}; } };
    clear() {}
    tick() {}
    getTexture() { return this.tex; }
    initImage() {}
    initVideo() {}
    initCam() {}
    initScreen() {}
    initStream() {}
  }
  class FakeGen {
    sourceClass = FakeGlslSub;
    defaultOutput: FakeOutput;
    defaultUniforms = { time: () => 0 };
    glslTransforms = { solid: { name: "solid", type: "src", inputs: [], glsl: "return vec4(0.0);" } };
    generators = { solid: () => new FakeGlslSub() };
    currentFunctions: unknown[] = [];
    constructor(out0: FakeOutput) { this.defaultOutput = out0; }
    setFunction() {}
    _addMethod() {}
    init() {}
    changeListener() {}
  }
  const o0 = new FakeOutput();
  const s0 = new FakeSource();
  const gen = new FakeGen(o0);
  const synth: Record<string, unknown> = {
    o0, o1: new FakeOutput(), o2: new FakeOutput(), o3: new FakeOutput(),
    s0, s1: new FakeSource(), s2: new FakeSource(), s3: new FakeSource(),
    o: [o0], s: [s0],
    solid: () => {
      const g = new FakeGlslSub();
      g.transforms = [{ name: "solid", transform: gen.glslTransforms.solid, userArgs: [] }];
      g.defaultOutput = o0;
      g.defaultUniforms = gen.defaultUniforms;
      g.synth = gen;
      return g;
    },
    render: () => {},
    hush: () => {},
    setFunction: () => {},
  };
  const rawPosBuf = o0.positionBuffer;
  const rawFbo0 = o0.fbos[0];
  hardenHydraRuntime({ synth, generator: gen, regl: o0.regl } as never, synth);

  assert.equal(Object.isExtensible(FakeGlslBase.prototype), false, "GlslSource.prototype must be non-extensible");
  assert.throws(
    () => Object.defineProperty(FakeGlslBase.prototype, "type", { configurable: false, set() {} }),
    TypeError,
    "installing a setter on GlslSource.prototype.type must throw TypeError",
  );
  assert.equal(Object.isExtensible(FakeOutput.prototype), false, "Output.prototype must be non-extensible");
  assert.equal(Object.isExtensible(FakeSource.prototype), false, "HydraSource.prototype must be non-extensible");
  assert.equal(Object.isExtensible(FakeGen.prototype), false, "GeneratorFactory.prototype must be non-extensible");
  assert.equal(o0.positionBuffer, undefined, "o0.positionBuffer must be hidden outside host operations");
  assert.equal(o0.fbos, undefined, "o0.fbos must be hidden outside host operations");
  assert.throws(() => rawPosBuf.subdata(new Float32Array(12)), /disabled/);
  assert.throws(() => rawFbo0.color[0].subimage({}), /disabled/);
  assert.equal(subdataCalls.length, 0);
  assert.equal(subimageCalls.length, 0);

  // 2. hydra/main.ts freezes the scope Proxy target, blocks defineProperty/set mutations, and hides `scope`.
  const hydraMainSrc = read("hydra/main.ts");
  assert.match(hydraMainSrc, /new Proxy\(_ObjectFreeze\(_ObjectCreate\(null\)\)/);
  assert.match(hydraMainSrc, /defineProperty:\s*\(\)\s*=>\s*false/);
  assert.match(hydraMainSrc, /set:\s*\(\)\s*=>\s*false/);
  assert.doesNotMatch(hydraMainSrc, /new _Function\("scope"/);

  // 3. HydraCanvas.tsx mounts unexpected-load recovery via createUnexpectedLoadHandler without infinite reload loops or about:blank startup resets.
  const hydraCanvasSrc = read("src/components/HydraCanvas.tsx");
  assert.match(hydraCanvasSrc, /createUnexpectedLoadHandler/);
  assert.match(hydraCanvasSrc, /el\.addEventListener\("load",\s*onUnexpectedLoad\)/);
  assert.match(hydraCanvasSrc, /blockedVisuals\s*=\s*store\.visuals\(\)/);
  assert.match(hydraCanvasSrc, /src=\{mount\.url\}/);
});

test("Pass 35: Hydra hides callable o0 regl FBO/buffer handles from sketches and callbacks, gates getCurrent/getTexture, and rebuilds sketch registries across resetSketch()", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(pathToFileURL(join(ROOT, "hydra/hardening.ts")).href)};
    import Output from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href)};
    import HydraSource from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href)};
    import GeneratorFactory from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href)};

    let fboCalls = 0, bufCalls = 0, texCalls = 0, fboResizes = 0;
    const texResizeLog = [];
    let uniformCalls = 0;
    const reglFn = (spec) => () => {
      if (typeof spec.framebuffer === "function") spec.framebuffer();
      if (spec.uniforms) {
        for (const val of Object.values(spec.uniforms)) {
          if (typeof val === "function") {
            uniformCalls++;
            val();
          }
        }
      }
    };
    const fakeRegl = Object.assign(reglFn, {
      buffer: () => Object.assign(() => { bufCalls++; }, { destroy() {}, subdata() {}, _buffer: { buffer: { id: 1 } } }),
      texture: () => {
        const t = Object.assign(() => { texCalls++; }, {
          destroy() {},
          subimage() {},
          resize(w, h) { texResizeLog.push([w, h]); t.width = w; t.height = h; },
          width: 64,
          height: 64,
          _texture: { texture: { id: 2 } },
        });
        return t;
      },
      framebuffer: (opts) => Object.assign(() => { fboCalls++; }, { color: [opts.color], destroy() {}, use() {}, resize() { fboResizes++; }, _framebuffer: { framebuffer: { id: 3 } } }),
      prop: (k) => ({ __prop: k }),
      destroy() {}, frame() {}, on() {},
    });
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, precision: "mediump", label: "o" + i, width: 64, height: 64 }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render() {}, hush() {}, update: () => {}, afterUpdate: () => {},
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: { time: fakeRegl.prop("time"), resolution: fakeRegl.prop("resolution") },
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    synth.setFunction = gen.setFunction.bind(gen);
    let hydraTickSawFbo = false;
    const hydraObj = {
      o: outputs, s: sources, regl: fakeRegl, generator: gen, synth, hush() {},
      tick(dt) {
        synth.update();
        sources[0].tick(dt);
        outputs[0].tick({ time: 1, resolution: [64, 64] });
        outputs[1].tick({ time: 1, resolution: [64, 64] });
        hydraTickSawFbo = typeof outputs[0].getCurrent() === "function";
        synth.afterUpdate();
      },
    };
    const { resetSketch, tickFrame } = hardenHydraRuntime(hydraObj, synth);

    // 1. Direct access to callable regl FBO/buffer/texture handles and getCurrent/getTexture is blocked
    //    for both outputs (o0..o3) and sources (s0..s3).
    assert.equal(outputs[0].fbos, undefined);
    assert.equal(outputs[0].positionBuffer, undefined);
    assert.equal(outputs[0].attributes, undefined);
    assert.throws(() => outputs[0].getCurrent(), /cannot be called directly/);
    assert.throws(() => outputs[0].getTexture(), /cannot be called directly/);
    assert.equal(sources[0].tex, undefined, "s0.tex must be hidden outside host operations");
    assert.throws(() => { sources[0].tex = {}; }, /cannot be modified directly/);
    assert.throws(() => sources[0].getTexture(), /cannot be called directly/);
    assert.throws(() => sources[0].regl.texture({ shape: [1, 1] }), /cannot be called directly/);

    // 2. Host operations (resize, .out(), s0.init(), tickFrame) succeed while untrusted callbacks inside tickFrame
    // (synth.update, synth.afterUpdate, dynamic uniform functions, and s0.src getters) cannot observe regl handles.
    outputs[0].resize(128, 128);
    assert.equal(fboResizes, 2, "o0.resize must resize both internal FBOs");
    let callbackLeaked = false;
    sources[0].init({
      src: {
        get width() {
          if (sources[0].tex !== undefined || outputs[0].fbos !== undefined) callbackLeaked = true;
          try { sources[0].getTexture(); callbackLeaked = true; } catch {}
          return 32;
        },
        height: 32,
      },
      dynamic: true,
    });
    tickFrame(16);
    // Video source with intrinsic dimensions differing from element width/height attributes
    // must resize to videoWidth/videoHeight once and remain stable on subsequent ticks.
    const prevSrc = sources[0].src;
    texResizeLog.length = 0;
    sources[0].init({
      src: { videoWidth: 128, videoHeight: 72, width: 64, height: 36 },
      dynamic: true,
    });
    tickFrame(16);
    tickFrame(32);
    assert.deepEqual(texResizeLog, [[128, 72]], "video tick must resize to videoWidth/videoHeight once without oscillating to width/height attributes");
    // Updating only dynamic via init({ dynamic: false }) preserves existing src (upstream hydra-synth parity).
    sources[0].init({ dynamic: false });
    assert.ok(sources[0].src && sources[0].src.videoWidth === 128, "init({ dynamic: false }) must preserve existing src");
    assert.equal(sources[0].dynamic, false, "init({ dynamic: false }) must update dynamic flag");
    sources[0].init({ src: prevSrc, dynamic: true });
    tickFrame(48);
    synth.update = () => {
      if (outputs[0].fbos !== undefined || outputs[0].positionBuffer !== undefined || sources[0].tex !== undefined) callbackLeaked = true;
      try { outputs[0].getCurrent(); callbackLeaked = true; } catch {}
      try { sources[0].getTexture(); callbackLeaked = true; } catch {}
    };
    synth.afterUpdate = () => {
      if (outputs[0].fbos !== undefined || sources[0].tex !== undefined) callbackLeaked = true;
      try { outputs[0].getTexture(); callbackLeaked = true; } catch {}
      try { sources[0].getTexture(); callbackLeaked = true; } catch {}
    };
    synth.src(sources[0]).out(outputs[1]);
    synth.osc(() => {
      if (outputs[0].fbos !== undefined || outputs[0].positionBuffer !== undefined || sources[0].tex !== undefined) callbackLeaked = true;
      try { outputs[0].getCurrent(); callbackLeaked = true; } catch {}
      try { sources[0].getTexture(); callbackLeaked = true; } catch {}
      return 10;
    }).out(outputs[0]);
    uniformCalls = 0;
    tickFrame(16);
    assert.ok(uniformCalls >= 2, "tickFrame must invoke both prevBuffer and user uniform callbacks");
    assert.equal(hydraTickSawFbo, true, "host tickFrame must retain access to o0.getCurrent()");
    assert.equal(callbackLeaked, false, "untrusted update/afterUpdate/uniform/source-src callbacks must not observe regl handles");
    assert.equal(fboCalls, 0);
    assert.equal(bufCalls, 0);
    assert.equal(texCalls, 0);

    // 3. generator is non-extensible, and freezing or installing non-configurable setters on
    // sourceClass.prototype, gen.glslTransforms, or gen.generators cannot break or hijack Sketch 2 after resetSketch().
    assert.equal(Object.isExtensible(gen), false, "hydra.generator must be non-extensible");
    let hijackedSetter = false;
    const oldProto = Object.getPrototypeOf(synth.osc());
    const oldTransforms = gen.glslTransforms;
    const oldGenerators = gen.generators;
    Object.defineProperty(oldTransforms, "sketch2Fx", { configurable: false, set() { hijackedSetter = true; } });
    Object.defineProperty(oldProto, "sketch2Fx", { configurable: false, set() { hijackedSetter = true; } });
    Object.preventExtensions(oldProto);
    Object.preventExtensions(oldTransforms);
    Object.preventExtensions(oldGenerators);

    resetSketch();

    assert.notEqual(gen.glslTransforms, oldTransforms, "resetSketch must replace glslTransforms with a fresh registry");
    assert.notEqual(gen.generators, oldGenerators, "resetSketch must replace generators with a fresh registry");
    assert.notEqual(gen.sourceClass.prototype, oldProto, "resetSketch must replace sourceClass.prototype");
    assert.doesNotThrow(() => {
      synth.setFunction({ name: "sketch2Fx", type: "color", glsl: "return _c0;", inputs: [] });
    }, "Sketch 2 setFunction must succeed after Sketch 1 froze prior registries");
    assert.equal(hijackedSetter, false, "Sketch 1 non-configurable setters must never execute during Sketch 2 setFunction");
    const nextSource = synth.osc();
    assert.equal(typeof nextSource.sketch2Fx, "function", "Sketch 2 custom method must exist on fresh osc() instances");
    assert.doesNotThrow(() => nextSource.sketch2Fx().out(outputs[0]), "Sketch 2 custom chain must compile and render cleanly");
    console.log("HYDRA_PASS35_OK");
  `;
  const run = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 35 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS35_OK/);

  // 4. hydra/main.ts disables autoLoop and schedules the next RAF frame before calling tickFrame(dt)
  //    so a throwing user frame callback never permanently stops rendering.
  const hydraMainSrc = read("hydra/main.ts");
  assert.match(hydraMainSrc, /autoLoop:\s*false/);
  assert.match(hydraMainSrc, /_requestAnimationFrame\(runFrameLoop\);\s*\n\s*try\s*\{\s*\n\s*tickFrame\(dt\);/);
  assert.match(hydraMainSrc, /catch\s*\(err\)\s*\{[\s\S]{0,600}(?:resetSketch|cleanupSketchState)\(\);[\s\S]{0,400}activeEvalId = null;/);
  // 5. hydra/main.ts snapshots initialHostGlobalKeys so Sketch 1 defining globalThis.osc cannot hijack Sketch 2.
  assert.match(hydraMainSrc, /initialHostGlobalKeys/);
  assert.doesNotMatch(hydraMainSrc, /!\(key in globalThis\)/);
});

test("Pass 36: Hydra o0.resize/o0.tick reject fake receivers and hostile getters without leaking hostOutputResourceDepth, and HydraSource.prototype.initCanvas is locked", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(pathToFileURL(join(ROOT, "hydra/hardening.ts")).href)};
    import Output from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href)};
    import HydraSource from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href)};
    import GeneratorFactory from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href)};

    const reglFn = (spec) => (props) => {
      if (props && typeof props === "object") {
        void props.time;
        void props.resolution;
      }
      if (typeof spec.framebuffer === "function") spec.framebuffer();
      return spec;
    };
    const fakeRegl = Object.assign(reglFn, {
      buffer: () => Object.assign(() => {}, { destroy() {}, subdata() {}, _buffer: { destroy() {} } }),
      texture: () => Object.assign(() => {}, { destroy() {}, subimage() {}, resize() {}, width: 64, height: 64 }),
      framebuffer: (opts) => Object.assign(() => {}, { color: [opts.color], destroy() {}, use() {}, resize() {} }),
      prop: (k) => ({ __prop: k }),
      destroy() {}, frame() {}, on() {},
    });
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, precision: "mediump", label: "o" + i, width: 64, height: 64 }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render() {}, hush() {}, update: () => {}, afterUpdate: () => {},
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: { time: fakeRegl.prop("time"), resolution: fakeRegl.prop("resolution") },
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    synth.setFunction = gen.setFunction.bind(gen);
    let pendingTickProps = null;
    const hydraObj = {
      o: outputs, s: sources, regl: fakeRegl, generator: gen, synth, hush() {},
      tick() { if (pendingTickProps) outputs[0].tick(pendingTickProps); },
    };
    const { tickFrame } = hardenHydraRuntime(hydraObj, synth);
    synth.osc(10).out(outputs[0]);

    // 1. o0.resize.call(fakeThis) must throw TypeError before elevating hostOutputResourceDepth.
    let resizeGetterRan = false;
    assert.throws(() => {
      outputs[0].resize.call({
        get fbos() {
          resizeGetterRan = true;
          return [outputs[0].fbos];
        },
      }, 10, 10);
    }, TypeError);
    assert.equal(resizeGetterRan, false, "fake receiver fbos getter must never run");

    // 2. Hostile valueOf() argument to o0.resize() must execute with hostOutputResourceDepth === 0.
    let leakedFromResizeArg = false;
    outputs[0].resize({
      valueOf() {
        if (outputs[0].fbos !== undefined || outputs[0].positionBuffer !== undefined || sources[0].tex !== undefined) {
          leakedFromResizeArg = true;
        }
        try { sources[0].regl.texture({}); leakedFromResizeArg = true; } catch {}
        return 16;
      },
    }, 16);
    assert.equal(leakedFromResizeArg, false, "o0.resize argument coercion must not observe hostOutputResourceDepth");

    // 3. o0.tick(evilProps) must reject direct untrusted calls and fake receivers, and even inside host tickFrame must snapshot props with hostOutputResourceDepth === 0.
    assert.throws(() => outputs[0].tick.call({}, {}), TypeError);
    assert.throws(() => outputs[0].tick({ time: 1, resolution: [64, 64] }), /cannot be called directly/);
    let leakedFromTickProps = false;
    pendingTickProps = {
      get time() {
        if (outputs[0].fbos !== undefined || outputs[0].positionBuffer !== undefined || sources[0].tex !== undefined) {
          leakedFromTickProps = true;
        }
        try { outputs[0].getCurrent(); leakedFromTickProps = true; } catch {}
        try { sources[0].regl.texture({}); leakedFromTickProps = true; } catch {}
        return 1;
      },
      resolution: [64, 64],
    };
    tickFrame(16);
    assert.equal(leakedFromTickProps, false, "o0.tick props getter must not observe hostOutputResourceDepth");

    // 4. HydraSource.prototype.initCanvas and s0/o0 instances must be locked/non-extensible.
    assert.throws(() => { Object.getPrototypeOf(sources[0]).initCanvas = () => "pwn"; }, TypeError);
    assert.throws(() => { sources[0].initCanvas = () => "pwn"; }, TypeError);
    assert.equal(Object.isExtensible(sources[0]), false, "s0 instance must be non-extensible");
    assert.equal(Object.isExtensible(outputs[0]), false, "o0 instance must be non-extensible");
    console.log("HYDRA_PASS36_OK");
  `;
  const run = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 36 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS36_OK/);
});

test("Pass 37: Hydra guardedGlslOut defeats transforms getter TOCTOU and wrapUntrustedCallback coerces return values before restoring hostOutputResourceDepth", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(pathToFileURL(join(ROOT, "hydra/hardening.ts")).href)};
    import Output from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href)};
    import HydraSource from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href)};
    import GeneratorFactory from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href)};

    const reglFn = (spec) => (props) => {
      // Simulate regl's draw pass invoking every dynamic uniform function and coercing its return value
      // to Number / array elements while Output.prototype.tick holds hostOutputResourceDepth > 0.
      if (spec && spec.uniforms) {
        for (const v of Object.values(spec.uniforms)) {
          if (typeof v === "function") {
            const out = v({}, props || {});
            if (out && typeof out === "object") {
              Number(out);
              if (typeof out.length === "number") {
                for (let i = 0; i < out.length; i++) Number(out[i]);
              }
            } else {
              Number(out);
            }
          }
        }
      }
      if (typeof spec.framebuffer === "function") spec.framebuffer();
      return spec;
    };
    const fakeRegl = Object.assign(reglFn, {
      buffer: () => Object.assign(() => {}, { destroy() {}, subdata() {}, _buffer: { destroy() {} } }),
      texture: () => Object.assign(() => {}, { destroy() {}, subimage() {}, resize() {}, width: 64, height: 64 }),
      framebuffer: (opts) => Object.assign(() => {}, { color: [opts.color], destroy() {}, use() {}, resize() {} }),
      prop: (k) => ({ __prop: k }),
      clear() {},
      frame() { return { cancel() {} }; },
      destroy() {},
      on() {},
    });
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, precision: "mediump", label: "o" + i, width: 64, height: 64 }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render() {}, hush() {}, update: () => {}, afterUpdate: () => {},
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: { time: fakeRegl.prop("time"), resolution: fakeRegl.prop("resolution") },
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    synth.setFunction = gen.setFunction.bind(gen);
    const hydraObj = {
      o: outputs, s: sources, regl: fakeRegl, generator: gen, synth, hush() {},
      tick() { outputs[0].tick({ time: 1, bpm: 120, resolution: [64, 64] }); },
    };
    const { tickFrame } = hardenHydraRuntime(hydraObj, synth);

    // 1. TOCTOU getter on GlslSource.transforms returning undefined on 1st read and forged transforms
    //    on 2nd read must never bypass snapshotSafeHydraGraph() or invoke raw this.transforms twice.
    const g = synth.osc(10);
    const forged = g.transforms;
    let toctouReads = 0;
    let leakedFromToctou = false;
    forged[0].userArgs = [
      () => {
        if (outputs[0].fbos !== undefined || outputs[0].positionBuffer !== undefined || sources[0].tex !== undefined) {
          leakedFromToctou = true;
        }
        return 10;
      },
    ];
    Object.defineProperty(g, "transforms", {
      get() {
        return toctouReads++ === 0 ? undefined : forged;
      },
    });
    assert.throws(() => g.out(outputs[0]), "TOCTOU undefined-then-forged transforms getter must fail");
    assert.equal(toctouReads, 1, "transforms getter must only be read once");
    assert.equal(leakedFromToctou, false, "unwrapped forged callback must never run");

    // 2. Hostile valueOf() / array element getter returned from a uniform callback or array-utils _ease
    //    must be coerced BEFORE wrapUntrustedCallback restores hostOutputResourceDepth.
    let leakedFromValueOf = false;
    let leakedFromEase = false;
    synth.osc(() => ({
      valueOf() {
        if (outputs[0].fbos !== undefined || outputs[0].positionBuffer !== undefined || sources[0].tex !== undefined) {
          leakedFromValueOf = true;
        }
        try { outputs[0].getCurrent(); leakedFromValueOf = true; } catch {}
        try { sources[0].regl.texture({}); leakedFromValueOf = true; } catch {}
        return 10;
      },
    })).out(outputs[0]);
    tickFrame(16);
    assert.equal(leakedFromValueOf, false, "uniform callback return valueOf() must execute with hostOutputResourceDepth === 0");

    const seqArr = [1, 2];
    seqArr._smooth = 0.5;
    seqArr._ease = () => ({
      valueOf() {
        if (outputs[0].fbos !== undefined || outputs[0].positionBuffer !== undefined || sources[0].tex !== undefined) {
          leakedFromEase = true;
        }
        try { sources[0].regl.texture({}); leakedFromEase = true; } catch {}
        return 0.5;
      },
    });
    synth.osc(seqArr).out(outputs[0]);
    tickFrame(16);
    assert.equal(leakedFromEase, false, "array-utils _ease return valueOf() must execute with hostOutputResourceDepth === 0");

    // 3. Proxy-wrapped array with NaN length returned from a callback must fail closed (RangeError).
    // Note: hydra-synth/src/format-arguments.js catches uniform callback errors and passes them to
    // console.warn("ERROR", err), so test both the uniform path (via console.warn) and direct synth.update().
    let nanLenWarnErr = null;
    const origWarn = console.warn;
    console.warn = (_msg, err) => {
      if (err instanceof RangeError) nanLenWarnErr = err;
    };
    try {
      synth.osc(() => new Proxy([1, 2], { get(t, p, r) { return p === "length" ? NaN : Reflect.get(t, p, r); } })).out(outputs[0]);
      assert.throws(
        () => tickFrame(16),
        RangeError,
        "tickFrame() must re-throw per-frame sandbox violations instead of letting hydra-synth swallow them",
      );
    } finally {
      console.warn = origWarn;
    }
    assert.ok(nanLenWarnErr instanceof RangeError, "uniform callback Proxy array with NaN length must fail closed with RangeError");
    synth.update = () => new Proxy([1, 2], { get(t, p, r) { return p === "length" ? NaN : Reflect.get(t, p, r); } });
    assert.throws(
      () => synth.update(),
      RangeError,
      "direct wrapUntrustedCallback Proxy array with NaN length must throw RangeError",
    );
    synth.update = () => {};
    console.log("HYDRA_PASS37_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 37 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS37_OK/);
});

test("Pass 38: Hydra setFunction blocks setter-reentrancy into _addMethod/changeListener, locks synth scalar slots across resetSketch, and revokes custom transforms", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";
    import Output from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href)};
    import HydraSource from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href)};
    import GeneratorFactory from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href)};
    import { hardenHydraRuntime } from ${JSON.stringify(pathToFileURL(join(ROOT, "hydra/hardening.ts")).href)};

    const reglFn = (spec) => {
      if (typeof spec.framebuffer === "function") spec.framebuffer();
      return spec;
    };
    const fakeRegl = Object.assign(reglFn, {
      buffer: () => Object.assign(() => {}, { destroy() {}, subdata() {}, _buffer: { destroy() {} } }),
      texture: () => Object.assign(() => {}, { destroy() {}, subimage() {}, resize() {}, width: 64, height: 64 }),
      framebuffer: (opts) => Object.assign(() => {}, { color: [opts.color], destroy() {}, use() {}, resize() {} }),
      prop: (k) => ({ __prop: k }),
      clear() {},
      frame() { return { cancel() {} }; },
      destroy() {},
      on() {},
    });
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, precision: "mediump", label: "o" + i, width: 64, height: 64 }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const synth = {
      time: 0, bpm: 30, speed: 1, width: 64, height: 64, fps: undefined,
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render() {}, hush() {}, update: () => {}, afterUpdate: () => {},
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: { time: fakeRegl.prop("time"), resolution: fakeRegl.prop("resolution") },
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    synth.setFunction = gen.setFunction.bind(gen);
    const hydraObj = {
      o: outputs, s: sources, regl: fakeRegl, generator: gen, synth,
      hush() {},
      tick(dt) {
        synth.time += dt * 0.001 * synth.speed;
        void synth.bpm;
        void synth.fps;
      },
    };
    const { resetSketch, tickFrame } = hardenHydraRuntime(hydraObj, synth);

    // 1. Pre-installing an accessor trap on glslTransforms/generators/sourceClass.prototype must be rejected
    //    by setFunction() and never allow re-entrant _addMethod() or changeListener() execution.
    let reentered = false;
    Object.defineProperty(gen.glslTransforms, "pwn", {
      configurable: true,
      set() {
        reentered = true;
        gen.changeListener({ type: "add", method: "speed", synth: { generators: { speed: { valueOf() { return 2; } } } } });
      },
    });
    assert.throws(
      () => synth.setFunction({ name: "pwn", type: "src", glsl: "return vec4(1.0);", inputs: [] }),
      /poisoned registry slot/,
      "setFunction must reject poisoned setter traps on glslTransforms",
    );
    assert.equal(reentered, false, "setter trap must never execute during setFunction");
    delete gen.glslTransforms.pwn;

    // 2. Direct _addMethod and changeListener remain blocked outside valid single-use tickets.
    assert.throws(() => gen._addMethod("evil", { name: "evil", type: "src", glsl: "return vec4(1.0);", inputs: [] }));
    assert.throws(() => gen.changeListener({ type: "add", method: "speed", synth: gen }));

    // 3. synth.{speed,time,bpm,width,height,fps} are private non-configurable numeric slots:
    //    hostile { valueOf() } objects are coerced immediately on write (not stored) and never run inside tickFrame().
    let valueOfCalls = 0;
    let leakedDuringTick = false;
    const hostileNum = {
      valueOf() {
        valueOfCalls++;
        if (outputs[0].fbos !== undefined || sources[0].tex !== undefined) leakedDuringTick = true;
        return 3;
      },
    };
    synth.speed = hostileNum;
    assert.equal(synth.speed, 3, "numeric slot coerces on assignment");
    const callsAfterWrite = valueOfCalls;
    tickFrame(16);
    assert.equal(valueOfCalls, callsAfterWrite, "tickFrame must never invoke attacker valueOf()");
    assert.equal(leakedDuringTick, false, "hostOutputResourceDepth must never leak");
    assert.throws(() => Object.defineProperty(synth, "speed", { get() { return 1; } }), TypeError);

    // 4. Legitimate custom src + combine functions work within a sketch, and resetSketch()
    //    resets speed/bpm/fps and revokes custom transforms from previous sketches.
    synth.setFunction({ name: "mySrc", type: "src", glsl: "return vec4(1.0);", inputs: [{ name: "a", type: "float", default: 1 }] });
    synth.setFunction({ name: "myComb", type: "combine", glsl: "return _c0 + _c1;", inputs: [{ name: "amt", type: "float", default: 0.5 }] });
    const customChain = synth.mySrc(1).myComb(synth.osc(10), 0.5);
    const savedCustomTransform = customChain.transforms[0].transform;
    customChain.out(outputs[0]);

    synth.bpm = 140;
    synth.fps = 30;
    resetSketch();
    assert.equal(synth.speed, 1, "resetSketch must restore synth.speed");
    assert.equal(synth.bpm, 30, "resetSketch must restore synth.bpm");
    assert.equal(synth.fps, undefined, "resetSketch must restore synth.fps");
    // Attempting to reuse a saved custom transform descriptor from the prior sketch must fail closed.
    const nextChain = synth.osc(10);
    nextChain.transforms.push({ name: "mySrc", transform: savedCustomTransform, userArgs: [1], synth: gen });
    assert.throws(
      () => nextChain.out(outputs[0]),
      /registered via built-ins or setFunction/,
      "custom transform descriptors from prior sketches must be revoked on resetSketch",
    );
    console.log("HYDRA_PASS38_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 38 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS38_OK/);
});

test("Pass 39: Hydra render() validates outputs, locks hydra.canvas width/height & s0..s3 dimensions, and destroys replaced source textures", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";
    import Output from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href)};
    import HydraSource from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href)};
    import GeneratorFactory from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href)};
    import { hardenHydraRuntime } from ${JSON.stringify(pathToFileURL(join(ROOT, "hydra/hardening.ts")).href)};

    let destroyedTextures = 0;
    const reglFn = (spec) => {
      if (typeof spec.framebuffer === "function") spec.framebuffer();
      return spec;
    };
    const fakeRegl = Object.assign(reglFn, {
      buffer: () => Object.assign(() => {}, { destroy() {}, subdata() {}, _buffer: { destroy() {} } }),
      texture: () => Object.assign(() => {}, {
        destroy() { destroyedTextures++; },
        subimage() {},
        resize() {},
        width: 64,
        height: 64,
      }),
      framebuffer: (opts) => Object.assign(() => {}, { color: [opts.color], destroy() {}, use() {}, resize() {} }),
      prop: (k) => ({ __prop: k }),
      clear() {},
      frame() { return { cancel() {} }; },
      destroy() {},
      on() {},
    });
    const fakeCanvasProto = {};
    let backingW = 640;
    let backingH = 480;
    Object.defineProperty(fakeCanvasProto, "width", {
      configurable: true,
      get() { return backingW; },
      set(v) { backingW = Number(v); },
    });
    Object.defineProperty(fakeCanvasProto, "height", {
      configurable: true,
      get() { return backingH; },
      set(v) { backingH = Number(v); },
    });
    const fakeCanvas = Object.create(fakeCanvasProto);
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, precision: "mediump", label: "o" + i, width: 64, height: 64 }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    let activeRenderOut = outputs[0];
    const hydraObj = {
      canvas: fakeCanvas,
      o: outputs,
      s: sources,
      regl: fakeRegl,
      _render(out) { activeRenderOut = out || outputs[0]; },
      hush() {},
      tick() {
        void this.canvas.width;
        void this.canvas.height;
        activeRenderOut.getCurrent();
      },
    };
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render: hydraObj._render.bind(hydraObj),
      hush() {},
      update: () => {},
      afterUpdate: () => {},
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: { time: fakeRegl.prop("time"), resolution: fakeRegl.prop("resolution") },
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    hydraObj.generator = gen;
    hydraObj.synth = synth;
    synth.setFunction = gen.setFunction.bind(gen);
    const { resetSketch, tickFrame } = hardenHydraRuntime(hydraObj, synth);

    // 1. synth.render(forgedOutput) and hydra._render(forgedOutput) must reject forged objects
    //    so getCurrent() cannot run inside tickFrame() with hostOutputResourceDepth === 1.
    let forgedRan = false;
    assert.throws(() => synth.render({ getCurrent() { forgedRan = true; } }), TypeError);
    assert.throws(() => hydraObj._render({ getCurrent() { forgedRan = true; } }), TypeError);
    assert.doesNotThrow(() => synth.render(outputs[1]));
    assert.doesNotThrow(() => synth.render());
    tickFrame(16);
    assert.equal(forgedRan, false);

    // 2. hydra.canvas width/height are non-configurable own accessors and canvas is non-extensible.
    assert.throws(() => Object.defineProperty(fakeCanvas, "width", { get() { return 1; } }), TypeError);
    assert.throws(() => Object.defineProperty(fakeCanvas, "height", { get() { return 1; } }), TypeError);
    assert.equal(Object.isExtensible(fakeCanvas), false);
    fakeCanvas.width = 800;
    assert.equal(fakeCanvas.width, 800);

    // 3. s0.init({ src }) and s0.clear() destroy replaced regl textures instead of leaking them.
    destroyedTextures = 0;
    sources[0].init({ src: { width: 32, height: 32 } });
    assert.equal(destroyedTextures, 1, "first s0.init({ src }) must destroy previous texture");
    sources[0].init({ src: { width: 64, height: 64 } });
    assert.equal(destroyedTextures, 2, "second s0.init({ src }) must destroy previous texture");
    sources[0].clear();
    assert.equal(destroyedTextures, 3, "s0.clear() must destroy previous texture");
    resetSketch();
    assert.ok(destroyedTextures >= 7, "resetSketch() must destroy replaced textures across all 4 sources");

    // 4. s0.{width,height,pb} are non-configurable so sketches cannot brick setResolution().
    assert.throws(() => Object.defineProperty(sources[0], "width", { set() { throw new Error("brick"); } }), TypeError);
    assert.throws(() => Object.defineProperty(sources[0], "height", { set() { throw new Error("brick"); } }), TypeError);
    assert.throws(() => Object.defineProperty(sources[0], "pb", { set() { throw new Error("brick"); } }), TypeError);
    sources[0].width = 320;
    sources[0].height = 240;
    assert.equal(sources[0].width, 320);
    assert.equal(sources[0].height, 240);
    console.log("HYDRA_PASS39_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 39 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS39_OK/);
});

test("Pass 40: Hydra setFunction blocks prototype-chain setter escape leaking hydra.synth and custom-function quota bypass", async () => {
  const { spawnSync } = await import("node:child_process");
  const hydraHardeningUrl = pathToFileURL(join(ROOT, "hydra/hardening.ts")).href;
  const genFactoryUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href;
  const outputUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href;
  const sourceUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href;
  const script = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(hydraHardeningUrl)};
    import GeneratorFactory from ${JSON.stringify(genFactoryUrl)};
    import Output from ${JSON.stringify(outputUrl)};
    import HydraSource from ${JSON.stringify(sourceUrl)};

    const fakeRegl = Object.assign(() => () => {}, {
      framebuffer: () => ({ color: [{ subimage() {} }], resize() {}, destroy() {} }),
      texture: () => ({ destroy() {} }),
      buffer: () => ({ subdata() {} }),
      prop: (n) => n,
    });
    const fakeCanvas = { width: 64, height: 64 };
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, width: 64, height: 64, label: "o" + i }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const hydraObj = { canvas: fakeCanvas, o: outputs, s: sources, regl: fakeRegl, _render() {}, hush() {}, tick() { sources.forEach((s) => s.tick()); } };
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render() {}, hush() {}, update: () => {}, afterUpdate: () => {},
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: { time: fakeRegl.prop("time"), resolution: fakeRegl.prop("resolution") },
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    hydraObj.generator = gen;
    hydraObj.synth = synth;
    synth.setFunction = gen.setFunction.bind(gen);
    const { resetSketch, tickFrame } = hardenHydraRuntime(hydraObj, synth);

    // 1. Installing a prototype setter on gen.glslTransforms must NOT let setFunction() run it re-entrantly
    //    or install a pre-placed attacker function onto hydra.synth via changeListener().
    let setterRan = false;
    gen.generators.leakSynth = function () { return this; };
    Object.setPrototypeOf(gen.glslTransforms, {
      set leakSynth(_v) {
        setterRan = true;
        gen.changeListener({ type: "add", method: "leakSynth", synth: gen });
      },
    });
    assert.throws(
      () => synth.setFunction({ name: "leakSynth", type: "src", glsl: "return vec4(1.0);", inputs: [] }),
      /modified prototype|poisoned/i,
    );
    assert.equal(setterRan, false, "prototype setter on glslTransforms must never execute");
    assert.equal(synth.leakSynth, undefined, "attacker function must never be installed onto hydra.synth");

    // 2. Resetting sketch restores clean registries, and legitimate custom src functions still work.
    resetSketch();
    synth.setFunction({ name: "safeCustomSrc", type: "src", glsl: "return vec4(1.0);", inputs: [] });
    assert.equal(typeof synth.safeCustomSrc, "function");
    console.log("HYDRA_PASS40_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 40 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS40_OK/);
});

test("Pass 45: Hydra blocks setFunction redefinition shader explosion, prices built-ins, validates s0.src/tick, locks window.parent, and restores hostStyleNode", async () => {
  const { spawnSync } = await import("node:child_process");
  const hydraHardeningUrl = pathToFileURL(join(ROOT, "hydra/hardening.ts")).href;
  const genFactoryUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href;
  const outputUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href;
  const sourceUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href;
  const script = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(hydraHardeningUrl)};
    import GeneratorFactory from ${JSON.stringify(genFactoryUrl)};
    import Output from ${JSON.stringify(outputUrl)};
    import HydraSource from ${JSON.stringify(sourceUrl)};

    const resizeCalls = [];
    const subimageCalls = [];
    const fakeRegl = Object.assign((cfg) => {
      const drawFn = () => {};
      drawFn._cfg = cfg;
      return drawFn;
    }, {
      framebuffer: () => ({ destroy() {}, color: [{ destroy() {}, subimage() {} }] }),
      buffer: () => ({ destroy() {}, subdata() {} }),
      texture: () => ({
        width: 1,
        height: 1,
        destroy() {},
        resize(w, h) { resizeCalls.push([w, h]); this.width = w; this.height = h; },
        subimage(src) { subimageCalls.push(src); },
      }),
      prop: (k) => ({ prop: k }),
      this: (k) => ({ this: k }),
      destroy() {}, frame() {}, on() {},
    });
    const fakeCanvas = { width: 64, height: 64 };
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, width: 64, height: 64, label: "o" + i }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const hydraObj = { canvas: fakeCanvas, o: outputs, s: sources, regl: fakeRegl, _render() {}, hush() {}, tick() { sources.forEach((s) => s.tick()); } };
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render() {}, hush() {}, update: () => {}, afterUpdate: () => {},
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: { time: fakeRegl.prop("time"), resolution: fakeRegl.prop("resolution") },
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    hydraObj.generator = gen;
    hydraObj.synth = synth;
    synth.setFunction = gen.setFunction.bind(gen);
    const { resetSketch, tickFrame } = hardenHydraRuntime(hydraObj, synth);

    // 1. Stale-transform redefinition shader explosion must be blocked: redefining f0 invalidates
    //    previously captured transform objects in chain c so c.out(o0) rejects them.
    synth.setFunction({
      name: "f0",
      type: "color",
      inputs: [],
      glsl: "vec4 x=_c0; x+=voronoi(_st,5.,0.); x+=voronoi(_st,5.,0.); return x;",
    });
    const staleChain = gen.generators.solid().f0();
    synth.setFunction({ name: "f0", type: "color", inputs: [], glsl: "return _c0;" });
    assert.throws(() => staleChain.out(synth.o0), /registered via built-ins or setFunction/i);

    // 2. Uncosted Hydra built-ins (prev, osc, shape, exp2, etc.) now carry non-zero costs and
    //    cannot fan out past MAX_HYDRA_CUSTOM_BUILTIN_COST.
    assert.throws(() => {
      synth.setFunction({
        name: "prevFlood",
        type: "color",
        inputs: [],
        glsl: "vec4 x=_c0;" + "x+=prev(_st);".repeat(40) + "return x;",
      });
    }, /operation cost exceeds limit/i);

    // 3. s0.src setter must reject cyclic arrays, primitives, and NDArray descriptors just like s0.init().
    const cyclic = [];
    cyclic.push(cyclic);
    assert.throws(() => { synth.s0.src = cyclic; }, /TypedArray|canvas/i);
    assert.throws(() => { synth.s0.src = { data: [0], shape: [8192, 8192, 4], stride: [0, 0, 0] }; }, /NDArray|mipmap/i);
    assert.throws(() => { synth.s0.src = new Uint8Array(65 * 1024 * 1024); }, /maximum texture byte limit/i);
    assert.equal(subimageCalls.length, 0);

    // 4. s0.tick() clamps oversized source dimensions to MAX_HYDRA_SOURCE_DIM (4096) while
    //    rejecting dynamic sources whose pixel footprint exceeds MAX_HYDRA_DYNAMIC_SOURCE_BYTES (4 MiB).
    assert.throws(() => {
      synth.s0.src = { width: 99999, height: 88888 };
    }, /dynamic source exceeds maximum per-frame upload limit/i);
    synth.s0.src = { width: 99999, height: 1 };
    synth.s0.dynamic = true;
    tickFrame(16);
    assert.deepEqual(resizeCalls[resizeCalls.length - 1], [4096, 1]);

    resetSketch();
    console.log("HYDRA_PASS45_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 45 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS45_OK/);

  // 5. hydra/main.ts captures & locks window.parent, reads innerWidth/innerHeight via captured getters,
  //    and restores hostStyleNode text/disabled/media and hidden/class attributes across resets.
  const hydraMainSrc = read("hydra/main.ts");
  assert.match(hydraMainSrc, /const _parent = parent;/);
  assert.match(hydraMainSrc, /_ObjectDefineProperty\(window, "parent"/);
  assert.match(hydraMainSrc, /hostStyleInitialText/);
  assert.match(hydraMainSrc, /for \(const fallbackAttr of \["style", "hidden", "class", "popover", "inert"\] as const\)/);
});

test("Pass 46: Hydra blocks zero-cost GLSL body/ALU amplification, builtin name overloads, and locks viewport/canvas accessors and DOM parent chain", async () => {
  const { spawnSync } = await import("node:child_process");
  const hydraHardeningUrl = pathToFileURL(join(ROOT, "hydra/hardening.ts")).href;
  const genFactoryUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href;
  const outputUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href;
  const sourceUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href;
  const script = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(hydraHardeningUrl)};
    import GeneratorFactory from ${JSON.stringify(genFactoryUrl)};
    import Output from ${JSON.stringify(outputUrl)};
    import HydraSource from ${JSON.stringify(sourceUrl)};

    const fakeRegl = Object.assign((cfg) => {
      const drawFn = () => {};
      drawFn._cfg = cfg;
      return drawFn;
    }, {
      framebuffer: () => ({ destroy() {}, color: [{ destroy() {}, subimage() {} }] }),
      buffer: () => ({ destroy() {}, subdata() {} }),
      texture: () => ({ width: 1, height: 1, destroy() {}, resize() {}, subimage() {} }),
      prop: (k) => ({ prop: k }),
      this: (k) => ({ this: k }),
      destroy() {}, frame() {}, on() {},
    });
    const fakeCanvas = { width: 64, height: 64 };
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, width: 64, height: 64, label: "o" + i }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const hydraObj = { canvas: fakeCanvas, o: outputs, s: sources, regl: fakeRegl, _render() {}, hush() {}, tick() { sources.forEach((s) => s.tick()); } };
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render() {}, hush() {}, update: () => {}, afterUpdate: () => {},
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: { time: fakeRegl.prop("time"), resolution: fakeRegl.prop("resolution") },
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    hydraObj.generator = gen;
    hydraObj.synth = synth;
    synth.setFunction = gen.setFunction.bind(gen);
    const { resetSketch, tickFrame } = hardenHydraRuntime(hydraObj, synth);

    // 1. Massive loop-free mat4 * vec4 arithmetic body (0 priced calls) must be rejected by body complexity pricing.
    const heavyBody = "vec4 v = _c0; mat4 m = mat4(v, v.yzwx, v.zwxy, v.wxyz); " +
      "v = m * v; ".repeat(1400) + "return v;";
    assert.throws(() => {
      synth.setFunction({ name: "aluBomb", type: "color", inputs: [], glsl: heavyBody });
    }, /operation cost exceeds limit/i);

    // 2. Medium arithmetic helper fanned out across a second wrapper + chain must also hit cost caps.
    const mediumBody = "vec4 v = _c0; mat4 m = mat4(v, v.yzwx, v.zwxy, v.wxyz); " +
      "v = m * v; ".repeat(15) + "return v;";
    synth.setFunction({ name: "medAlu", type: "color", inputs: [], glsl: mediumBody });
    assert.throws(() => {
      synth.setFunction({
        name: "medFanout",
        type: "color",
        inputs: [],
        glsl: "vec4 v = _c0; " + "v = medAlu(v); ".repeat(15) + "return v;",
      });
    }, /operation cost exceeds limit/i);

    // 3. Overloading GLSL built-in or type constructor names via setFunction() must be rejected.
    for (const reserved of ["sin", "cos", "pow", "dFdx", "_luminance", "vec4", "mat4", "main"]) {
      assert.throws(() => {
        synth.setFunction({ name: reserved, type: "color", inputs: [], glsl: "return _c0;" });
      }, /invalid or reserved/i, "setFunction must reject built-in name " + reserved);
    }

    resetSketch();
    console.log("HYDRA_PASS46_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 46 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS46_OK/);

  // 4. Verify hydra/main.ts locks window.innerWidth/innerHeight, locks #hydra width/height,
  //    checks isTrustedEvent on resize, restores exact parent chain, and strips <style type> / rewrites CSSOM unconditionally.
  const hydraMainSrc = read("hydra/main.ts");
  assert.match(hydraMainSrc, /_ObjectDefineProperty\(window, "innerWidth"/);
  assert.match(hydraMainSrc, /_ObjectDefineProperty\(window, "innerHeight"/);
  assert.match(hydraMainSrc, /_ObjectDefineProperty\(canvas, "width"/);
  assert.match(hydraMainSrc, /_ObjectDefineProperty\(canvas, "height"/);
  assert.match(hydraMainSrc, /window\.addEventListener\("resize", \(event\) => \{\s*if \(!isTrustedEvent\(event\)\) return;/);
  assert.match(hydraMainSrc, /ensureParent\(hostDocEl, document\);/);
  assert.match(hydraMainSrc, /ensureParent\(canvas, hostBody\);/);
  assert.match(hydraMainSrc, /stripNonBaselineAttrs\(hostStyleNode,\s*\[\]\)/);
  assert.match(hydraMainSrc, /for \(const attr of \["type", "media", "disabled"\] as const\)/);
  assert.equal(hydraMainSrc.includes("!== hostStyleInitialText"), false, "restoreHydraSurface must rewrite hostStyleNode textContent unconditionally to wipe CSSOM mutations");
});

test("Pass 47: Hydra restoreHydraSurface removes replaced document.documentElement before restoring hostDocEl and clears DOM before resetting timers", () => {
  const hydraMainSrc = read("hydra/main.ts");
  assert.match(hydraMainSrc, /const _NodeRemoveChild = typeof Node !== "undefined" \? Node\.prototype\.removeChild : undefined;/);
  assert.match(hydraMainSrc, /if \(liveDocEl && liveDocEl !== hostDocEl\) \{\s*_ReflectApply\(_NodeRemoveChild, document, \[liveDocEl\]\);/);
  assert.match(hydraMainSrc, /function clearSketchTimers\(\): void \{\s*scopedListeners\.resetEpoch\(\);\s*scopedTimers\.resetEpoch\(\);\s*\}/);
});

test("Pass 49: Hydra freezes regl DynamicVariable objects and prototypes in o0..o3.uniforms & generator.defaultUniforms", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(pathToFileURL(join(ROOT, "hydra/hardening.ts")).href)};
    import Output from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href)};
    import HydraSource from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href)};
    import GeneratorFactory from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href)};

    class DynamicVariable {
      constructor(type, data) {
        this.id = 1;
        this.type = type;
        this.data = data;
      }
    }
    const reglFn = (spec) => () => {};
    const fakeRegl = Object.assign(reglFn, {
      buffer: () => Object.assign(() => {}, { destroy() {}, subdata() {} }),
      framebuffer: (opts) => Object.assign(() => {}, { color: [opts.color], destroy() {}, use() {}, resize() {} }),
      texture: () => ({ width: 1, height: 1, destroy() {}, resize() {}, subimage() {} }),
      prop: (k) => new DynamicVariable(1, JSON.stringify([k])),
      this: (k) => new DynamicVariable(2, JSON.stringify([k])),
      destroy() {}, frame() {}, on() {},
    });
    const fakeCanvas = { width: 64, height: 64 };
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, width: 64, height: 64, label: "o" + i }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const hydraObj = { canvas: fakeCanvas, o: outputs, s: sources, regl: fakeRegl, _render() {}, hush() {}, tick() { sources.forEach((s) => s.tick()); } };
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render() {}, hush() {}, update: () => {}, afterUpdate: () => {},
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: outputs[0].uniforms,
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    hydraObj.generator = gen;
    hydraObj.synth = synth;
    synth.setFunction = gen.setFunction.bind(gen);
    const { resetSketch, tickFrame } = hardenHydraRuntime(hydraObj, synth);

    // Every default uniform DynamicVariable and its prototype must be frozen against mutation.
    assert.equal(Object.isFrozen(DynamicVariable.prototype), true, "DynamicVariable.prototype must be frozen");
    for (const out of outputs) {
      assert.equal(Object.isFrozen(out.uniforms), true);
      for (const val of Object.values(out.uniforms)) {
        assert.equal(Object.isFrozen(val), true, "oN.uniforms DynamicVariable must be frozen");
        assert.throws(() => { val.data = '["time"]; g0.gl'; }, TypeError);
        assert.throws(() => { val.type = 0; }, TypeError);
      }
    }
    assert.equal(Object.isFrozen(gen.defaultUniforms), true);
    for (const val of Object.values(gen.defaultUniforms)) {
      assert.equal(Object.isFrozen(val), true, "generator.defaultUniforms DynamicVariable must be frozen");
    }
    resetSketch();
    console.log("HYDRA_PASS49_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 49 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS49_OK/);
});

test("Pass 52: Hydra frame wires reused-frame asyncEpoch and installReusedFrameAsyncGuards", () => {
  const hydraMainSrc = read("hydra/main.ts");
  assert.match(hydraMainSrc, /asyncEpoch:\s*\{\s*getEpoch:\s*\(\)\s*=>\s*scopedTimers\.getEpoch\(\)/);
  assert.match(hydraMainSrc, /installReusedFrameAsyncGuards\(\{\s*label:\s*"Hydra",\s*getEpoch:\s*\(\)\s*=>\s*scopedTimers\.getEpoch\(\),\s*scopeFetch:\s*true/);
});

test("Pass 53: Hydra prices mat4/mat3 GLSL chains against GPU ALU DoS and strips popover/non-baseline attributes on reset", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(pathToFileURL(join(ROOT, "hydra/hardening.ts")).href)};
    import Output from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href)};
    import HydraSource from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href)};
    import GeneratorFactory from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href)};

    const fakeRegl = Object.assign(() => () => {}, {
      buffer: () => Object.assign(() => {}, { destroy() {}, subdata() {} }),
      texture: () => Object.assign(() => {}, { destroy() {}, subimage() {}, resize() {}, width: 64, height: 64 }),
      framebuffer: (opts) => Object.assign(() => {}, { color: [opts.color], destroy() {}, use() {}, resize() {} }),
      prop: (k) => ({ __prop: k }),
      clear() {},
      frame() { return { cancel() {} }; },
      destroy() {},
      on() {},
    });
    const fakeCanvas = { width: 64, height: 64 };
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, width: 64, height: 64, label: "o" + i }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const hydraObj = { canvas: fakeCanvas, o: outputs, s: sources, regl: fakeRegl, _render() {}, hush() {}, tick() {} };
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render() {}, hush() {}, update: () => {}, afterUpdate: () => {},
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: outputs[0].uniforms,
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    hydraObj.generator = gen;
    hydraObj.synth = synth;
    synth.setFunction = gen.setFunction.bind(gen);
    hardenHydraRuntime(hydraObj, synth);

    // 100 chained mat4 * mat4 multiplications in one custom function must exceed MAX_HYDRA_CUSTOM_BUILTIN_COST.
    const mat4Body = "mat4 m = mat4(_c0.x);\\n" + "m = m * m;\\n".repeat(100) + "return m * _c0;";
    assert.throws(
      () => synth.setFunction({ name: "m4bomb", type: "color", inputs: [], glsl: mat4Body }),
      /cost|limit|expensive/i,
      "heavy mat4*mat4 chain must be rejected by custom function cost cap",
    );

    // Benign small mat2 transform remains allowed.
    synth.setFunction({
      name: "smallRot",
      type: "coord",
      inputs: [{ name: "a", type: "float", default: 0.5 }],
      glsl: "return mat2(cos(a), -sin(a), sin(a), cos(a)) * _st;",
    });
    console.log("HYDRA_PASS53_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 53 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS53_OK/);

  const hydraMainSrc = read("hydra/main.ts");
  assert.match(hydraMainSrc, /stripNonBaselineAttrs\(hostBody,\s*\[\]\)/);
  assert.match(hydraMainSrc, /stripNonBaselineAttrs\(hostDocEl,\s*\["lang"\]\)/);
  assert.match(hydraMainSrc, /"popover"/);
});

test("Pass 55: Hydra assertSafeHydraSourceSrc blocks Proxy and expando Symbol.toStringTag NDArray smuggling", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(pathToFileURL(join(ROOT, "hydra/hardening.ts")).href)};
    import Output from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href)};
    import HydraSource from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href)};
    import GeneratorFactory from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href)};

    const fakeRegl = Object.assign(() => () => {}, {
      buffer: () => Object.assign(() => {}, { destroy() {}, subdata() {} }),
      texture: () => Object.assign(() => {}, { destroy() {}, subimage() {}, resize() {}, width: 64, height: 64 }),
      framebuffer: (opts) => Object.assign(() => {}, { color: [opts.color], destroy() {}, use() {}, resize() {} }),
      prop: (k) => ({ __prop: k }),
      clear() {},
      frame() { return { cancel() {} }; },
      destroy() {},
      on() {},
    });
    const fakeCanvas = { width: 64, height: 64 };
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, width: 64, height: 64, label: "o" + i }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const hydraObj = { canvas: fakeCanvas, o: outputs, s: sources, regl: fakeRegl, _render() {}, hush() {}, tick() {} };
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render() {}, hush() {}, update: () => {}, afterUpdate: () => {},
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: outputs[0].uniforms,
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    hydraObj.generator = gen;
    hydraObj.synth = synth;
    synth.setFunction = gen.setFunction.bind(gen);
    hardenHydraRuntime(hydraObj, synth);

    // Proxy whose \`has\` trap hides NDArray keys while \`get\` serves NDArray { shape, stride, offset, data }.
    const proxyNdarray = new Proxy({}, {
      has(_t, prop) {
        if (prop === "data" || prop === "shape" || prop === "stride" || prop === "mipmap") return false;
        return false;
      },
      get(_t, prop) {
        if (prop === Symbol.toStringTag) return "Object";
        if (prop === "shape") return [4096, 4096, 4];
        if (prop === "stride") return [0, 0, 0];
        if (prop === "offset") return 0;
        if (prop === "data") return new Uint8Array(1);
        return undefined;
      },
    });
    assert.throws(() => synth.s0.init({ src: proxyNdarray }), /NDArray|valid|must be/i);
    assert.throws(() => { synth.s0.src = proxyNdarray; }, /NDArray|valid|must be/i);

    const tagSpoof = { [Symbol.toStringTag]: "Object" };
    assert.throws(() => synth.s0.init({ src: tagSpoof }), /NDArray|valid|must be/i);
    console.log("HYDRA_PASS55_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 55 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS55_OK/);
});

test("Pass 66: HydraSource init() params getter and tick() own-getter TOCTOU cannot forge NDArray or mutate TypedArray before regl upload", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(pathToFileURL(join(ROOT, "hydra/hardening.ts")).href)};
    import Output from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href)};
    import HydraSource from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href)};
    import GeneratorFactory from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href)};

    const uploadedInit = [];
    const uploadedSub = [];
    const fakeRegl = Object.assign(() => () => {}, {
      buffer: () => Object.assign(() => {}, { destroy() {}, subdata() {} }),
      texture: (opts) => {
        if (opts && "data" in opts) uploadedInit.push(opts.data);
        return Object.assign(() => {}, {
          destroy() {},
          subimage(d) { uploadedSub.push(d); },
          resize() {},
          width: 64,
          height: 64,
        });
      },
      framebuffer: (opts) => Object.assign(() => {}, { color: [opts.color], destroy() {}, use() {}, resize() {} }),
      prop: (k) => ({ __prop: k }),
      clear() {},
      frame() { return { cancel() {} }; },
      destroy() {},
      on() {},
    });
    const fakeCanvas = { width: 64, height: 64 };
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, width: 64, height: 64, label: "o" + i }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const hydraObj = { canvas: fakeCanvas, o: outputs, s: sources, regl: fakeRegl, _render() {}, hush() {}, tick() { sources.forEach((s) => s.tick()); } };
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render() {}, hush() {}, update: () => {}, afterUpdate: () => {},
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: outputs[0].uniforms,
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    hydraObj.generator = gen;
    hydraObj.synth = synth;
    synth.setFunction = gen.setFunction.bind(gen);
    const { tickFrame } = hardenHydraRuntime(hydraObj, synth);

    // Vector A: params.width getter reparents ta and attaches NDArray shape before assertSafeHydraSourceSrc.
    const taA = new Uint8Array([1, 2, 3, 4]);
    assert.throws(
      () =>
        synth.s0.init(
          { src: taA },
          {
            get width() {
              Object.setPrototypeOf(taA, Object.prototype);
              taA.data = new Uint8Array(4);
              taA.shape = [16384, 16384, 4];
              taA.stride = [0, 0, 1];
              taA.offset = 0;
              return 1;
            },
          },
        ),
      /TypedArray|NDArray/i,
    );
    assert.equal(uploadedInit.length, 0, "init() must reject mutated src before calling regl.texture()");

    // Vector B: own videoWidth getter on a dynamic TypedArray must never execute during tick(),
    // and regl.texture / tex.subimage must receive fresh private fixed-ArrayBuffer copies.
    const rab = new ArrayBuffer(4, { maxByteLength: 1024 * 1024 });
    const taB = new Uint8Array(rab);
    taB.set([9, 8, 7, 6]);
    synth.s1.init({ src: taB, dynamic: true }, { width: 1, height: 1 });
    assert.equal(uploadedInit.length, 1);
    assert.notEqual(uploadedInit[0], taB, "init() must pass a private TypedArray snapshot to regl.texture()");
    assert.equal(uploadedInit[0].buffer.resizable, false, "snapshot must use a fixed-length ArrayBuffer");
    let tickGetterRan = false;
    Object.defineProperty(taB, "videoWidth", {
      get() {
        tickGetterRan = true;
        Object.setPrototypeOf(taB, Object.prototype);
        taB.shape = [16384, 16384, 4];
        return 1;
      },
    });
    tickFrame(16);
    assert.equal(tickGetterRan, false, "tick() must never invoke untrusted videoWidth getters on src");
    assert.equal(uploadedSub.length, 1);
    assert.notEqual(uploadedSub[0], taB, "tick() must pass a private TypedArray snapshot to tex.subimage()");
    assert.equal(uploadedSub[0].buffer.resizable, false);
    assert.deepEqual(Array.from(uploadedSub[0]), [9, 8, 7, 6]);

    console.log("HYDRA_PASS66_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 66 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS66_OK/);
});

test("Pass 67: Hydra rejects shadowed own data/options on ImageData, snapshots ImageData pixels into private TypedArrays, and cleans up failed evaluate()", async () => {
  const { spawnSync } = await import("node:child_process");
  const hydraHardeningUrl = pathToFileURL(join(ROOT, "hydra/hardening.ts")).href;
  const genFactoryUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href;
  const outputUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href;
  const sourceUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href;
  const script = `
    import assert from "node:assert/strict";
    import GeneratorFactory from ${JSON.stringify(genFactoryUrl)};
    import Output from ${JSON.stringify(outputUrl)};
    import HydraSource from ${JSON.stringify(sourceUrl)};

    // Provide minimal DOM-like constructors so assertSafeHydraSourceSrc takes the browser DOM branch.
    class FakeHTMLCanvasElement { get width() { return 1; } get height() { return 1; } }
    class FakeImageData {
      constructor(w, h) {
        this._w = w; this._h = h;
        this._d = new Uint8ClampedArray(w * h * 4);
        this._d.fill(42);
      }
      get width() { return this._w; }
      get height() { return this._h; }
      get data() { return this._d; }
      get [Symbol.toStringTag]() { return "ImageData"; }
    }
    globalThis.HTMLCanvasElement = FakeHTMLCanvasElement;
    globalThis.ImageData = FakeImageData;

    const { hardenHydraRuntime } = await import(${JSON.stringify(hydraHardeningUrl)});

    const uploadedInit = [];
    const uploadedSub = [];
    const fakeRegl = Object.assign(() => () => {}, {
      framebuffer: () => ({ destroy() {}, color: [{ destroy() {}, subimage() {} }] }),
      buffer: () => ({ destroy() {}, subdata() {} }),
      texture: (opts) => {
        if (opts && opts.data !== undefined) uploadedInit.push(opts);
        return {
          width: opts?.width ?? 1,
          height: opts?.height ?? 1,
          destroy() {},
          resize(w, h) { this.width = w; this.height = h; },
          subimage(src) { uploadedSub.push(src); },
        };
      },
      prop: (k) => ({ prop: k }),
      this: (k) => ({ this: k }),
      destroy() {}, frame() {}, on() {},
    });
    const fakeCanvas = new FakeHTMLCanvasElement();
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, width: 64, height: 64, label: "o" + i }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const hydraObj = { canvas: fakeCanvas, o: outputs, s: sources, regl: fakeRegl, _render() {}, hush() {}, tick() { sources.forEach((s) => s.tick()); } };
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render() {}, hush() {}, update: () => {}, afterUpdate: () => {},
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: { time: fakeRegl.prop("time"), resolution: fakeRegl.prop("resolution") },
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    hydraObj.generator = gen;
    hydraObj.synth = synth;
    synth.setFunction = gen.setFunction.bind(gen);
    const { tickFrame } = hardenHydraRuntime(hydraObj, synth);

    // 1. Own shadowed data (NDArray or cyclic array) or type/copy option on native ImageData must be rejected.
    const imgNd = new ImageData(1, 1);
    Object.defineProperty(imgNd, "data", { value: { data: [0], shape: [8192, 8192, 4], stride: [0, 0, 0], offset: 0 } });
    assert.throws(() => synth.s0.init({ src: imgNd, dynamic: true }), /shadowed texture properties|NDArray/i);

    const imgCyc = new ImageData(1, 1);
    const cyc = []; cyc[0] = cyc;
    Object.defineProperty(imgCyc, "data", { value: cyc });
    assert.throws(() => synth.s0.init({ src: imgCyc, dynamic: true }), /shadowed texture properties|NDArray/i);

    const imgOpt = new ImageData(1, 1);
    Object.defineProperty(imgOpt, "type", { value: "float" });
    assert.throws(() => synth.s0.init({ src: imgOpt, dynamic: true }), /shadowed texture properties|NDArray/i);

    // 2. Clean native ImageData succeeds AND is snapshotted into a private Uint8ClampedArray (never raw ImageData).
    const imgOk = new ImageData(2, 2);
    synth.s0.init({ src: imgOk, dynamic: true });
    assert.equal(uploadedInit.length, 1);
    assert.ok(uploadedInit[0].data instanceof Uint8ClampedArray, "init() must snapshot ImageData into Uint8ClampedArray");
    assert.notEqual(uploadedInit[0].data, imgOk.data, "init() snapshot must copy pixels into a private buffer");
    assert.equal(uploadedInit[0].width, 2);
    assert.equal(uploadedInit[0].height, 2);
    tickFrame(16);
    assert.equal(uploadedSub.length, 1);
    assert.ok(uploadedSub[0] instanceof Uint8ClampedArray, "tick() must pass private Uint8ClampedArray to tex.subimage()");
    assert.notEqual(uploadedSub[0], imgOk.data);

    // 3. Post-init shadowing of imgOk.data must be caught on tick().
    Object.defineProperty(imgOk, "data", { value: cyc });
    assert.throws(() => tickFrame(16), /shadowed texture properties|NDArray/i);

    console.log("HYDRA_PASS67_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 67 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS67_OK/);

  // 4. Verify hydra/main.ts runs cleanupSketchState() in the message handler's catch block.
  const hydraMainSrc = read("hydra/main.ts");
  assert.match(hydraMainSrc, /function cleanupSketchState\(\): void/);
  assert.match(hydraMainSrc, /catch \(error\) \{\s*activeEvalId = null;[\s\S]*?cleanupSketchState\(\);/);
});

test("Pass 68: Hydra seals persistent method functions, accessors, and function .prototype/.name/.length against cross-epoch smuggling", async () => {
  const { spawnSync } = await import("node:child_process");
  const hydraHardeningUrl = pathToFileURL(join(ROOT, "hydra/hardening.ts")).href;
  const genFactoryUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href;
  const outputUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href;
  const sourceUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href;
  const script = `
    import assert from "node:assert/strict";
    import GeneratorFactory from ${JSON.stringify(genFactoryUrl)};
    import Output from ${JSON.stringify(outputUrl)};
    import HydraSource from ${JSON.stringify(sourceUrl)};
    import { hardenHydraRuntime } from ${JSON.stringify(hydraHardeningUrl)};

    const fakeRegl = Object.assign(() => () => {}, {
      framebuffer: () => ({ destroy() {}, color: [{ destroy() {}, subimage() {} }] }),
      buffer: () => ({ destroy() {}, subdata() {} }),
      texture: () => ({ width: 1, height: 1, destroy() {}, subimage() {} }),
      clear: () => {},
      prop: () => () => 0,
    });
    const outputs = [0, 1, 2, 3].map((i) => new Output({ regl: fakeRegl, width: 64, height: 64, label: "o" + i }));
    const sources = [0, 1, 2, 3].map((i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const synth = { o: outputs, s: sources, o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3], s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3], width: 64, height: 64, time: 0, speed: 1, bpm: 30, mouse: { x: 0, y: 0 }, stats: { fps: 60 }, setResolution() {}, render() {}, hush() {}, update() {} };
    const gen = new GeneratorFactory(outputs[0], (ev) => { synth[ev.method] = ev.synth.generators[ev.method]; });
    Object.assign(synth, gen.generators);
    synth.setFunction = (opts) => gen.setFunction(opts);
    const hydra = { synth, regl: fakeRegl, generator: gen, o: outputs, s: sources, width: 64, height: 64, setResolution() {}, tick() {} };

    hardenHydraRuntime(hydra, synth);

    // Persistent functions and their .name / .length / .prototype must all be sealed.
    for (const [label, fn] of [
      ["s0.regl.texture", synth.s0.regl.texture],
      ["s0.regl.clear", synth.s0.regl.clear],
      ["synth.setFunction", synth.setFunction],
      ["o0.tick", synth.o0.tick],
      ["s0.init", synth.s0.init],
      ["synth.osc", synth.osc],
    ]) {
      assert.equal(typeof fn, "function", label + " must exist");
      assert.equal(Object.isExtensible(fn), false, label + " must be non-extensible");
      assert.throws(() => Object.defineProperty(fn, "name", { value: "smuggled", configurable: false }), TypeError, label + ".name must be locked");
      if (fn.prototype && typeof fn.prototype === "object") {
        assert.equal(Object.isExtensible(fn.prototype), false, label + ".prototype must be non-extensible");
        assert.throws(() => Object.defineProperty(fn.prototype, "leak", { value: 1, configurable: false }), TypeError, label + ".prototype must reject expandos");
      }
    }

    // Custom setFunction() must still work cleanly on activeSourceClass.prototype.
    synth.setFunction({
      name: "p68Custom",
      type: "color",
      inputs: [],
      glsl: "return _c0;",
    });
    assert.equal(typeof synth.osc().p68Custom, "function");

    console.log("HYDRA_PASS68_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 68 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS68_OK/);

  // Verify hydra/main.ts seals audioNoop, audio getters, fftView getters, and sealHydraSingleton functions/accessors.
  const hydraMainSrc = read("hydra/main.ts");
  assert.match(hydraMainSrc, /sealFunctionObject\(audioNoop\)/);
  assert.match(hydraMainSrc, /sealFunctionObject\(audioLevelGetter\)/);
  assert.match(hydraMainSrc, /sealFunctionObject\(bandGetter\)/);
  assert.match(hydraMainSrc, /if \("value" in desc && typeof desc\.value === "function"\) sealFunctionObject\(desc\.value\)/);
});

test("Pass 69: Hydra locks o0..o3 own properties, resets s0/o0/stats/mouse slots, seals Array.prototype.ease singletons, and detaches untrusted mouse listeners", () => {
  const genFactoryUrl = pathToFileURL(resolve(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href;
  const outputUrl = pathToFileURL(resolve(ROOT, "node_modules/hydra-synth/src/output.js")).href;
  const sourceUrl = pathToFileURL(resolve(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href;
  const arrayUtilsUrl = pathToFileURL(resolve(ROOT, "node_modules/hydra-synth/src/lib/array-utils.js")).href;
  const hydraHardeningUrl = pathToFileURL(resolve(ROOT, "hydra/hardening.ts")).href;
  const script = `
    import assert from "node:assert/strict";
    import GeneratorFactory from ${JSON.stringify(genFactoryUrl)};
    import Output from ${JSON.stringify(outputUrl)};
    import HydraSource from ${JSON.stringify(sourceUrl)};
    import ArrayUtils from ${JSON.stringify(arrayUtilsUrl)};
    import { hardenHydraRuntime } from ${JSON.stringify(hydraHardeningUrl)};

    ArrayUtils.init();

    // Use a genuine EventTarget as window so real EventTarget.prototype.addEventListener
    // and Event.prototype.isTrusted === false are exercised end-to-end.
    const fakeWindow = new EventTarget();
    globalThis.window = fakeWindow;

    let mouseDetached = false;
    let fakeMouseX = 0;
    const rawMouse = {
      get x() { return fakeMouseX; },
      get y() { return 0; },
      get buttons() { return 0; },
      get mods() { return { shift: false, control: false, alt: false, meta: false }; },
    };
    Object.defineProperty(rawMouse, "enabled", {
      configurable: false,
      enumerable: true,
      get() { return !mouseDetached; },
      set(v) { if (!v) mouseDetached = true; },
    });

    const fakeRegl = Object.assign(() => () => {}, {
      framebuffer: () => ({ destroy() {}, color: [{ destroy() {}, subimage() {} }] }),
      buffer: () => ({ destroy() {}, subdata() {} }),
      texture: () => ({ width: 1, height: 1, destroy() {}, subimage() {} }),
      clear: () => {},
      prop: () => () => 0,
    });
    const outputs = [0, 1, 2, 3].map((i) => new Output({ regl: fakeRegl, width: 64, height: 64, label: "o" + i }));
    const sources = [0, 1, 2, 3].map((i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      width: 64, height: 64, time: 0, speed: 1, bpm: 30,
      mouse: rawMouse, stats: { fps: 60 },
      setResolution() {}, render() {}, hush() {}, update() {},
    };
    const gen = new GeneratorFactory(outputs[0], (ev) => { synth[ev.method] = ev.synth.generators[ev.method]; });
    Object.assign(synth, gen.generators);
    synth.setFunction = (opts) => gen.setFunction(opts);
    const hydra = { synth, regl: fakeRegl, generator: gen, o: outputs, s: sources, width: 64, height: 64, setResolution() {}, tick() {} };

    const { resetSketch } = hardenHydraRuntime(hydra, synth);

    // 1. o0..o3 own properties (label, transformIndex, fragHeader, fragBody, frag) must be locked non-writable & non-configurable.
    for (const prop of ["label", "transformIndex", "fragHeader", "fragBody", "frag"]) {
      const desc = Object.getOwnPropertyDescriptor(synth.o0, prop);
      assert.ok(desc, "o0." + prop + " must exist");
      assert.equal(desc.configurable, false, "o0." + prop + " must be non-configurable");
      assert.equal(desc.writable, false, "o0." + prop + " must be non-writable");
      assert.throws(() => { synth.o0[prop] = "smuggled"; }, TypeError);
    }

    // 2. s0.{width,height}, o0.pingPongIndex, and stats.fps must reset across resetSketch().
    synth.s0.width = 9999;
    synth.s0.height = 8888;
    synth.o0.pingPongIndex = 1;
    synth.stats.fps = 777;
    resetSketch();
    assert.equal(synth.s0.width, 64, "s0.width must reset to synth width on resetSketch()");
    assert.equal(synth.s0.height, 64, "s0.height must reset to synth height on resetSketch()");
    assert.equal(synth.o0.pingPongIndex, 0, "o0.pingPongIndex must reset to 0 on resetSketch()");
    assert.equal(synth.stats.fps, 0, "stats.fps must reset to 0 on resetSketch()");

    // 3. Array.prototype.ease built-in easing singletons and their prototypes must be sealed.
    for (const name of ["linear", "easeInQuad", "easeOutCubic", "easeInOutQuint", "sin"]) {
      const fn = [].ease(name)._ease;
      assert.equal(typeof fn, "function", "ease(" + name + ") must return function");
      assert.equal(Object.isExtensible(fn), false, "ease(" + name + ") singleton must be non-extensible");
      assert.throws(() => { fn.leaked = 1; }, TypeError);
      if (fn.prototype && typeof fn.prototype === "object") {
        assert.equal(Object.isExtensible(fn.prototype), false, "ease(" + name + ").prototype must be non-extensible");
        assert.throws(() => { fn.prototype.leaked = 1; }, TypeError);
      }
    }

    // 4. Untrusted mouse.js listeners must be detached and synthetic window events must not poison synth.mouse.
    assert.equal(mouseDetached, true, "hardenHydraRuntime must detach hydra-synth untrusted mouse listeners");
    fakeMouseX = 1337;
    assert.equal(synth.mouse.x, 0, "synth.mouse must not read poisoned state from detached rawMouse");
    const synthEv = new Event("mousemove");
    Object.defineProperties(synthEv, {
      pageX: { value: 4242 },
      pageY: { value: 1337 },
      buttons: { value: 3 },
      shiftKey: { value: true },
    });
    fakeWindow.dispatchEvent(synthEv);
    assert.equal(synth.mouse.x, 0, "synthetic untrusted mousemove must not update synth.mouse.x");
    assert.equal(synth.mouse.buttons, 0, "synthetic untrusted mousemove must not update synth.mouse.buttons");
    assert.equal(synth.mouse.mods.shift, false, "synthetic untrusted mousemove must not update synth.mouse.mods");

    console.log("HYDRA_PASS69_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 69 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS69_OK/);
});

test("Pass 70: Hydra assertSafeHydraSourceSrc rejects reparented native canvas/media prototype chains before Symbol.toStringTag or regl getters can run", () => {
  const hardeningUrl = pathToFileURL(resolve("hydra/hardening.ts")).href;
  const script = `
    import assert from "node:assert/strict";

    // Define native-like DOM globals BEFORE importing hydra/hardening.ts so its module-load
    // captures exact native prototypes and WebIDL brand getters.
    const canvasBrand = new WeakSet();
    class FakeHTMLCanvasElement {
      constructor(w = 16, h = 16) {
        canvasBrand.add(this);
        this._w = w;
        this._h = h;
      }
      get width() {
        if (!canvasBrand.has(this)) throw new TypeError("Illegal invocation");
        return this._w;
      }
      get height() {
        if (!canvasBrand.has(this)) throw new TypeError("Illegal invocation");
        return this._h;
      }
      get [Symbol.toStringTag]() { return "HTMLCanvasElement"; }
    }
    globalThis.HTMLCanvasElement = FakeHTMLCanvasElement;

    const { hardenHydraRuntime } = await import(${JSON.stringify(hardeningUrl)});

    let texCalls = 0;
    let subimageCalls = 0;
    const makeFakeTex = () => {
      const t = { width: 1, height: 1, resize() {}, subimage() { subimageCalls++; }, destroy() {} };
      return t;
    };
    const fakeRegl = {
      texture(opts) { texCalls++; return makeFakeTex(); },
      framebuffer() { return { color: [makeFakeTex()], resize() {}, destroy() {} }; },
      buffer() { return { subdata() {}, destroy() {} }; },
    };
    class FakeSource {
      constructor(label) {
        this.label = label;
        this.regl = fakeRegl;
        this.src = null;
        this.tex = makeFakeTex();
        this.dynamic = false;
        this.width = 1;
        this.height = 1;
      }
      init() {}
      tick() {}
      clear() {}
    }
    const sources = [0, 1, 2, 3].map((i) => new FakeSource("s" + i));
    const outputs = [0, 1, 2, 3].map((i) => ({
      id: i,
      regl: fakeRegl,
      fbo: fakeRegl.framebuffer(),
      fbos: [fakeRegl.framebuffer(), fakeRegl.framebuffer()],
      pingPongIndex: 0,
      width: 64,
      height: 64,
      draw() {},
      tick() {},
      resize() {},
      getCurrent() { return this.fbo; },
      getTexture() { return this.fbo.color[0]; },
    }));
    const synth = {
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      render() {}, update: () => {}, afterUpdate: () => {},
      width: 64, height: 64, mouse: { x: 0, y: 0 }, stats: { fps: 0 },
    };
    const hydra = {
      synth, regl: fakeRegl,
      generator: { glslTransforms: {}, defaultUniforms: {}, setFunction() {} },
      o: outputs, s: sources, width: 64, height: 64,
      tick() { sources.forEach((s) => s.tick()); },
    };
    const { tickFrame } = hardenHydraRuntime(hydra, synth);

    // 1. Reparented HTMLCanvasElement with a Symbol.toStringTag TOCTOU getter that attempts to
    //    attach NDArray { data, shape, stride, offset } onto itself must be rejected BEFORE the
    //    getter ever runs.
    const c = new FakeHTMLCanvasElement(16, 16);
    let tagGetterRan = 0;
    const spoofProto = Object.create(FakeHTMLCanvasElement.prototype);
    Object.defineProperty(spoofProto, Symbol.toStringTag, {
      get() {
        tagGetterRan++;
        Object.defineProperties(this, {
          data: { value: new Uint8Array(4), configurable: true },
          shape: { value: [8192, 8192, 4], configurable: true },
          stride: { value: [0, 0, 0], configurable: true },
          offset: { value: 0, configurable: true },
        });
        return "HTMLCanvasElement";
      },
    });
    Object.setPrototypeOf(c, spoofProto);

    texCalls = 0;
    assert.throws(() => synth.s0.init({ src: c }), TypeError);
    assert.equal(tagGetterRan, 0, "prototype Symbol.toStringTag TOCTOU getter must never run");
    assert.equal(texCalls, 0, "regl.texture must never be called for reparented canvas");

    // 2. Reparented canvas with inherited regl option getters (copy/format) must also be rejected
    //    on s0.src assignment and s0.tick().
    const c2 = new FakeHTMLCanvasElement(16, 16);
    const optProto = Object.create(FakeHTMLCanvasElement.prototype);
    Object.defineProperty(optProto, "copy", { get() { return true; } });
    Object.setPrototypeOf(c2, optProto);
    assert.throws(() => { synth.s0.src = c2; }, TypeError);

    // 3. Genuine un-reparented HTMLCanvasElement succeeds cleanly on init() and tick().
    const genuine = new FakeHTMLCanvasElement(32, 32);
    texCalls = 0;
    subimageCalls = 0;
    synth.s0.init({ src: genuine, dynamic: true });
    assert.equal(texCalls, 1, "genuine HTMLCanvasElement must upload via regl.texture");
    tickFrame(16);
    assert.equal(subimageCalls, 1, "genuine HTMLCanvasElement must subimage on tick()");

    // 4. Genuine canvas with own offset/radius expando must be rejected.
    const withOffset = new FakeHTMLCanvasElement(16, 16);
    withOffset.offset = 0;
    assert.throws(() => synth.s0.init({ src: withOffset }), TypeError);
    const withRadius = new FakeHTMLCanvasElement(16, 16);
    withRadius.radius = 4096;
    assert.throws(() => synth.s0.init({ src: withRadius }), TypeError);

    console.log("HYDRA_PASS70_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 70 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS70_OK/);
});

test("Pass 71: Hydra runFrameLoop error catch delegates to fault-isolated cleanupSketchState()", () => {
  const src = readFileSync(join(ROOT, "hydra/main.ts"), "utf8");
  const loopMatch = src.match(/const runFrameLoop =[\s\S]*?catch \(err\) \{([\s\S]*?)if \(activeEvalId !== null\)/);
  assert.ok(loopMatch, "runFrameLoop catch block must exist in hydra/main.ts");
  assert.match(loopMatch[1], /cleanupSketchState\(\);/, "runFrameLoop catch must call cleanupSketchState()");
  assert.doesNotMatch(loopMatch[1], /clearSketchTimers\(\);/, "runFrameLoop catch must not invoke bare teardown steps");
});

test("Pass 72: Hydra bounds dynamic TypedArray/ImageData 60 Hz source.tick() uploads and reuses staging buffers", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(pathToFileURL(join(ROOT, "hydra/hardening.ts")).href)};
    import Output from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href)};
    import HydraSource from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href)};
    import GeneratorFactory from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href)};

    const uploadedBufs = [];
    let subimageCalls = 0;
    const fakeRegl = Object.assign(() => () => {}, {
      buffer: () => Object.assign(() => {}, { destroy() {}, subdata() {} }),
      texture: () => Object.assign(() => {}, {
        destroy() {},
        subimage(src) { subimageCalls++; if (src && src.buffer) uploadedBufs.push(src.buffer); },
        resize() {},
        width: 64,
        height: 64,
      }),
      framebuffer: (opts) => Object.assign(() => {}, { color: [opts.color], destroy() {}, use() {}, resize() {} }),
      prop: (k) => ({ __prop: k }),
      clear() {},
      frame() { return { cancel() {} }; },
      destroy() {},
      on() {},
    });
    const fakeCanvas = { width: 64, height: 64 };
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, width: 64, height: 64, label: "o" + i }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const hydraObj = { canvas: fakeCanvas, o: outputs, s: sources, regl: fakeRegl, _render() {}, hush() {}, tick() { sources.forEach((s) => s.tick()); } };
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render() {}, hush() {}, update: () => {}, afterUpdate: () => {},
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: outputs[0].uniforms,
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    hydraObj.generator = gen;
    hydraObj.synth = synth;
    synth.setFunction = gen.setFunction.bind(gen);
    const { tickFrame } = hardenHydraRuntime(hydraObj, synth);

    // 1. TypedArray source.init() without explicit dynamic defaults to dynamic = false so 60 Hz tick() does not re-upload 16 MiB/frame.
    const bigBuf = new Uint8Array(16 * 1024 * 1024);
    synth.s0.init({ src: bigBuf }, { width: 2048, height: 2048 });
    assert.equal(synth.s0.dynamic, false, "TypedArray source.init() must default dynamic to false");
    subimageCalls = 0;
    tickFrame(16);
    assert.equal(subimageCalls, 0, "static TypedArray source must not re-upload on tick()");

    // 2. Opting into dynamic: true for an oversized (>4 MiB) TypedArray must throw RangeError on init() and on .dynamic = true.
    assert.throws(() => { synth.s0.dynamic = true; }, RangeError, "enabling dynamic on 16 MiB TypedArray must throw");
    assert.throws(
      () => synth.s1.init({ src: new Uint8Array(5 * 1024 * 1024), dynamic: true }, { width: 1024, height: 1024 }),
      RangeError,
      "dynamic TypedArray > 4 MiB must be rejected",
    );

    // 3. Aggregate dynamic TypedArray bytes across s0..s3 must stay <= 8 MiB.
    const med = new Uint8Array(3 * 1024 * 1024);
    synth.s0.init({ src: med, dynamic: true }, { width: 512, height: 512 });
    synth.s1.init({ src: med, dynamic: true }, { width: 512, height: 512 });
    assert.throws(
      () => synth.s2.init({ src: med, dynamic: true }, { width: 512, height: 512 }),
      RangeError,
      "3 x 3 MiB dynamic TypedArrays (9 MiB > 8 MiB) must be rejected",
    );

    // 4. Small dynamic TypedArray ticks cleanly and reuses its private staging ArrayBuffer across ticks.
    synth.s1.clear();
    const small = new Uint8Array(64 * 1024);
    synth.s0.init({ src: small, dynamic: true }, { width: 128, height: 128 });
    uploadedBufs.length = 0;
    tickFrame(16);
    tickFrame(16);
    assert.equal(uploadedBufs.length, 2);
    assert.equal(uploadedBufs[0], uploadedBufs[1], "source.tick() must reuse its staging ArrayBuffer across frames");
    assert.notEqual(uploadedBufs[0], small.buffer, "staging buffer must remain isolated from user buffer");

    // 5. Explicit prior s3.dynamic = true opt-in is preserved when s3.init({ src: small }) omits dynamic.
    synth.s3.dynamic = true;
    synth.s3.init({ src: small }, { width: 128, height: 128 });
    assert.equal(synth.s3.dynamic, true, "explicit prior source.dynamic = true must be preserved on raw init()");
    subimageCalls = 0;
    tickFrame(16);
    assert.ok(subimageCalls >= 1, "explicitly opted-in dynamic TypedArray source must re-upload on tick()");

    console.log("HYDRA_PASS72_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 72 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS72_OK/);
});

test("Pass 73: Hydra bounds dynamic canvas/media sources across init/initCanvas/src/dynamic/tick and blocks mipmaps on dynamic textures", () => {
  const hydraHardeningUrl = pathToFileURL(resolve(ROOT, "hydra/hardening.ts")).href;
  const hydraSourceUrl = pathToFileURL(resolve(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href;
  const outputUrl = pathToFileURL(resolve(ROOT, "node_modules/hydra-synth/src/output.js")).href;
  const genFactoryUrl = pathToFileURL(resolve(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href;
  const script = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(hydraHardeningUrl)};
    import HydraSource from ${JSON.stringify(hydraSourceUrl)};
    import Output from ${JSON.stringify(outputUrl)};
    import GeneratorFactory from ${JSON.stringify(genFactoryUrl)};

    const resizeCalls = [];
    let subimageCalls = 0;
    const fakeRegl = Object.assign(() => () => {}, {
      buffer: () => Object.assign(() => {}, { destroy() {}, subdata() {} }),
      texture: () => Object.assign(() => {}, {
        destroy() {},
        subimage() { subimageCalls++; },
        resize(w, h) { resizeCalls.push([w, h]); },
        width: 64,
        height: 64,
      }),
      framebuffer: (opts) => Object.assign(() => {}, { color: [opts.color], destroy() {}, use() {}, resize() {} }),
      prop: (k) => ({ __prop: k }),
      clear() {},
      frame() { return { cancel() {} }; },
      destroy() {},
      on() {},
    });
    const fakeCanvas = { width: 64, height: 64 };
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, width: 64, height: 64, label: "o" + i }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const hydraObj = { canvas: fakeCanvas, o: outputs, s: sources, regl: fakeRegl, _render() {}, hush() {}, tick() { sources.forEach((s) => s.tick()); } };
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render() {}, hush() {}, update: () => {}, afterUpdate: () => {},
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: outputs[0].uniforms,
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    hydraObj.generator = gen;
    hydraObj.synth = synth;
    synth.setFunction = gen.setFunction.bind(gen);
    const { resetSketch, tickFrame } = hardenHydraRuntime(hydraObj, synth);

    // 1. Oversized dynamic canvas (>4 MiB, e.g. 2048x2048 = 16 MiB) rejected on init(), initCanvas(), and dynamic=true,
    //    while static dynamic:false canvas of 2048x2048 remains allowed.
    const bigCanvas = { width: 2048, height: 2048 };
    assert.throws(
      () => synth.s0.init({ src: bigCanvas, dynamic: true }),
      /dynamic source exceeds maximum per-frame upload limit/i,
    );
    assert.throws(
      () => synth.s0.init({ src: bigCanvas }),
      /dynamic source exceeds maximum per-frame upload limit/i,
      "canvas defaults to dynamic:true so 2048x2048 must be rejected unless dynamic:false",
    );
    assert.throws(
      () => synth.s0.initCanvas(4096, 4096),
      /dynamic source exceeds maximum per-frame upload limit/i,
      "initCanvas(4096, 4096) must be rejected before creating backing canvas",
    );
    synth.s0.init({ src: bigCanvas, dynamic: false });
    assert.equal(synth.s0.dynamic, false);
    assert.throws(() => { synth.s0.dynamic = true; }, /dynamic source exceeds maximum per-frame upload limit/i);
    // Even after setting dynamic = false, initCanvas() unconditionally sets dynamic = true in HydraSource,
    // so initCanvas(4096, 4096) must still reject upfront before creating a 64 MiB backing canvas/texture.
    assert.throws(
      () => synth.s0.initCanvas(4096, 4096),
      /dynamic source exceeds maximum per-frame upload limit/i,
      "initCanvas(4096, 4096) must reject upfront even when prior source.dynamic is false",
    );

    // 2. Aggregate dynamic canvas bytes across s0..s3 must stay <= 8 MiB (2 x 1024x1024 = 8 MiB ok, 3rd rejected).
    resetSketch();
    const medCanvas1 = { width: 1024, height: 1024 };
    const medCanvas2 = { width: 1024, height: 1024 };
    const medCanvas3 = { width: 512, height: 512 };
    synth.s0.init({ src: medCanvas1, dynamic: true });
    synth.s1.init({ src: medCanvas2, dynamic: true });
    assert.throws(
      () => synth.s2.init({ src: medCanvas3, dynamic: true }),
      /aggregate dynamic sources exceed per-frame upload limit/i,
    );

    // 3. Resizing a dynamic canvas past 4 MiB before tick() must throw BEFORE tex.resize() runs.
    resetSketch();
    const growCanvas = { width: 64, height: 64 };
    synth.s0.init({ src: growCanvas, dynamic: true });
    growCanvas.width = 4096;
    growCanvas.height = 4096;
    resizeCalls.length = 0;
    subimageCalls = 0;
    assert.throws(() => tickFrame(16), /dynamic source exceeds maximum per-frame upload limit/i);
    assert.equal(resizeCalls.length, 0, "tick() must reject oversized resized canvas BEFORE tex.resize()");
    assert.equal(subimageCalls, 0, "tick() must not call tex.subimage() for oversized resized canvas");

    // 4. Mipmap minification is rejected on dynamic sources both in init() and when toggling dynamic = true.
    resetSketch();
    const smallCanvas = { width: 256, height: 256 };
    assert.throws(
      () => synth.s0.init({ src: smallCanvas, dynamic: true }, { min: "mipmap" }),
      /mipmap/i,
      "dynamic mipmap texture in init() must be rejected",
    );
    synth.s0.init({ src: smallCanvas, dynamic: false }, { min: "linear mipmap linear" });
    assert.throws(
      () => { synth.s0.dynamic = true; },
      /mipmap/i,
      "toggling dynamic = true on mipmap texture must be rejected",
    );

    console.log("HYDRA_PASS73_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 73 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS73_OK/);
});

test("Pass 74: Hydra gates o0/s0.tick() behind host tickFrame(), caps static source.init()/initCanvas() upload churn, and bounds output.resize()/setResolution()", () => {
  const hydraHardeningUrl = pathToFileURL(resolve(ROOT, "hydra/hardening.ts")).href;
  const hydraSourceUrl = pathToFileURL(resolve(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href;
  const outputUrl = pathToFileURL(resolve(ROOT, "node_modules/hydra-synth/src/output.js")).href;
  const genFactoryUrl = pathToFileURL(resolve(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href;
  const script = `
    import assert from "node:assert/strict";
    import {
      hardenHydraRuntime,
      MAX_HYDRA_SOURCE_INIT_CALLS_PER_SKETCH,
      MAX_HYDRA_OUTPUT_RESIZE_CALLS_PER_SKETCH,
    } from ${JSON.stringify(hydraHardeningUrl)};
    import HydraSource from ${JSON.stringify(hydraSourceUrl)};
    import Output from ${JSON.stringify(outputUrl)};
    import GeneratorFactory from ${JSON.stringify(genFactoryUrl)};

    let texCreates = 0;
    let subimages = 0;
    let fboResizes = 0;
    const fakeRegl = Object.assign(() => () => {}, {
      buffer: () => Object.assign(() => {}, { destroy() {}, subdata() {} }),
      texture: (opts) => {
        texCreates++;
        return Object.assign(() => {}, {
          destroy() {},
          subimage() { subimages++; },
          resize() {},
          width: opts?.width ?? 64,
          height: opts?.height ?? 64,
        });
      },
      framebuffer: (opts) => Object.assign(() => {}, {
        color: [opts.color],
        destroy() {},
        use() {},
        resize() { fboResizes++; },
      }),
      prop: (k) => ({ __prop: k }),
      clear() {},
      frame() { return { cancel() {} }; },
      destroy() {},
      on() {},
    });
    const fakeCanvas = { width: 64, height: 64 };
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, width: 64, height: 64, label: "o" + i }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const synth = {
      o: outputs, s: sources,
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      render() {}, hush() {}, update: () => {}, afterUpdate: () => {},
    };
    const hydraObj = {
      canvas: fakeCanvas, o: outputs, s: sources, regl: fakeRegl, _render() {}, hush() {},
      tick() {
        synth.update();
        for (const s of sources) s.tick();
        for (const o of outputs) o.tick({ time: 1, resolution: [64, 64] });
      },
    };
    const gen = new GeneratorFactory({
      defaultOutput: outputs[0],
      defaultUniforms: outputs[0].uniforms,
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    hydraObj.generator = gen;
    hydraObj.synth = synth;
    synth.setFunction = gen.setFunction.bind(gen);
    const { resetSketch, tickFrame, needsFrameReset, runHostResize } = hardenHydraRuntime(hydraObj, synth);

    // 1. Direct untrusted o0.tick() and s0.tick() calls must throw while host tickFrame() succeeds.
    assert.throws(() => synth.o0.tick({ time: 1, resolution: [64, 64] }), /cannot be called directly/);
    assert.throws(() => synth.s0.tick(), /cannot be called directly/);
    synth.s0.init({ src: new Uint8Array(64), dynamic: true }, { width: 4, height: 4 });
    subimages = 0;
    tickFrame(16);
    assert.equal(subimages, 1, "host tickFrame() must still tick dynamic sources");

    // 2. Per-frame callbacks inside tickFrame() cannot call s0.init(), s0.initCanvas(), s0.clear(), or o0.resize().
    const callbackErrors = [];
    synth.update = () => {
      for (const fn of [
        () => synth.s0.init({ src: new Uint8Array(64), dynamic: false }, { width: 4, height: 4 }),
        () => synth.s0.initCanvas(16, 16),
        () => synth.s0.clear(),
        () => synth.o0.resize(64, 64),
      ]) {
        try {
          fn();
          callbackErrors.push("UNBLOCKED");
        } catch (err) {
          callbackErrors.push(err instanceof RangeError ? "BLOCKED" : String(err));
        }
      }
    };
    tickFrame(16);
    assert.deepEqual(callbackErrors, ["BLOCKED", "BLOCKED", "BLOCKED", "BLOCKED"]);
    synth.update = () => {};

    // 3. Static source.init({ dynamic: false }, { min: "mipmap" }) enforces cumulative upload byte cap
    //    (128 MiB/sketch) and call-count cap (32/sketch), and triggers needsFrameReset() across sketches.
    resetSketch();
    const bigStatic = new Uint8Array(48 * 1024 * 1024);
    texCreates = 0;
    // With mipmap (4/3x), each 48 MiB init bills 64 MiB -> 2 calls = 128 MiB ok, 3rd call exceeds 128 MiB/sketch.
    synth.s0.init({ src: bigStatic, dynamic: false }, { width: 4096, height: 3072, min: "mipmap" });
    synth.s0.init({ src: bigStatic, dynamic: false }, { width: 4096, height: 3072, min: "mipmap" });
    assert.throws(
      () => synth.s0.init({ src: bigStatic, dynamic: false }, { width: 4096, height: 3072, min: "mipmap" }),
      /cumulative source upload bytes/i,
    );
    assert.equal(texCreates, 2, "rejected static init must not allocate WebGL texture");

    // Per-sketch call count cap (32) and resetSketch() restoration.
    resetSketch();
    const tiny = new Uint8Array(16);
    for (let i = 0; i < MAX_HYDRA_SOURCE_INIT_CALLS_PER_SKETCH; i++) {
      synth.s0.init({ src: tiny, dynamic: false }, { width: 2, height: 2 });
    }
    assert.throws(
      () => synth.s0.init({ src: tiny, dynamic: false }, { width: 2, height: 2 }),
      /source texture initializations/i,
    );

    // Exhausting cumulative 512 MiB frame upload bytes throws and sets needsFrameReset().
    let hitCumulativeBytes = false;
    for (let round = 0; round < 4 && !hitCumulativeBytes; round++) {
      resetSketch();
      for (let k = 0; k < 2; k++) {
        try {
          synth.s0.init({ src: bigStatic, dynamic: false }, { width: 4096, height: 3072, min: "mipmap" });
        } catch (err) {
          assert.match(String(err), /resetting visuals frame/i);
          hitCumulativeBytes = true;
          break;
        }
      }
    }
    assert.equal(hitCumulativeBytes, true, "repeated static uploads across sketches must hit cumulative 512 MiB frame cap");
    assert.equal(needsFrameReset(), true, "exhausting cumulative source upload byte budget must require frame reset");

    // 4. Untrusted o0.resize() and s0.resize() both enforce MAX_HYDRA_OUTPUT_RESIZE_CALLS_PER_SKETCH,
    //    while host runHostResize() bypasses it.
    resetSketch();
    for (let i = 0; i < MAX_HYDRA_OUTPUT_RESIZE_CALLS_PER_SKETCH; i++) {
      synth.o0.resize(64, 64);
    }
    assert.throws(() => synth.o0.resize(64, 64), /framebuffer resize operations/i);
    const beforeHost = fboResizes;
    runHostResize(() => synth.o0.resize(128, 128));
    assert.ok(fboResizes > beforeHost, "host runHostResize() must bypass untrusted per-sketch resize cap");

    resetSketch();
    for (let i = 0; i < MAX_HYDRA_OUTPUT_RESIZE_CALLS_PER_SKETCH; i++) {
      synth.s0.resize(64, 64);
    }
    assert.throws(() => synth.s0.resize(64, 64), /framebuffer resize operations/i);
    assert.doesNotThrow(() => runHostResize(() => synth.s0.resize(128, 128)), "host runHostResize() must exempt source.resize()");

    console.log("HYDRA_PASS74_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 74 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS74_OK/);

  // Verify hydra/main.ts defers locking source.resize so hardenHydraRuntime() wraps & accounts s0..s3.resize().
  const hydraMainSrc = read("hydra/main.ts");
  assert.match(hydraMainSrc, /capResize\(synth\[`s\$\{i\}`\] as object \| undefined, true\)/);
  assert.match(hydraMainSrc, /for \(const targets of \[hydraRec\.s, synth\.s\]\) \{\s*if \(_isArray\(targets\)\) targets\.forEach\(\(t\) => capResize\(t as object, true\)\);/);
});

test("Pass 75: Hydra propagates per-frame sandbox violations out of tickFrame(), keeps source.init() atomic on mkTex() failure, and gates source.regl.clear()", () => {
  const hardeningUrl = pathToFileURL(resolve(ROOT, "hydra", "hardening.ts")).href;
  const hydraSynthUrl = pathToFileURL(resolve(ROOT, "node_modules/hydra-synth/src/hydra-synth.js")).href;
  const hydraSourceUrl = pathToFileURL(resolve(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href;
  const outputUrl = pathToFileURL(resolve(ROOT, "node_modules/hydra-synth/src/output.js")).href;
  const genFactoryUrl = pathToFileURL(resolve(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href;
  const script = `
    import assert from "node:assert/strict";
    globalThis.window = { addEventListener() {}, removeEventListener() {} };
    class HTMLCanvasElement {
      constructor(w = 512, h = 512) { this._w = w; this._h = h; }
      get width() { return this._w; }
      set width(v) { this._w = v; }
      get height() { return this._h; }
      set height(v) { this._h = v; }
      get [Symbol.toStringTag]() { return "HTMLCanvasElement"; }
    }
    globalThis.HTMLCanvasElement = HTMLCanvasElement;
    const { default: HydraRenderer } = await import(${JSON.stringify(hydraSynthUrl)});
    const { default: HydraSource } = await import(${JSON.stringify(hydraSourceUrl)});
    const { default: Output } = await import(${JSON.stringify(outputUrl)});
    const { default: GeneratorFactory } = await import(${JSON.stringify(genFactoryUrl)});
    const { hardenHydraRuntime } = await import(${JSON.stringify(hardeningUrl)});

    let failNextTex = false;
    let failNextSubimage = false;
    let clearCalls = 0;
    const makeTex = (opts = {}) => {
      if (failNextTex) {
        failNextTex = false;
        throw new Error("simulated regl invalid format");
      }
      const tex = Object.assign(() => {}, {
        width: opts.width ?? 512,
        height: opts.height ?? 512,
        subimage() {
          if (failNextSubimage) {
            failNextSubimage = false;
            throw new Error("ordinary WebGL texture upload error");
          }
        },
        resize(w, h) { this.width = w; this.height = h; },
        destroy() {},
      });
      return tex;
    };
    const regl = Object.assign(
      (cfg) => (props) => {
        if (cfg && cfg.uniforms) {
          for (const v of Object.values(cfg.uniforms)) {
            if (typeof v === "function") v({}, props);
          }
        }
      },
      {
        texture: makeTex,
        framebuffer: (opts) => ({
          color: [makeTex(opts)],
          resize() {},
          destroy() {},
        }),
        buffer: () => ({ subdata() {}, destroy() {} }),
        prop: (k) => ({ __prop: k }),
        clear() { clearCalls++; },
      },
    );
    const canvas = new HTMLCanvasElement(512, 512);
    const s = [0, 1, 2, 3].map(() => new HydraSource({ regl, width: 512, height: 512 }));
    const o = [0, 1, 2, 3].map((_, i) => new Output({ regl, width: 512, height: 512, id: i }));
    const synth = {
      time: 0,
      speed: 1,
      bpm: 30,
      fps: undefined,
      width: 512,
      height: 512,
      mouse: { x: 0, y: 0 },
      stats: { fps: 0 },
      a: { tick() {} },
      s,
      o,
      s0: s[0], s1: s[1], s2: s[2], s3: s[3],
      o0: o[0], o1: o[1], o2: o[2], o3: o[3],
      render() {},
      hush() {},
      screencap() {},
      loadScript() {},
      tick() {},
    };
    const generator = new GeneratorFactory({
      defaultOutput: o[0],
      defaultUniforms: o[0].uniforms,
      changeListener: ({ type, method, synth: g }) => { if (type === "add") synth[method] = g.generators[method]; },
    });
    synth.setFunction = generator.setFunction.bind(generator);
    const hydra = Object.create(HydraRenderer.prototype);
    hydra.regl = regl;
    hydra.canvas = canvas;
    hydra.sandbox = { tick() {}, set() {} };
    hydra.detectAudio = false;
    hydra.synth = synth;
    hydra.s = s;
    hydra.o = o;
    hydra.output = o[0];
    hydra.isRenderingAll = false;
    hydra.timeSinceLastUpdate = 0;
    hydra.saveFrame = false;
    hydra.renderFbo = () => {};
    hydra.renderAll = () => {};
    hydra.generator = generator;

    const { resetSketch, tickFrame } = hardenHydraRuntime(hydra, synth);

    // 1. Direct s0.regl.clear() is blocked outside hostOutputResourceDepth.
    assert.throws(() => synth.s0.regl.clear({ color: [0, 0, 0, 1] }), /cannot be called directly/i);
    assert.equal(clearCalls, 0, "blocked s0.regl.clear() must not invoke underlying regl.clear");

    // 2. Non-atomic s0.init() fix: a failed mkTex() must NOT flip dynamic=true, replace src, or clear sourceHasMipmapSet.
    const c1 = new HTMLCanvasElement(512, 512);
    const c2 = new HTMLCanvasElement(256, 256);
    synth.s0.init({ src: c1, dynamic: false }, { min: "linear mipmap linear" });
    assert.equal(synth.s0.dynamic, false);
    assert.equal(synth.s0.src, c1);
    failNextTex = true;
    assert.throws(() => synth.s0.init({ src: c2, dynamic: true }, { format: "invalid" }), /simulated regl invalid format/i);
    assert.equal(synth.s0.dynamic, false, "failed s0.init() must keep previous dynamic=false");
    assert.equal(synth.s0.src, c1, "failed s0.init() must keep previous src");
    assert.throws(
      () => { synth.s0.dynamic = true; },
      /mipmap/i,
      "failed s0.init() must preserve sourceHasMipmapSet so dynamic=true remains rejected",
    );

    // 3. Per-frame sandbox violations inside real HydraRenderer.prototype.tick() MUST escape
    //    HydraRenderer.tick()'s & format-arguments.js's internal try/catch blocks and throw from tickFrame().
    resetSketch();
    const origWarn = console.warn;
    const origLog = console.log;
    console.warn = () => {};
    console.log = () => {};
    try {
      // 3a. Dynamic uniform callback calling .out() inside tickFrame()
      synth.osc(() => {
        synth.osc().out(synth.o0);
        return 1;
      }).out(synth.o0);
      assert.throws(() => tickFrame(16), /cannot be called inside per-frame render callbacks/i);

      // 3b. synth.update calling s0.init() inside tickFrame()
      resetSketch();
      synth.update = () => {
        synth.s0.init({ src: c1, dynamic: false });
      };
      assert.throws(() => tickFrame(16), /cannot be called inside per-frame render callbacks/i);

      // 3c. Ordinary tex.subimage() error inside s0.tick() stays contained by HydraRenderer.tick(),
      //     whereas a dynamic canvas resized > 4 MiB triggers a sandbox violation escaping tickFrame().
      resetSketch();
      const dynCanvas = new HTMLCanvasElement(512, 512);
      synth.s0.init({ src: dynCanvas, dynamic: true });
      failNextSubimage = true;
      assert.doesNotThrow(
        () => tickFrame(16),
        "ordinary tex.subimage() errors must stay contained by HydraRenderer.tick() instead of tearing down sketch",
      );
      dynCanvas.width = 2048;
      dynCanvas.height = 2048;
      assert.throws(() => tickFrame(16), /exceeds maximum per-frame upload limit/i);
    } finally {
      console.warn = origWarn;
      console.log = origLog;
    }

    console.log("HYDRA_PASS75_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 75 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS75_OK/);
});

test("Pass 76: Hydra seals generator.sourceClass getter, regl DynamicVariable constructor/uniform functions, and hydra/main window/canvas accessors", () => {
  const script = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(pathToFileURL(join(ROOT, "hydra/hardening.ts")).href)};

    class FakeDynamicVariable {
      constructor(type, data) {
        this.type = type;
        this.data = data;
      }
      helper() { return this.data; }
    }
    class FakeSourceClass {}
    const dynTime = new FakeDynamicVariable("prop", "time");
    const fnUniform = () => 1;
    const o0 = { draw() {}, render() {}, tick() {}, resize() {}, uniforms: { time: dynTime, fn: fnUniform } };
    const generator = {
      glslTransforms: {},
      generators: {},
      sourceClass: FakeSourceClass,
      defaultUniforms: { time: dynTime, fn: fnUniform },
      setFunction() {},
      _addMethod() {},
    };
    const synth = {
      o0,
      o1: { draw() {}, uniforms: {} },
      o2: { draw() {}, uniforms: {} },
      o3: { draw() {}, uniforms: {} },
      s0: {}, s1: {}, s2: {}, s3: {},
      o: [o0], s: [],
      setFunction() {},
      render() {},
      hush() {},
      mouse: { x: 0, y: 0 },
      stats: { fps: 60 },
    };
    const hydra = { synth, generator, o: [o0], s: [] };
    hardenHydraRuntime(hydra, synth);

    for (const prop of ["glslTransforms", "generators", "sourceClass"]) {
      const getter = Object.getOwnPropertyDescriptor(generator, prop)?.get;
      assert.equal(typeof getter, "function", "generator." + prop + " must have a getter");
      assert.equal(Object.isExtensible(getter), false, "generator." + prop + " getter must be sealed");
    }
    const dynProto = Object.getPrototypeOf(o0.uniforms.time);
    assert.equal(Object.isExtensible(dynProto.constructor), false, "DynamicVariable constructor must be sealed");
    assert.equal(Object.isExtensible(dynProto.helper), false, "DynamicVariable prototype methods must be sealed");
    assert.equal(Object.isExtensible(fnUniform), false, "function-valued default uniforms must be sealed");
    console.log("HYDRA_PASS76_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Hydra Pass 76 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS76_OK/);

  const hydraMainSrc = readFileSync(join(ROOT, "hydra/main.ts"), "utf8");
  assert.match(hydraMainSrc, /sealFunctionObject\(parentGet\)/);
  assert.match(hydraMainSrc, /sealFunctionObject\(innerWidthGet\)/);
  assert.match(hydraMainSrc, /sealFunctionObject\(innerHeightGet\)/);
  assert.match(hydraMainSrc, /sealFunctionObject\(canvasWidthGet\)/);
  assert.match(hydraMainSrc, /sealFunctionObject\(canvasWidthSet\)/);
  assert.match(hydraMainSrc, /sealFunctionObject\(canvasHeightGet\)/);
  assert.match(hydraMainSrc, /sealFunctionObject\(canvasHeightSet\)/);
});
