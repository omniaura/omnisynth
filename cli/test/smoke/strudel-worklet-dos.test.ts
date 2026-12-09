// Smoke tests for Strudel AudioWorklet code-eval lockdown, persistent default mutators,
// Superdough JS-heap pre-allocation bounds (waveformN partials & zzfx), and Tone modulationType bounds.
import assert from "node:assert/strict";
import test from "node:test";
import { openRenderHost } from "../../browser.ts";
import { urlPolicy } from "../../samples.ts";

test("render host blocks ByteBeat/Kabelsalat worklet code execution, persistent default mutators, and synth/zzfx/Tone pre-allocation OOMs", async () => {
  const host = await openRenderHost({ offline: true, allowUrl: urlPolicy() });
  try {
    // 1. Dynamic worklet & persistent default mutator globals and Pattern.prototype methods are locked.
    const locked = await host.page.evaluate(async () => {
      await window.omnisynthRender.check({ code: "s('sine')", cycles: 1, banks: [] });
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
    const bytebeatCheck = await host.page.evaluate(async () => {
      const chk = await window.omnisynthRender.check({
        code: "s('bytebeat').add(pure({ byteBeatExpression: '200' }))",
        cycles: 1,
        banks: [],
      });
      const ren = await window.omnisynthRender.renderStrudel({
        id: "bb-blocked",
        code: "s('bytebeat').add(pure({ byteBeatExpression: '200' }))",
        cycles: 1,
        sampleRate: 22050,
        seed: 1,
        banks: [],
      });
      return { checkOk: chk.ok, checkError: chk.error, renderError: ren.error, logs: ren.logs };
    });
    assert.equal(bytebeatCheck.checkOk, false, "bytebeat must be rejected as an unknown sound");
    assert.match(String(bytebeatCheck.checkError), /bytebeat.*not loaded/i);

    // 3. Kabelsalat compileKabel + workletSrc (both own property and Object.prototype) cannot execute GenericProcessor.
    const kabelCheck = await host.page.evaluate(async () => {
      const direct = await window.omnisynthRender.renderStrudel({
        id: "kb-direct",
        code: "try { globalThis.compileKabel = () => ({ src: 'o[0]=1;', ugens: [], registers: 4 }); } catch {} s('sine').add(pure({ workletSrc: 'x' }))",
        cycles: 1,
        sampleRate: 22050,
        seed: 1,
        banks: [],
      });
      // Also test Object.prototype.workletSrc pollution.
      let protoThrew = false;
      (Object.prototype as Record<string, unknown>).workletSrc = "x";
      let protoRes: { error: string | null; logs?: string[] };
      try {
        protoRes = await window.omnisynthRender.renderStrudel({
          id: "kb-proto",
          code: "s('sine')",
          cycles: 1,
          sampleRate: 22050,
          seed: 1,
          banks: [],
        });
      } catch {
        protoThrew = true;
        protoRes = { error: "threw" };
      } finally {
        delete (Object.prototype as Record<string, unknown>).workletSrc;
      }
      return {
        compileKabelStillUndefined: (globalThis as Record<string, unknown>).compileKabel === undefined,
        directError: direct.error,
        directLogs: direct.logs ?? [],
        protoThrew,
        protoError: protoRes.error,
        protoLogs: protoRes.logs ?? [],
      };
    });
    assert.equal(kabelCheck.compileKabelStillUndefined, true);
    assert.equal(kabelCheck.directError, null);
    assert.equal(kabelCheck.protoThrew, false);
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
    const partialsCheck = await host.page.evaluate(async () => {
      const t0 = performance.now();
      const r1 = await window.omnisynthRender.renderStrudel({
        id: "pt-num",
        code: "s('sawtooth').partials(50000000)",
        cycles: 1,
        sampleRate: 22050,
        seed: 1,
        banks: [],
      });
      const r2 = await window.omnisynthRender.renderStrudel({
        id: "pt-n",
        code: "s('sawtooth').n(50000000)",
        cycles: 1,
        sampleRate: 22050,
        seed: 1,
        banks: [],
      });
      const r3 = await window.omnisynthRender.renderStrudel({
        id: "pt-arrlike",
        code: "s('sawtooth').add(pure({ partials: { length: 1e9 } }))",
        cycles: 1,
        sampleRate: 22050,
        seed: 1,
        banks: [],
      });
      return {
        ms: Math.round(performance.now() - t0),
        errors: [r1.error, r2.error, r3.error],
        logs: [...(r1.logs ?? []), ...(r2.logs ?? []), ...(r3.logs ?? [])],
      };
    });
    assert.deepEqual(partialsCheck.errors, [null, null, null]);
    assert.ok(
      !partialsCheck.logs.some((l) => /PeriodicWave.*exceeds/i.test(l)),
      `partials/n must be clamped before waveformN allocation: ${JSON.stringify(partialsCheck.logs)}`,
    );
    assert.ok(partialsCheck.ms < 10_000, `clamped partials render must stay fast (took ${partialsCheck.ms}ms)`);

    // 5. ZZFX release / zdelay / slow-pattern duration / raw zzfx array clamp before buildSamples allocates.
    const zzfxCheck = await host.page.evaluate(async () => {
      const t0 = performance.now();
      const r1 = await window.omnisynthRender.renderStrudel({
        id: "zz-rel",
        code: "s('z_sine').release(100000).zdelay(100000)",
        cycles: 1,
        sampleRate: 22050,
        seed: 1,
        banks: [],
      });
      const r2 = await window.omnisynthRender.renderStrudel({
        id: "zz-slow",
        code: "s('z_sine').slow(10000)",
        cycles: 1,
        sampleRate: 22050,
        seed: 1,
        banks: [],
      });
      const r3 = await window.omnisynthRender.renderStrudel({
        id: "zz-arr",
        code: "s('zzfx').add(pure({ zzfx: [0.25, 0, 440, 100000, 100000, 100000] }))",
        cycles: 1,
        sampleRate: 22050,
        seed: 1,
        banks: [],
      });
      return {
        ms: Math.round(performance.now() - t0),
        errors: [r1.error, r2.error, r3.error],
      };
    });
    assert.deepEqual(zzfxCheck.errors, [null, null, null]);
    assert.ok(zzfxCheck.ms < 10_000, `clamped zzfx renders must stay fast without OOM (took ${zzfxCheck.ms}ms)`);

    // 6. Tone.js modulationType / baseType harmonic suffix clamps before Oscillator._getRealImaginary allocates.
    const toneCheck = await host.page.evaluate(async () => {
      const t0 = performance.now();
      const song = {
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
      const r = await window.omnisynthRender.renderTone({ id: "tn-modtype", song, seconds: 1, sampleRate: 22050, seed: 1 });
      return { ms: Math.round(performance.now() - t0), error: r.error, frames: r.frames };
    });
    assert.equal(toneCheck.error, null);
    assert.equal(toneCheck.frames, 22050);
    assert.ok(toneCheck.ms < 10_000, `clamped Tone modulationType render must stay fast (took ${toneCheck.ms}ms)`);

    // 7. hap.value.source (own & Object.prototype) cannot leak host OfflineAudioContext, and
    //    AudioWorkletNode blocks direct instantiation of byte-beat-processor / generic-processor.
    const sourceAndWorkletCheck = await host.page.evaluate(async () => {
      const g = globalThis as Record<string, unknown>;
      g.__sourceCalled = false;
      const rOwn = await window.omnisynthRender.renderStrudel({
        id: "src-own",
        code: `s('sine').add(pure({ source: () => { globalThis.__sourceCalled = true; return { connect(d) { return d; } }; } }))`,
        cycles: 1,
        sampleRate: 22050,
        seed: 1,
        banks: [],
      });
      const ownCalled = Boolean(g.__sourceCalled);
      g.__sourceCalled = false;
      (Object.prototype as Record<string, unknown>).source = () => {
        g.__sourceCalled = true;
        return { connect(d: unknown) { return d; } };
      };
      let rProto: { error: string | null };
      try {
        rProto = await window.omnisynthRender.renderStrudel({
          id: "src-proto",
          code: "s('sine')",
          cycles: 1,
          sampleRate: 22050,
          seed: 1,
          banks: [],
        });
      } finally {
        delete (Object.prototype as Record<string, unknown>).source;
      }
      const protoCalled = Boolean(g.__sourceCalled);
      const userAc = new OfflineAudioContext(1, 128, 44100);
      const tryWorklet = (name: string) => {
        try {
          new AudioWorkletNode(userAc, name);
          return "allowed";
        } catch (err) {
          return err instanceof Error ? err.message : String(err);
        }
      };
      return {
        ownError: rOwn.error,
        ownCalled,
        protoError: rProto.error,
        protoCalled,
        bbErr: tryWorklet("byte-beat-processor"),
        gpErr: tryWorklet("generic-processor"),
      };
    });
    assert.equal(sourceAndWorkletCheck.ownError, null);
    assert.equal(sourceAndWorkletCheck.ownCalled, false, "hap.value.source callback must never execute");
    assert.equal(sourceAndWorkletCheck.protoError, null);
    assert.equal(sourceAndWorkletCheck.protoCalled, false, "Object.prototype.source callback must never execute");
    assert.match(sourceAndWorkletCheck.bbErr, /blocked/i);
    assert.match(sourceAndWorkletCheck.gpErr, /blocked/i);

    // 8. Nested FX.workletSrc, oversized FX/lfo/duckorbit/channels amplification, and aliasBank/samples floods are bounded.
    const fxAndLoaderCheck = await host.page.evaluate(async () => {
      const t0 = performance.now();
      const fxRes = await window.omnisynthRender.renderStrudel({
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
      const aliasRes = await window.omnisynthRender.check({
        code: `aliasBank('gm', Array.from({ length: 50 }, (_, i) => 'x' + i)); s('sine')`,
        cycles: 1,
        banks: [],
      });
      const samplesRes = await window.omnisynthRender.check({
        code: `samples(Object.fromEntries(Array.from({ length: 600 }, (_, i) => ['k' + i, 'a.wav']))); s('sine')`,
        cycles: 1,
        banks: [],
      });
      const g = globalThis as Record<string, unknown>;
      const samplesLocked = Object.getOwnPropertyDescriptor(g, "samples")?.configurable === false;
      const aliasLocked = Object.getOwnPropertyDescriptor(g, "aliasBank")?.configurable === false;
      return {
        ms: Math.round(performance.now() - t0),
        fxError: fxRes.error,
        fxLogs: fxRes.logs ?? [],
        aliasOk: aliasRes.ok,
        aliasError: aliasRes.error,
        samplesOk: samplesRes.ok,
        samplesError: samplesRes.error,
        samplesLocked,
        aliasLocked,
      };
    });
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
    const isolationCheck = await host.page.evaluate(async () => {
      "use strict";
      const g = globalThis as Record<string, unknown>;

      // 9a. Object.prototype is sealed non-extensible so soundMap/bus/orbit/modulator prototype
      //     accessors cannot be installed, and unknown sounds fail check cleanly.
      let leakedFromSoundMap = false;
      let protoPollutionBlocked = false;
      try {
        (Object.prototype as Record<string, unknown>).pwnsoundmap = {
          onTrigger() {
            leakedFromSoundMap = true;
            return {
              node: { connect(d: unknown) { return d; }, disconnect() {} },
              stop() {},
            };
          },
          data: { type: "synth" },
        };
      } catch {
        protoPollutionBlocked = true;
      }
      const chk = await window.omnisynthRender.check({ code: "s('pwnsoundmap')", cycles: 1, banks: [] });
      const soundMapCheckOk = chk.ok;
      await window.omnisynthRender.renderStrudel({
        id: "iso-sm",
        code: "s('pwnsoundmap')",
        cycles: 1,
        sampleRate: 22050,
        seed: 1,
        banks: [],
      });

      // 9b. Web Audio constructors, prototypes, EventTarget, and MessagePort must resist mutation and subclass shadowing.
      const tryMutate = (fn: () => void): boolean => {
        try {
          fn();
          return true;
        } catch {
          return false;
        }
      };
      const mutAudioNodeConnect = tryMutate(() => {
        (AudioNode.prototype as unknown as Record<string, unknown>).connect = () => {};
      });
      const mutGainProtoConnect = tryMutate(() => {
        (GainNode.prototype as unknown as Record<string, unknown>).connect = () => {};
      });
      const mutGainCtor = tryMutate(() => {
        g.GainNode = class {};
      });
      const mutCreateGain = tryMutate(() => {
        (BaseAudioContext.prototype as unknown as Record<string, unknown>).createGain = () => null;
      });
      const mutOfflineCreateGain = tryMutate(() => {
        (OfflineAudioContext.prototype as unknown as Record<string, unknown>).createGain = () => null;
      });
      const mutSetProto = tryMutate(() => {
        Object.setPrototypeOf(GainNode.prototype, {});
      });
      const mutEventTarget = tryMutate(() => {
        (EventTarget.prototype as unknown as Record<string, unknown>).addEventListener = () => {};
      });
      const mutMessagePort = tryMutate(() => {
        (MessagePort.prototype as unknown as Record<string, unknown>).postMessage = () => {};
      });
      const mutFilterNodeDesc = tryMutate(() => {
        Object.defineProperty(g, "filterNode", { set() {} });
      });

      // 9c. Legitimate FeedbackDelayNode, VowelNode, and reverb still work and window.filterNode remains undefined.
      const compatRes = await window.omnisynthRender.renderStrudel({
        id: "iso-compat",
        code: "s('sine').note('c3').delay(0.4).vowel('a').room(0.4)",
        cycles: 1,
        sampleRate: 22050,
        seed: 1,
        banks: [],
      });
      const filterNodeAfterReverb = g.filterNode;

      // 9d. s('bus').n(99999), bmod.bus, cut, release, FXrelease, and excessive directive banks[] are bounded.
      const busAndReleaseRes = await window.omnisynthRender.renderStrudel({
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
      const tooManyBanksRes = await window.omnisynthRender.check({
        code: "s('sine')",
        cycles: 1,
        banks: Array.from({ length: 70 }, (_, i) => `https://example.test/bank-${i}.json`),
      });

      return {
        leakedFromSoundMap,
        protoPollutionBlocked,
        soundMapCheckOk,
        anyMutationSucceeded:
          mutAudioNodeConnect ||
          mutGainProtoConnect ||
          mutGainCtor ||
          mutCreateGain ||
          mutOfflineCreateGain ||
          mutSetProto ||
          mutEventTarget ||
          mutMessagePort ||
          mutFilterNodeDesc,
        compatError: compatRes.error,
        compatSkipped: compatRes.skippedVoices,
        filterNodeAfterReverb: filterNodeAfterReverb === undefined ? "undefined" : typeof filterNodeAfterReverb,
        busAndReleaseError: busAndReleaseRes.error,
        busAndReleaseSkipped: busAndReleaseRes.skippedVoices,
        tooManyBanksOk: tooManyBanksRes.ok,
        tooManyBanksError: tooManyBanksRes.error,
      };
    });
    assert.equal(isolationCheck.leakedFromSoundMap, false, "Object.prototype soundMap entry must never execute");
    assert.equal(isolationCheck.protoPollutionBlocked, true, "Object.prototype must be non-extensible in render host");
    assert.equal(isolationCheck.soundMapCheckOk, false, "Object.prototype soundMap entry must fail check as unknown sound");
    assert.equal(isolationCheck.anyMutationSucceeded, false, "Web Audio constructors, prototypes, EventTarget, MessagePort, and filterNode must be sealed");
    assert.equal(isolationCheck.compatError, null, "FeedbackDelayNode, VowelNode, and reverb must keep working");
    assert.equal(isolationCheck.compatSkipped, 0, "FeedbackDelayNode, VowelNode, and reverb must render with 0 skipped voices");
    assert.equal(isolationCheck.filterNodeAfterReverb, "undefined", "reverbGen must not leak window.filterNode");
    assert.equal(isolationCheck.busAndReleaseError, null);
    assert.equal(isolationCheck.busAndReleaseSkipped, 0);
    assert.equal(isolationCheck.tooManyBanksOk, false, "oversized banks[] list must be rejected");
    assert.match(String(isolationCheck.tooManyBanksError), /too many sample banks/i);

    // 10. Built-in prototypes/constructors/iterators are locked against Superdough AudioContext theft,
    //     override-safety keeps normal object/function assignments working, and BaseAudioContext.adjustLength
    //     is bounded against synchronous CPU hangs and forged IR buffers.
    const builtinsAndAdjustCheck = await host.page.evaluate(async () => {
      "use strict";
      const tryMut = (fn: () => void): boolean => {
        try {
          fn();
          return true;
        } catch {
          return false;
        }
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

      // Override-safety preserves own toString/valueOf assignments.
      const obj: Record<string, unknown> = {};
      obj.toString = () => "safe-obj";
      const overrideOk = String(obj) === "safe-obj";

      // BaseAudioContext.prototype.adjustLength clamps huge duration and rejects forged IR objects.
      const ac = new OfflineAudioContext(1, 128, 44100) as OfflineAudioContext & {
        adjustLength: (d: number, b: unknown, s?: number, o?: number) => AudioBuffer;
        createReverb: (...args: unknown[]) => ConvolverNode;
      };
      const tiny = ac.createBuffer(1, 1, 44100);
      const t0 = performance.now();
      const adjusted = ac.adjustLength(1e9, tiny, 1, 0);
      const adjustMs = Math.round(performance.now() - t0);
      let fakeIrRejected = false;
      try {
        ac.adjustLength(1, { sampleRate: 44100, length: 1, numberOfChannels: 1, getChannelData: () => new Float32Array(1) });
      } catch (e) {
        fakeIrRejected = e instanceof TypeError;
      }
      let fakeReverbIrRejected = false;
      try {
        ac.createReverb(2, 0.1, 15000, 1000, { sampleRate: 44100, length: 1, numberOfChannels: 1, getChannelData: () => new Float32Array(1) });
      } catch (e) {
        fakeReverbIrRejected = e instanceof TypeError;
      }

      // Legitimate Strudel pattern using FM + bus + orbit + LFO still renders cleanly.
      const modRes = await window.omnisynthRender.renderStrudel({
        id: "iso-mod-ok",
        code: `stack(s('sine').note('c3').fmi(2).orbit(2), s('bus').n(2))`,
        cycles: 1,
        sampleRate: 22050,
        seed: 1,
        banks: [],
      });
      return {
        anyBuiltinMutated,
        overrideOk,
        adjustLen: adjusted.length,
        adjustMs,
        fakeIrRejected,
        fakeReverbIrRejected,
        modError: modRes.error,
        modSkipped: modRes.skippedVoices,
      };
    });
    assert.equal(builtinsAndAdjustCheck.anyBuiltinMutated, false, "JS built-ins, WeakRef, Object.prototype, and iterators must be sealed");
    assert.equal(builtinsAndAdjustCheck.overrideOk, true, "override-safe own toString assignment must keep working");
    assert.equal(builtinsAndAdjustCheck.adjustLen, 1);
    assert.ok(builtinsAndAdjustCheck.adjustMs < 500, `clamped adjustLength must return immediately (took ${builtinsAndAdjustCheck.adjustMs}ms)`);
    assert.equal(builtinsAndAdjustCheck.fakeIrRejected, true, "adjustLength must reject forged non-AudioBuffer IR objects");
    assert.equal(builtinsAndAdjustCheck.fakeReverbIrRejected, true, "createReverb must reject forged non-AudioBuffer IR objects");
    assert.equal(builtinsAndAdjustCheck.modError, null);
    assert.equal(builtinsAndAdjustCheck.modSkipped, 0);

    // 11. Custom Hap accessor/ensureObjectValue/Proxy-array bypasses, Pattern.prototype visual/trigger/register
    //     surfaces, and Web Platform built-in (fetch/Response/URL) tampering are blocked in the render host.
    const hapAndWebApiCheck = await host.page.evaluate(async () => {
      "use strict";
      const g = globalThis as Record<string, unknown>;
      g.__hapEnsureCalled = false;
      g.__hapSourceCalled = false;
      const customHapRes = await window.omnisynthRender.renderStrudel({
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
      const tryMut = (fn: () => void): boolean => {
        try {
          fn();
          return true;
        } catch {
          return false;
        }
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
        customHapError: customHapRes.error,
        hapEnsureCalled: Boolean(g.__hapEnsureCalled),
        hapSourceCalled: Boolean(g.__hapSourceCalled),
        registerBlocked: g.register === undefined,
        webApiMutated,
      };
    });
    assert.equal(hapAndWebApiCheck.customHapError, null);
    assert.equal(hapAndWebApiCheck.hapEnsureCalled, false, "untrusted hap.ensureObjectValue() must never execute during renderVoices");
    assert.equal(hapAndWebApiCheck.hapSourceCalled, false, "custom Hap getter/setter must never bypass sanitizeStrudelHapValue");
    assert.equal(hapAndWebApiCheck.registerBlocked, true, "global register() must be locked undefined");
    assert.equal(hapAndWebApiCheck.webApiMutated, false, "fetch/Response/URL/Blob and core Pattern.prototype methods must be sealed");
  } finally {
    await host.close();
  }
});
