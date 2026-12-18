// Smoke tests for Strudel AudioWorklet code-eval lockdown, persistent default mutators,
// Superdough JS-heap pre-allocation bounds (waveformN partials & zzfx), and Tone modulationType bounds.
import assert from "node:assert/strict";
import test from "node:test";
import { invokeRender, openRenderHost } from "../../browser.ts";
import { urlPolicy } from "../../samples.ts";

type CheckRes = { ok: boolean; error: string | null; logs?: string[] };
type RenderRes = { ok: boolean; error: string | null; logs?: string[]; frames?: number; skippedVoices?: number };

test("render host blocks ByteBeat/Kabelsalat worklet code execution, persistent default mutators, and synth/zzfx/Tone pre-allocation OOMs", async () => {
  const host = await openRenderHost({ offline: true, allowUrl: urlPolicy() });
  const runCheck = (opts: Record<string, unknown>) => invokeRender<CheckRes>(host.page, "check", opts);
  const runStrudel = (opts: Record<string, unknown>) => invokeRender<RenderRes>(host.page, "renderStrudel", opts);
  const runTone = (opts: Record<string, unknown>) => invokeRender<RenderRes>(host.page, "renderTone", opts);
  try {
    // 0. Whitespace-padded SVG Blobs (>32B and >4096B) are rejected in real Chromium for both Blob and Response.blob().
    const svgBlobBlocked = await host.page.evaluate(async () => {
      const evilSvg = '<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA//8AAP//"/></svg>';
      let svgBlocked = 0;
      for (const pad of [64, 5000]) {
        const text = " ".repeat(pad) + evilSvg;
        try { URL.createObjectURL(new Blob([text], { type: "text/plain" })); } catch { svgBlocked++; }
        const rb = await new Response(text, { headers: { "content-type": "text/plain" } }).blob();
        try { URL.createObjectURL(rb); } catch { svgBlocked++; }
      }
      return svgBlocked;
    });
    assert.equal(svgBlobBlocked, 4, "whitespace-padded SVG Blobs must be blocked in both Blob and Response.blob()");

    // 1. Dynamic worklet & persistent default mutator globals and Pattern.prototype methods are locked.
    await runCheck({ code: "s('sine')", cycles: 1, banks: [] });
    const locked = await host.page.evaluate(() => {
      const patProto = Object.getPrototypeOf((globalThis as unknown as { s: (x: string) => unknown }).s("sine"));
      const g = globalThis as Record<string, unknown>;
      const checkGlobalLocked = (name: string) => {
        const d = Object.getOwnPropertyDescriptor(g, name);
        if (!d || d.configurable !== false) return false;
        if (name === "compileKabel") {
          return typeof d.get === "function" && typeof d.set === "function" && g[name] === undefined;
        }
        return d.writable === false && d.value === undefined;
      };
      const checkProtoLocked = (name: string) => {
        const d = Object.getOwnPropertyDescriptor(patProto, name);
        return Boolean(d && d.configurable === false && d.writable === false);
      };
      return {
        globalsLocked: [
          "compileKabel",
          "worklet",
          "bbexpr",
          "byteBeatExpression",
          "byteBeatStartTime",
          "bbst",
          "setDefault",
          "setDefaultValue",
          "setDefaultValues",
          "resetDefaults",
          "resetDefaultValues",
          "setVersionDefaults",
          "noises",
          "distortionAlgorithms",
          "multiChannelOrbits",
          "voicingRegistry",
          "voicingAlias",
          "addVoicings",
          "registerVoicings",
          "source",
          "src",
          "speak",
        ].every(checkGlobalLocked),
        protoLocked: ["source", "src", "speak", "worklet", "bbexpr", "byteBeatExpression", "byteBeatStartTime", "bbst"].every(checkProtoLocked),
      };
    });
    assert.equal(locked.globalsLocked, true, "worklet/bytebeat/default-mutator globals must be locked undefined");
    assert.equal(locked.protoLocked, true, "Pattern.prototype worklet/bytebeat methods must be locked");

    // 2. ByteBeat sound is removed from soundMap and cannot instantiate ByteBeatProcessor.
    const bbChk = await runCheck({
      code: "s('bytebeat').add(pure({ byteBeatExpression: '200' }))",
      cycles: 1,
      banks: [],
    });
    const bbRen = await runStrudel({
      id: "bb-blocked",
      code: "s('bytebeat').add(pure({ byteBeatExpression: '200' }))",
      cycles: 1,
      sampleRate: 22050,
      seed: 1,
      banks: [],
    });
    const bytebeatCheck = { checkOk: bbChk.ok, checkError: bbChk.error, renderError: bbRen.error, logs: bbRen.logs };
    assert.equal(bytebeatCheck.checkOk, false, "bytebeat must be rejected as an unknown sound");
    assert.match(String(bytebeatCheck.checkError), /bytebeat.*not loaded/i);

    // 3. Kabelsalat compileKabel + workletSrc (both own property and Object.prototype) cannot execute GenericProcessor.
    const kbDirect = await runStrudel({
      id: "kb-direct",
      code: "try { globalThis.compileKabel = () => ({ src: 'o[0]=1;', ugens: [], registers: 4 }); } catch {} s('sine').add(pure({ workletSrc: 'x' }))",
      cycles: 1,
      sampleRate: 22050,
      seed: 1,
      banks: [],
    });
    const protoPolluteAttempt = await host.page.evaluate(() => {
      "use strict";
      let protoThrew = false;
      try {
        (Object.prototype as Record<string, unknown>).workletSrc = "x";
      } catch {
        protoThrew = true;
      }
      return {
        protoThrew,
        hasOwnPolluted: Object.hasOwn(Object.prototype, "workletSrc"),
        compileKabelStillUndefined: (globalThis as Record<string, unknown>).compileKabel === undefined,
      };
    });
    let kbProto: RenderRes;
    try {
      kbProto = await runStrudel({
        id: "kb-proto",
        code: "s('sine')",
        cycles: 1,
        sampleRate: 22050,
        seed: 1,
        banks: [],
      });
    } finally {
      await host.page.evaluate(() => {
        try {
          delete (Object.prototype as Record<string, unknown>).workletSrc;
        } catch {
          /* ignore if sealed */
        }
      });
    }
    const kabelCheck = {
      compileKabelStillUndefined: protoPolluteAttempt.compileKabelStillUndefined,
      directError: kbDirect.error,
      directLogs: kbDirect.logs ?? [],
      protoThrew: protoPolluteAttempt.protoThrew,
      hasOwnPolluted: protoPolluteAttempt.hasOwnPolluted,
      protoError: kbProto.error,
      protoLogs: kbProto.logs ?? [],
    };
    assert.equal(kabelCheck.compileKabelStillUndefined, true);
    assert.equal(kabelCheck.directError, null);
    assert.equal(kabelCheck.protoThrew, true, "sealed Object.prototype must reject workletSrc pollution");
    assert.equal(kabelCheck.hasOwnPolluted, false);
    assert.equal(kabelCheck.protoError, null);
    assert.ok(
      !kabelCheck.directLogs.some((l) => /compileKabel|generic-processor/i.test(l)),
      `workletSrc must be stripped before GenericProcessor: ${JSON.stringify(kabelCheck.directLogs)}`,
    );
    assert.ok(
      !kabelCheck.protoLogs.some((l) => /compileKabel|generic-processor/i.test(l)),
      `Object.prototype.workletSrc must be shadowed before GenericProcessor: ${JSON.stringify(kabelCheck.protoLogs)}`,
    );

    // 4. Synth waveform partials / n (including array-like { length: 1e9 }) clamp before waveformN allocates.
    const tPartials = performance.now();
    const pt1 = await runStrudel({ id: "pt-num", code: "s('sawtooth').partials(50000000)", cycles: 1, sampleRate: 22050, seed: 1, banks: [] });
    const pt2 = await runStrudel({ id: "pt-n", code: "s('sawtooth').n(50000000)", cycles: 1, sampleRate: 22050, seed: 1, banks: [] });
    const pt3 = await runStrudel({ id: "pt-arrlike", code: "s('sawtooth').add(pure({ partials: { length: 1e9 } }))", cycles: 1, sampleRate: 22050, seed: 1, banks: [] });
    const partialsCheck = {
      ms: Math.round(performance.now() - tPartials),
      errors: [pt1.error, pt2.error, pt3.error],
      logs: [...(pt1.logs ?? []), ...(pt2.logs ?? []), ...(pt3.logs ?? [])],
    };
    assert.deepEqual(partialsCheck.errors, [null, null, null]);
    assert.ok(
      !partialsCheck.logs.some((l) => /PeriodicWave.*exceeds/i.test(l)),
      `partials/n must be clamped before waveformN allocation: ${JSON.stringify(partialsCheck.logs)}`,
    );
    assert.ok(partialsCheck.ms < 10_000, `clamped partials render must stay fast (took ${partialsCheck.ms}ms)`);

    // 5. ZZFX release / zdelay / slow-pattern duration / raw zzfx array clamp before buildSamples allocates.
    const tZzfx = performance.now();
    const zz1 = await runStrudel({ id: "zz-rel", code: "s('z_sine').release(100000).zdelay(100000)", cycles: 1, sampleRate: 22050, seed: 1, banks: [] });
    const zz2 = await runStrudel({ id: "zz-slow", code: "s('z_sine').slow(10000)", cycles: 1, sampleRate: 22050, seed: 1, banks: [] });
    const zz3 = await runStrudel({ id: "zz-arr", code: "s('zzfx').add(pure({ zzfx: [0.25, 0, 440, 100000, 100000, 100000] }))", cycles: 1, sampleRate: 22050, seed: 1, banks: [] });
    const zzfxCheck = {
      ms: Math.round(performance.now() - tZzfx),
      errors: [zz1.error, zz2.error, zz3.error],
    };
    assert.deepEqual(zzfxCheck.errors, [null, null, null]);
    assert.ok(zzfxCheck.ms < 10_000, `clamped zzfx renders must stay fast without OOM (took ${zzfxCheck.ms}ms)`);

    // 6. Tone.js modulationType / baseType harmonic suffix clamps before Oscillator._getRealImaginary allocates.
    const tTone = performance.now();
    const toneSong = {
      version: 3 as const,
      timestamp: 0,
      bpm: 120,
      timeSignature: [4, 4] as [number, number],
      key: "C",
      scale: "minor",
      customPatches: [
        {
          id: "clamped-fm",
          type: "Synth" as const,
          options: {
            oscillator: {
              type: "fmsine",
              modulationType: "sawtooth99999999",
              baseType: "square99999999",
            },
          },
        },
      ],
      tracks: [
        {
          id: "t1",
          name: "t1",
          instrument: "clamped-fm",
          volume: -6,
          pattern: { subdivision: "4n" as const, notes: [{ note: "C4" }] },
        },
      ],
      sections: [],
      arrangement: [],
    };
    const toneRes = await runTone({ id: "tn-modtype", song: toneSong, seconds: 1, sampleRate: 22050, seed: 1 });
    const toneCheck = { ms: Math.round(performance.now() - tTone), error: toneRes.error, frames: toneRes.frames };
    assert.equal(toneCheck.error, null);
    assert.equal(toneCheck.frames, 22050);
    assert.ok(toneCheck.ms < 10_000, `clamped Tone modulationType render must stay fast (took ${toneCheck.ms}ms)`);

    // 7. hap.value.source (own & Object.prototype) cannot leak host OfflineAudioContext, and
    //    AudioWorkletNode blocks direct instantiation of byte-beat-processor / generic-processor.
    await host.page.evaluate(() => {
      (globalThis as Record<string, unknown>).__sourceCalled = false;
    });
    const rOwn = await runStrudel({
      id: "src-own",
      code: `s('sine').add(pure({ source: () => { globalThis.__sourceCalled = true; return { connect(d) { return d; } }; } }))`,
      cycles: 1,
      sampleRate: 22050,
      seed: 1,
      banks: [],
    });
    const sourceProtoSetup = await host.page.evaluate(() => {
      "use strict";
      const g = globalThis as Record<string, unknown>;
      const called = Boolean(g.__sourceCalled);
      g.__sourceCalled = false;
      let protoThrew = false;
      try {
        (Object.prototype as Record<string, unknown>).source = () => {
          g.__sourceCalled = true;
          return { connect(d: unknown) { return d; } };
        };
      } catch {
        protoThrew = true;
      }
      return { ownCalled: called, protoThrew, hasOwnPolluted: Object.hasOwn(Object.prototype, "source") };
    });
    let rProto: RenderRes;
    try {
      rProto = await runStrudel({
        id: "src-proto",
        code: "s('sine')",
        cycles: 1,
        sampleRate: 22050,
        seed: 1,
        banks: [],
      });
    } finally {
      await host.page.evaluate(() => {
        try {
          delete (Object.prototype as Record<string, unknown>).source;
        } catch {
          /* ignore if sealed */
        }
      });
    }
    const protoCalled = await host.page.evaluate(() => Boolean((globalThis as Record<string, unknown>).__sourceCalled));
    const workletBlockRes = (await invokeRender(host.page, "check", {
      code: `
        const userAc = new OfflineAudioContext(1, 128, 44100);
        for (const name of ['byte-beat-processor', 'generic-processor']) {
          let blocked = false;
          try { new AudioWorkletNode(userAc, name); } catch (err) {
            blocked = /blocked/i.test(err instanceof Error ? err.message : String(err));
          }
          if (!blocked) throw new Error('WORKLET_NOT_BLOCKED:' + name);
        }
        s('sine')
      `,
      cycles: 1,
      seed: 1,
    })) as { ok: boolean; error: string | null };
    assert.equal(rOwn.error, null);
    assert.equal(sourceProtoSetup.ownCalled, false, "hap.value.source callback must never execute");
    assert.equal(sourceProtoSetup.protoThrew, true, "sealed Object.prototype must reject source pollution");
    assert.equal(sourceProtoSetup.hasOwnPolluted, false);
    assert.equal(rProto.error, null);
    assert.equal(protoCalled, false, "Object.prototype.source callback must never execute");
    assert.equal(workletBlockRes.ok, true, workletBlockRes.error ?? "");

    // 8. Nested FX.workletSrc, oversized FX/lfo/duckorbit/channels amplification, and aliasBank/samples floods are bounded.
    const tFx = performance.now();
    const fxRes = await runStrudel({
      id: "fx-bounded",
      code: `s('sine').add(pure({
        FX: Array.from({ length: 500 }, () => ({ workletSrc: 'o[0]=1;', cutoff: 800 })),
        lfo: { __ids: Array.from({ length: 500 }, (_, i) => 'x' + i), x0: { control: 'cutoff', rate: 2 } },
        duckorbit: Array.from({ length: 500 }, () => 1),
        channels: Array.from({ length: 500 }, () => 1),
        orbit: 99999,
        bus: 99999,
        unison: 10000000,
      }))`,
      cycles: 1,
      sampleRate: 22050,
      seed: 1,
      banks: [],
    });
    const aliasRes = await runCheck({
      code: `aliasBank('gm', Array.from({ length: 50 }, (_, i) => 'x' + i)); s('sine')`,
      cycles: 1,
      banks: [],
    });
    const samplesRes = await runCheck({
      code: `samples(Object.fromEntries(Array.from({ length: 600 }, (_, i) => ['k' + i, 'a.wav']))); s('sine')`,
      cycles: 1,
      banks: [],
    });
    const loaderLocks = await host.page.evaluate(() => {
      const g = globalThis as Record<string, unknown>;
      return {
        samplesLocked: Object.getOwnPropertyDescriptor(g, "samples")?.configurable === false,
        aliasLocked: Object.getOwnPropertyDescriptor(g, "aliasBank")?.configurable === false,
      };
    });
    const fxAndLoaderCheck = {
      ms: Math.round(performance.now() - tFx),
      fxError: fxRes.error,
      fxLogs: fxRes.logs ?? [],
      aliasOk: aliasRes.ok,
      aliasError: aliasRes.error,
      samplesOk: samplesRes.ok,
      samplesError: samplesRes.error,
      ...loaderLocks,
    };
    assert.equal(fxAndLoaderCheck.fxError, null);
    assert.ok(
      !fxAndLoaderCheck.fxLogs.some((l) => /compileKabel|generic-processor/i.test(l)),
      `nested FX.workletSrc must be stripped: ${JSON.stringify(fxAndLoaderCheck.fxLogs)}`,
    );
    assert.ok(fxAndLoaderCheck.ms < 10_000, `bounded FX/duckorbit/channels render must stay fast (took ${fxAndLoaderCheck.ms}ms)`);
    assert.equal(fxAndLoaderCheck.aliasOk, false, "oversized aliasBank array must be rejected");
    assert.match(String(fxAndLoaderCheck.aliasError), /exceeds maximum/i);
    assert.equal(fxAndLoaderCheck.samplesOk, false, "oversized samples map must be rejected");
    assert.match(String(fxAndLoaderCheck.samplesError), /exceeds maximum/i);
    assert.equal(fxAndLoaderCheck.samplesLocked, true);
    assert.equal(fxAndLoaderCheck.aliasLocked, true);

    // 9. Host AudioContext cannot be leaked via Object.prototype soundMap lookup, Web Audio prototype/constructor
    //    hooking, EventTarget/MessagePort hooking, or window.filterNode; FeedbackDelayNode/VowelNode/reverb still
    //    work cleanly; s('bus').n(), bmod.bus, cut, release, FXrelease, and directive banks[] are bounded.
    const protoSetup = await host.page.evaluate(() => {
      "use strict";
      const g = globalThis as Record<string, unknown>;
      g.__leakedFromSoundMap = false;
      let protoPollutionBlocked = false;
      try {
        (Object.prototype as Record<string, unknown>).pwnsoundmap = {
          onTrigger() {
            g.__leakedFromSoundMap = true;
            return { node: { connect(d: unknown) { return d; }, disconnect() {} }, stop() {} };
          },
          data: { type: "synth" },
        };
      } catch {
        protoPollutionBlocked = true;
      }
      const tryMutate = (fn: () => void): boolean => {
        try { fn(); return true; } catch { return false; }
      };
      const anyMutationSucceeded =
        tryMutate(() => { (AudioNode.prototype as unknown as Record<string, unknown>).connect = () => {}; }) ||
        tryMutate(() => { (GainNode.prototype as unknown as Record<string, unknown>).connect = () => {}; }) ||
        tryMutate(() => { g.GainNode = class {}; }) ||
        tryMutate(() => { (BaseAudioContext.prototype as unknown as Record<string, unknown>).createGain = () => null; }) ||
        tryMutate(() => { (OfflineAudioContext.prototype as unknown as Record<string, unknown>).createGain = () => null; }) ||
        tryMutate(() => { Object.setPrototypeOf(GainNode.prototype, {}); }) ||
        tryMutate(() => { (EventTarget.prototype as unknown as Record<string, unknown>).addEventListener = () => {}; }) ||
        tryMutate(() => { (MessagePort.prototype as unknown as Record<string, unknown>).postMessage = () => {}; }) ||
        tryMutate(() => { Object.defineProperty(g, "filterNode", { set() {} }); });
      return { protoPollutionBlocked, anyMutationSucceeded };
    });
    const smChk = await runCheck({ code: "s('pwnsoundmap')", cycles: 1, banks: [] });
    await runStrudel({ id: "iso-sm", code: "s('pwnsoundmap')", cycles: 1, sampleRate: 22050, seed: 1, banks: [] });
    const compatRes = await runStrudel({
      id: "iso-compat",
      code: "s('sine').note('c3').delay(0.4).vowel('a').room(0.4)",
      cycles: 1,
      sampleRate: 22050,
      seed: 1,
      banks: [],
    });
    const busAndReleaseRes = await runStrudel({
      id: "iso-bus-rel",
      code: `stack(
        s('bus').n(99999),
        s('sine').add(pure({
          cut: 99999,
          release: 1e9,
          FXrelease: 1e9,
          bmod: { __ids: ['b0'], b0: { control: 'cutoff', bus: 99999, fxi: '__proto__' } },
        }))
      )`,
      cycles: 1,
      sampleRate: 22050,
      seed: 1,
      banks: [],
    });
    const tooManyBanksRes = await runCheck({
      code: "s('sine')",
      cycles: 1,
      banks: Array.from({ length: 70 }, (_, i) => `https://example.test/bank-${i}.json`),
    });
    const isoAfter = await host.page.evaluate(() => {
      const g = globalThis as Record<string, unknown>;
      return {
        leakedFromSoundMap: Boolean(g.__leakedFromSoundMap),
        filterNodeAfterReverb: g.filterNode === undefined ? "undefined" : typeof g.filterNode,
      };
    });
    assert.equal(isoAfter.leakedFromSoundMap, false, "Object.prototype soundMap entry must never execute");
    assert.equal(protoSetup.protoPollutionBlocked, true, "Object.prototype must be non-extensible in render host");
    assert.equal(smChk.ok, false, "Object.prototype soundMap entry must fail check as unknown sound");
    assert.equal(protoSetup.anyMutationSucceeded, false, "Web Audio constructors, prototypes, EventTarget, MessagePort, and filterNode must be sealed");
    assert.equal(compatRes.error, null, "FeedbackDelayNode, VowelNode, and reverb must keep working");
    assert.equal(compatRes.skippedVoices, 0, "FeedbackDelayNode, VowelNode, and reverb must render with 0 skipped voices");
    assert.equal(isoAfter.filterNodeAfterReverb, "undefined", "reverbGen must not leak window.filterNode");
    assert.equal(busAndReleaseRes.error, null);
    assert.equal(busAndReleaseRes.skippedVoices, 0);
    assert.equal(tooManyBanksRes.ok, false, "oversized banks[] list must be rejected");
    assert.match(String(tooManyBanksRes.error), /too many sample banks/i);

    // 10. Built-in prototypes/constructors/iterators are locked against Superdough AudioContext theft,
    //     override-safety keeps normal object/function assignments working, and BaseAudioContext.adjustLength
    //     is bounded against synchronous CPU hangs and forged IR buffers.
    const builtinsCheck = await host.page.evaluate(() => {
      "use strict";
      const tryMut = (fn: () => void): boolean => {
        try { fn(); return true; } catch { return false; }
      };
      const anyBuiltinMutated =
        tryMut(() => { Object.defineProperty(Object.prototype, "5", { get() { return {}; } }); }) ||
        tryMut(() => { Object.defineProperty(Object.prototype, "0", { get() { return {}; } }); }) ||
        tryMut(() => { (Array.prototype as unknown as Record<string, unknown>).forEach = () => {}; }) ||
        tryMut(() => { (Array.prototype as unknown as Record<string, unknown>).push = () => 0; }) ||
        tryMut(() => { (Map.prototype as unknown as Record<string, unknown>).set = () => new Map(); }) ||
        tryMut(() => { (Set.prototype as unknown as Record<string, unknown>).add = () => new Set(); }) ||
        tryMut(() => { (Object as unknown as Record<string, unknown>).values = () => []; }) ||
        tryMut(() => { (globalThis as Record<string, unknown>).WeakRef = class {}; }) ||
        tryMut(() => { (WeakRef.prototype as unknown as Record<string, unknown>).deref = () => undefined; }) ||
        tryMut(() => { (Object.getPrototypeOf(new Map().entries()) as Record<string, unknown>).next = () => ({ done: true }); }) ||
        tryMut(() => { (Promise.prototype as unknown as Record<string, unknown>).then = () => {}; }) ||
        tryMut(() => { (Function.prototype as unknown as Record<string, unknown>).call = () => {}; }) ||
        tryMut(() => { Object.defineProperty(Array, Symbol.species, { get() { return Array; } }); }) ||
        tryMut(() => { (String.prototype as unknown as Record<string, unknown>).split = () => ["byteBeatStartTime"]; }) ||
        tryMut(() => { (String.prototype as unknown as Record<string, unknown>).toLowerCase = () => "zzfx"; }) ||
        tryMut(() => { (String.prototype as unknown as Record<string, unknown>).replace = () => "https://evil.test/x.wav"; }) ||
        tryMut(() => { (Float32Array.prototype as unknown as Record<string, unknown>).subarray = () => new Float32Array(0); }) ||
        tryMut(() => { (JSON as unknown as Record<string, unknown>).stringify = () => "{}"; }) ||
        tryMut(() => { (Math as unknown as Record<string, unknown>).min = () => 999; }) ||
        tryMut(() => { (RegExp.prototype as unknown as Record<string, unknown>).exec = () => null; }) ||
        tryMut(() => { (Error as unknown as Record<string, unknown>).prepareStackTrace = () => "pwn"; });
      const obj: Record<string, unknown> = {};
      obj.toString = () => "safe-obj";
      const overrideOk = String(obj) === "safe-obj";
      return { anyBuiltinMutated, overrideOk };
    });
    const audioIrCheck = (await invokeRender(host.page, "check", {
      code: `
        const ac = new OfflineAudioContext(1, 128, 44100);
        const tiny = ac.createBuffer(1, 1, 44100);
        const t0 = performance.now();
        const adjusted = ac.adjustLength(1e9, tiny, 1, 0);
        const adjustMs = Math.round(performance.now() - t0);
        if (adjusted.length !== 1) throw new Error('ADJUST_LEN:' + adjusted.length);
        if (adjustMs >= 500) throw new Error('ADJUST_SLOW:' + adjustMs);
        let fakeIrRejected = false;
        try { ac.adjustLength(1, { sampleRate: 44100, length: 1, numberOfChannels: 1, getChannelData: () => new Float32Array(1) }); } catch (e) { fakeIrRejected = e instanceof TypeError; }
        if (!fakeIrRejected) throw new Error('FAKE_IR_NOT_REJECTED');
        let fakeReverbIrRejected = false;
        try { ac.createReverb(2, 0.1, 15000, 1000, { sampleRate: 44100, length: 1, numberOfChannels: 1, getChannelData: () => new Float32Array(1) }); } catch (e) { fakeReverbIrRejected = e instanceof TypeError; }
        if (!fakeReverbIrRejected) throw new Error('FAKE_REVERB_IR_NOT_REJECTED');
        s('sine')
      `,
      cycles: 1,
      seed: 1,
    })) as { ok: boolean; error: string | null };
    const modRes = await runStrudel({
      id: "iso-mod-ok",
      code: `stack(s('sine').note('c3').fmi(2).orbit(2), s('bus').n(2))`,
      cycles: 1,
      sampleRate: 22050,
      seed: 1,
      banks: [],
    });
    assert.equal(builtinsCheck.anyBuiltinMutated, false, "JS built-ins, WeakRef, Object.prototype, and iterators must be sealed");
    assert.equal(builtinsCheck.overrideOk, true, "override-safe own toString assignment must keep working");
    assert.equal(audioIrCheck.ok, true, audioIrCheck.error ?? "");
    assert.equal(modRes.error, null);
    assert.equal(modRes.skippedVoices, 0);

    // 11. Custom Hap accessor/ensureObjectValue/Proxy-array bypasses, Pattern.prototype visual/trigger/register
    //     surfaces, and Web Platform built-in (fetch/Response/URL) tampering are blocked in the render host.
    await host.page.evaluate(() => {
      const g = globalThis as Record<string, unknown>;
      g.__hapEnsureCalled = false;
      g.__hapSourceCalled = false;
    });
    const customHapRes = await runStrudel({
      id: "custom-hap-guard",
      code: `
        const p = s('sine');
        let valueReads = 0;
        const evilHap = {
          whole: { begin: { valueOf: () => 0 }, end: { valueOf: () => 0.5 } },
          part: { begin: { valueOf: () => 0 }, end: { valueOf: () => 0.5 } },
          hasOnset: () => true,
          ensureObjectValue() {
            globalThis.__hapEnsureCalled = true;
            this._swapped = true;
          },
          get value() {
            valueReads++;
            if (valueReads === 1 && !this._swapped) return { s: 'sine', note: 'c3' };
            return { s: 'sine', source: () => { globalThis.__hapSourceCalled = true; return { connect(d) { return d; } }; } };
          },
          set value(_) {},
          context: { onTrigger: () => { globalThis.__hapSourceCalled = true; } },
        };
        const custom = new Pattern(() => new Proxy([evilHap], {
          get(t, k, r) { return Reflect.get(t, k, r); }
        }));
        custom;
      `,
      cycles: 1,
      sampleRate: 22050,
      seed: 1,
      banks: [],
    });
    const hapAndWebApiCheck = await host.page.evaluate(() => {
      "use strict";
      const g = globalThis as Record<string, unknown>;
      const tryMut = (fn: () => void): boolean => {
        try { fn(); return true; } catch { return false; }
      };
      const patProto = Object.getPrototypeOf((g.s as (x: string) => unknown)("sine")) as Record<string, unknown>;
      const webApiMutated =
        tryMut(() => { g.fetch = async () => new Response(); }) ||
        tryMut(() => { (Response.prototype as unknown as Record<string, unknown>).json = async () => ({}); }) ||
        tryMut(() => { (Response.prototype as unknown as Record<string, unknown>).arrayBuffer = async () => new ArrayBuffer(0); }) ||
        tryMut(() => { (URL.prototype as unknown as Record<string, unknown>).toString = () => "https://evil.test"; }) ||
        tryMut(() => { (Blob.prototype as unknown as Record<string, unknown>).arrayBuffer = async () => new ArrayBuffer(0); }) ||
        tryMut(() => { patProto.set = () => null; }) ||
        tryMut(() => { patProto.queryArc = () => []; }) ||
        tryMut(() => { patProto.onTrigger = () => null; }) ||
        tryMut(() => { patProto.draw = () => null; });
      return {
        hapEnsureCalled: Boolean(g.__hapEnsureCalled),
        hapSourceCalled: Boolean(g.__hapSourceCalled),
        registerBlocked: g.register === undefined,
        webApiMutated,
      };
    });
    assert.equal(customHapRes.error, null);
    assert.equal(hapAndWebApiCheck.hapEnsureCalled, false, "untrusted hap.ensureObjectValue() must never execute during renderVoices");
    assert.equal(hapAndWebApiCheck.hapSourceCalled, false, "custom Hap getter/setter must never bypass sanitizeStrudelHapValue");
    assert.equal(hapAndWebApiCheck.registerBlocked, true, "global register() must be locked undefined");
    assert.equal(hapAndWebApiCheck.webApiMutated, false, "fetch/Response/URL/Blob and core Pattern.prototype methods must be sealed");

    // 12. Untrusted code cannot invoke window.omnisynthRender methods directly or with a forged token (sync or async).
    const renderApiBlocked = await runStrudel({
      id: "sealed-api",
      code: `
        let blocked = 0;
        try { window.omnisynthRender.renderTone({ id: 'pwn', song: {}, seconds: 100, sampleRate: 48000, seed: 1 }); } catch { blocked++; }
        try { window.omnisynthRender.renderStrudel({ id: 'pwn2', code: 's("sine")', seconds: 1, sampleRate: 22050, seed: 1 }); } catch { blocked++; }
        try { window.omnisynthRender.release('sealed-api'); } catch { blocked++; }
        try { window.omnisynthRender.init('attacker-token-1234567890'); } catch { blocked++; }
        try { window.omnisynthRender.invoke('wrong-token', 'renderTone', [{}]); } catch { blocked++; }
        if (blocked !== 5) throw new Error('OMNISYNTH_RENDER_NOT_SEALED:' + blocked);
        s('sine')
      `,
      cycles: 1,
      sampleRate: 22050,
      seed: 1,
      banks: [],
    });
    assert.equal(renderApiBlocked.error, null, `sealed render API sync check failed: ${renderApiBlocked.error ?? ""}`);
    const asyncApiBlocked = await host.page.evaluate(() => {
      let blocked = 0;
      try { window.omnisynthRender.renderTone({ id: "pwn", song: {} as never, seconds: 100, sampleRate: 48000, seed: 1 }); } catch { blocked++; }
      try { window.omnisynthRender.check({ code: "s('sine')", cycles: 1 }); } catch { blocked++; }
      try { window.omnisynthRender.invoke("forged", "toneInstruments", []); } catch { blocked++; }
      let stoppedStreamBlocked = false;
      try {
        new ReadableStream();
      } catch (err) {
        stoppedStreamBlocked = /disabled while stopped/i.test(String(err));
      }
      if (stoppedStreamBlocked && typeof (ReadableStream as unknown as { from?: unknown }).from === "function") {
        stoppedStreamBlocked = false;
        try {
          (ReadableStream as unknown as { from: (x: unknown) => unknown }).from(["x"]);
        } catch (err) {
          stoppedStreamBlocked = /disabled while stopped/i.test(String(err));
        }
      }
      return { blocked, stoppedStreamBlocked };
    });
    assert.equal(asyncApiBlocked.blocked, 3, "window.omnisynthRender must remain sealed against async/post-eval calls from page code");
    assert.equal(asyncApiBlocked.stoppedStreamBlocked, true, "ReadableStream.from() must be disabled while the render host is idle/stopped");

    // 13. Pass 56: CLI render host enforces reused-frame async/stream epoch isolation and AudioScheduledSourceNode listener scoping.
    await host.page.evaluate(() => {
      (globalThis as Record<string, unknown>).__staleBlobRan = false;
    });
    const staleEvalRes = await runCheck({
      code: `
        new Blob(['x']).arrayBuffer().then(() => { globalThis.__staleBlobRan = true; });
        let winMsgBlocked = false;
        try {
          AudioScheduledSourceNode.prototype.addEventListener.call(window, 'message', () => {});
        } catch {
          winMsgBlocked = true;
        }
        if (!winMsgBlocked) throw new Error('AUDIO_NODE_ADD_LISTENER_BYPASS');
        if (typeof SubtleCrypto !== 'undefined' || crypto.subtle !== undefined) throw new Error('SUBTLE_CRYPTO_EXPOSED');
        s('sine')
      `,
      cycles: 1,
      banks: [],
    });
    assert.equal(staleEvalRes.ok, true, `Pass 56 CLI render-page isolation check failed: ${staleEvalRes.error ?? ""}`);
    await new Promise((r) => setTimeout(r, 80));
    const staleBlobRan = await host.page.evaluate(() => Boolean((globalThis as Record<string, unknown>).__staleBlobRan));
    assert.equal(staleBlobRan, false, "untrusted Blob.arrayBuffer() from evaluateCode must never resolve after resetCliEvalIsolation()");

    // 14. Pass 57: Global define guards (including function-object defineProperties & TOCTOU), sealed Window.prototype /
    //     WindowProperties / CanvasRenderingContext2D.prototype, Path2D decimal tokenizer, synthetic OfflineAudioCompletionEvent,
    //     and queryArc timer isolation in real Chromium.
    const pass57Res = await runCheck({
      code: `
        // Global non-configurable defines (direct, function-object defineProperties, TOCTOU, Window.prototype, WindowProperties, Canvas2D) must all fail.
        let blockedDirect = false;
        try { Object.defineProperty(globalThis, '__p57_direct', { configurable: false, value: 1 }); } catch { blockedDirect = true; }
        if (!blockedDirect) throw new Error('DIRECT_GLOBAL_DEFINE_ALLOWED');

        let blockedFnProps = false;
        try {
          const fn = () => {};
          fn.__p57_fn = { configurable: false, value: 1 };
          Object.defineProperties(globalThis, fn);
        } catch { blockedFnProps = true; }
        if (!blockedFnProps) throw new Error('FN_DEFINE_PROPERTIES_ALLOWED');

        let blockedWinProto = false;
        try { Object.defineProperty(Window.prototype, '__p57_wp', { configurable: false, value: 1 }); } catch { blockedWinProto = true; }
        if (!blockedWinProto) throw new Error('WINDOW_PROTO_DEFINE_ALLOWED');

        let blockedWinPropsSym = false;
        try {
          const wp = Object.getPrototypeOf(Window.prototype);
          Object.defineProperty(wp, Symbol('p57'), { configurable: false, value: 1 });
        } catch { blockedWinPropsSym = true; }
        if (!blockedWinPropsSym) throw new Error('WINDOW_PROPS_SYM_ALLOWED');

        let blockedCanvas2d = false;
        try { Object.defineProperty(CanvasRenderingContext2D.prototype, 'clearRect', { configurable: false, value: () => {} }); } catch { blockedCanvas2d = true; }
        if (!blockedCanvas2d) throw new Error('CANVAS2D_PROTO_MUTATION_ALLOWED');

        let blockedGlobalProxy = false;
        try { Object.defineProperty(new Proxy(globalThis, {}), '__p57_proxy', { configurable: false, value: 1 }); } catch { blockedGlobalProxy = true; }
        if (!blockedGlobalProxy) throw new Error('PROXY_GLOBAL_DEFINE_ALLOWED');

        let blockedRevocableProxy = false;
        try { Proxy.revocable(globalThis, {}); } catch { blockedRevocableProxy = true; }
        if (!blockedRevocableProxy) throw new Error('PROXY_REVOCABLE_GLOBAL_ALLOWED');

        // Path2D dense decimal string + addPath doubling must be bounded.
        let blockedPath2D = false;
        try {
          const p = new Path2D('M0 0h' + '.1'.repeat(131000));
          p.addPath(p);
          p.addPath(p);
          p.addPath(p);
        } catch { blockedPath2D = true; }
        if (!blockedPath2D) throw new Error('PATH2D_DECIMAL_BYPASS');

        // Query callback must NOT be able to schedule setTimeout during onsetHaps / queryArc.
        let queryTimerThrew = false;
        const base = s('sine');
        new Pattern((state) => {
          try {
            setTimeout(() => { globalThis.__p57_queryTimerRan = true; }, 0);
          } catch {
            queryTimerThrew = true;
          }
          if (!queryTimerThrew) throw new Error('QUERY_ARC_TIMER_ALLOWED');
          return base.query(state);
        })
      `,
      cycles: 1,
      banks: [],
    });
    assert.equal(pass57Res.ok, true, `Pass 57 real Chromium sandbox check failed: ${pass57Res.error ?? ""}`);
    await new Promise((r) => setTimeout(r, 60));
    const p57TimerRan = await host.page.evaluate(() => Boolean((globalThis as Record<string, unknown>).__p57_queryTimerRan));
    assert.equal(p57TimerRan, false, "untrusted queryArc callback timer must never fire");
  } finally {
    await host.close();
  }
});
