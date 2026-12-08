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
          "addVoicings",
          "registerVoicings",
        ].every(checkGlobalLocked),
        protoLocked: ["worklet", "bbexpr", "byteBeatExpression", "byteBeatStartTime", "bbst"].every(checkProtoLocked),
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
  } finally {
    await host.close();
  }
});
