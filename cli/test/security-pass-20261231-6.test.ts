import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";

import { createArtifactController } from "../../electron/artifacts-controller.ts";
import { requestPinnedJson } from "../../shared/pinned-http.ts";
import { fromLink, readPublicEdition } from "../../shared/project.ts";
import { producer } from "../../shared/producer.ts";

test("Pass 103 (1): WebIDL @@iterator TOCTOU in audio-budget sanitizeFloat32Sequence, sanitizeDoubleSequence, and sanitizeOutputChannelCount fails closed", () => {
  const out = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
      import assert from "node:assert/strict";

      let nativeCalls = 0;
      const callNative = (seq) => {
        nativeCalls++;
        if (seq && typeof seq === "object" && typeof seq[Symbol.iterator] === "function") {
          for (const _ of seq) { /* consume */ }
        }
      };

      class MockAudioParam {
        setValueCurveAtTime(values) { callNative(values); return this; }
        setValueAtTime() { return this; }
        linearRampToValueAtTime() { return this; }
        exponentialRampToValueAtTime() { return this; }
        setTargetAtTime() { return this; }
        cancelScheduledValues() { return this; }
      }
      class MockWaveShaperNode {
        constructor(_ctx, opts) { if (opts && opts.curve !== undefined) callNative(opts.curve); }
        get curve() { return null; }
        set curve(_v) {}
      }
      class MockPeriodicWave {
        constructor(_ctx, opts) {
          if (opts && opts.real !== undefined) callNative(opts.real);
          if (opts && opts.imag !== undefined) callNative(opts.imag);
        }
      }
      class MockIIRFilterNode {
        constructor(_ctx, opts) {
          if (opts && opts.feedforward !== undefined) callNative(opts.feedforward);
          if (opts && opts.feedback !== undefined) callNative(opts.feedback);
        }
      }
      class MockAudioWorkletNode {
        constructor(_ctx, _name, opts) {
          if (opts && opts.outputChannelCount !== undefined) callNative(opts.outputChannelCount);
        }
      }
      class MockBaseAudioContext {
        get sampleRate() { return 48000; }
        createPeriodicWave(real, imag) { callNative(real); callNative(imag); return new MockPeriodicWave(this); }
        createIIRFilter(ff, fb) { callNative(ff); callNative(fb); return new MockIIRFilterNode(this); }
      }

      globalThis.AudioParam = MockAudioParam;
      globalThis.WaveShaperNode = MockWaveShaperNode;
      globalThis.PeriodicWave = MockPeriodicWave;
      globalThis.IIRFilterNode = MockIIRFilterNode;
      globalThis.AudioWorkletNode = MockAudioWorkletNode;
      globalThis.BaseAudioContext = MockBaseAudioContext;

      const { installAudioAllocationGuards } = await import("./shared/audio-budget.ts");
      installAudioAllocationGuards();

      const makeTwoShotIter = () => {
        let reads = 0;
        return {
          get [Symbol.iterator]() {
            if (++reads === 1) return undefined;
            return function* () { for (let i = 0; i < 100000; i++) yield 0.5; };
          },
        };
      };
      const makeBadNextIter = () => ({
        [Symbol.iterator]() {
          let reads = 0;
          return {
            get next() {
              if (++reads === 1) return undefined;
              return () => ({ done: true, value: undefined });
            },
          };
        },
      });

      const ctx = new BaseAudioContext();
      const param = new AudioParam();

      for (const bad of [makeTwoShotIter, makeBadNextIter, () => 42, () => null]) {
        assert.throws(() => param.setValueCurveAtTime(bad(), 0, 1), TypeError);
        assert.throws(() => ctx.createPeriodicWave(bad(), [0, 1]), TypeError);
        assert.throws(() => ctx.createPeriodicWave([0, 1], bad()), TypeError);
        assert.throws(() => new PeriodicWave(ctx, { real: bad(), imag: [0, 1] }), TypeError);
        assert.throws(() => ctx.createIIRFilter(bad(), [1]), TypeError);
        assert.throws(() => ctx.createIIRFilter([1], bad()), TypeError);
        assert.throws(() => new IIRFilterNode(ctx, { feedforward: bad(), feedback: [1] }), TypeError);
        assert.throws(() => new AudioWorkletNode(ctx, "p", { outputChannelCount: bad() }), TypeError);
        if (bad() !== null) {
          assert.throws(() => new WaveShaperNode(ctx, { curve: bad() }), TypeError);
        }
      }
      assert.equal(nativeCalls, 0, "TOCTOU non-iterable sequences must never reach native Web Audio APIs");

      // Valid iterables still succeed and are copied to sealed typed arrays.
      const validIter = () => ({ *[Symbol.iterator]() { yield 0.25; yield 0.75; } });
      param.setValueCurveAtTime(validIter(), 0, 1);
      new WaveShaperNode(ctx, { curve: validIter() });
      ctx.createPeriodicWave(validIter(), validIter());
      new PeriodicWave(ctx, { real: validIter(), imag: validIter() });
      ctx.createIIRFilter(validIter(), validIter());
      new IIRFilterNode(ctx, { feedforward: validIter(), feedback: validIter() });
      new AudioWorkletNode(ctx, "p", { outputChannelCount: { *[Symbol.iterator]() { yield 2; } } });
      assert.ok(nativeCalls >= 9);
      console.log("OK");
      `,
    ],
    { encoding: "utf8" },
  );
  assert.equal(out.trim(), "OK");
});

test("Pass 103 (2): WebIDL @@iterator TOCTOU in graphics-budget setLineDash and Blob/File constructors fails closed", () => {
  const out = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
      import assert from "node:assert/strict";

      let nativeDashCalls = 0;
      let nativeBlobCalls = 0;
      let nativeFileCalls = 0;
      const consumeIter = (seq) => {
        if (seq && typeof seq === "object" && typeof seq[Symbol.iterator] === "function") {
          for (const _ of seq) { /* consume */ }
        }
      };

      class MockCanvasRenderingContext2D {
        setLineDash(segments) { nativeDashCalls++; consumeIter(segments); }
        save() {}
        restore() {}
      }
      class MockOffscreenCanvasRenderingContext2D {
        setLineDash(segments) { nativeDashCalls++; consumeIter(segments); }
        save() {}
        restore() {}
      }
      class MockBlob {
        constructor(parts, opts) {
          nativeBlobCalls++;
          consumeIter(parts);
          this._type = opts?.type ?? "";
          this._size = 0;
        }
        get type() { return this._type; }
        get size() { return this._size; }
      }
      class MockFile extends MockBlob {
        constructor(parts, name, opts) {
          super(parts, opts);
          nativeFileCalls++;
          this.name = String(name);
        }
      }

      globalThis.CanvasRenderingContext2D = MockCanvasRenderingContext2D;
      globalThis.OffscreenCanvasRenderingContext2D = MockOffscreenCanvasRenderingContext2D;
      globalThis.Blob = MockBlob;
      globalThis.File = MockFile;

      const { installGraphicsAllocationGuards } = await import("./shared/graphics-budget.ts");
      installGraphicsAllocationGuards({ maxDim: 4096, maxLiveGraphicsBytes: 32 * 1024 * 1024 });
      nativeDashCalls = 0;
      nativeBlobCalls = 0;
      nativeFileCalls = 0;

      const makeTwoShotIter = () => {
        let reads = 0;
        return {
          get [Symbol.iterator]() {
            if (++reads === 1) return undefined;
            return function* () { for (let i = 0; i < 100000; i++) yield 1; };
          },
        };
      };
      const makeBadNextIter = () => ({
        [Symbol.iterator]() {
          let reads = 0;
          return {
            get next() {
              if (++reads === 1) return undefined;
              return () => ({ done: true, value: undefined });
            },
          };
        },
      });

      const ctx2d = new CanvasRenderingContext2D();
      const off2d = new OffscreenCanvasRenderingContext2D();

      for (const bad of [makeTwoShotIter, makeBadNextIter, () => 123, () => null]) {
        assert.throws(() => ctx2d.setLineDash(bad()), TypeError);
        assert.throws(() => off2d.setLineDash(bad()), TypeError);
        assert.throws(() => new Blob(bad(), { type: "text/css" }), TypeError);
        assert.throws(() => new File(bad(), "x.css", { type: "text/css" }), TypeError);
      }
      assert.equal(nativeDashCalls, 0, "TOCTOU non-iterable dash list must never reach native setLineDash");
      assert.equal(nativeBlobCalls, 0, "TOCTOU non-iterable Blob parts must never reach native Blob");
      assert.equal(nativeFileCalls, 0, "TOCTOU non-iterable File parts must never reach native File");

      // Over-cap iterable still throws RangeError and invokes iterator.return().
      let returned = false;
      const hugeDash = {
        [Symbol.iterator]() {
          return {
            next() { return { done: false, value: 2 }; },
            return() { returned = true; return { done: true, value: undefined }; },
          };
        },
      };
      assert.throws(() => ctx2d.setLineDash(hugeDash), RangeError);
      assert.equal(returned, true, "setLineDash should close iterator when cap exceeded");
      assert.equal(nativeDashCalls, 0);

      // Valid dash list and Blob/File construction continue to work.
      ctx2d.setLineDash({ *[Symbol.iterator]() { yield 4; yield 2; } });
      off2d.setLineDash([3, 3]);
      new Blob(["hello"], { type: "text/plain" });
      new File(["hello"], "ok.txt", { type: "text/plain" });
      assert.equal(nativeDashCalls, 2);
      assert.equal(nativeBlobCalls, 2);
      assert.equal(nativeFileCalls, 1);
      console.log("OK");
      `,
    ],
    { encoding: "utf8" },
  );
  assert.equal(out.trim(), "OK");
});

test("Pass 103 (3): Ditto Files controller and UI strip local audioTracks on save, publish, updateShare, and inbound open", async () => {
  const captured: { save?: unknown; share?: unknown; updateShare?: unknown } = {};
  const controller = createArtifactController({
    files: {
      signedIn: true,
      beginSignIn: async () => ({ url: "https://api.heyditto.ai/authorize", state: "s", verifier: "v", createdAt: Date.now() }),
      finishSignIn: async () => {},
      signOut: () => {},
      list: async () => [],
      open: async () => ({}),
      save: async (input) => {
        captured.save = input.data;
        return { id: "f1" };
      },
      share: async (input) => {
        captured.share = input.data;
        return { id: "s1", shareId: "s1" };
      },
      updateShare: async (_shareId, input) => {
        captured.updateShare = input.data;
        return { id: "s1", shareId: "s1", revision: 2 };
      },
      revoke: async () => {},
    },
    clipboard: { readText: () => "", clear() {} },
    openExternal: async () => {},
    showMessageBox: async () => ({ response: 1 }),
  });

  const projectWithVoice = {
    version: 3,
    name: "Vocal Sketch",
    bpm: 120,
    tracks: [],
    sections: [],
    arrangement: [],
    audioTracks: [
      {
        id: "voice-1",
        name: "Private Diary Vocal",
        volume: 0,
        pan: 0,
        muted: false,
        solo: false,
        clips: [{ id: "c1", take: "11111111-2222-3333-4444-555555555555", start: 0, offset: 0, duration: 4 }],
      },
    ],
  };

  await controller({ action: "save", title: "Vocal Sketch", data: projectWithVoice });
  await controller({ action: "publish", title: "Vocal Sketch", data: projectWithVoice });
  await controller({ action: "publish", title: "Vocal Sketch", data: projectWithVoice, update: { shareId: "share123", revision: 1 } });

  for (const [label, payload] of Object.entries(captured)) {
    assert.ok(payload && typeof payload === "object", `${label} must receive project object`);
    assert.equal(Object.hasOwn(payload, "audioTracks"), false, `${label} must strip local audioTracks metadata`);
    assert.equal((payload as Record<string, unknown>).version, 3);
    assert.equal((payload as Record<string, unknown>).name, "Vocal Sketch");
  }

  const dittoFilesSrc = readFileSync(resolve("src/components/DittoFiles.tsx"), "utf8");
  assert.match(dittoFilesSrc, /const \{ audioTracks: _recorded, \.\.\.data \} = rawData/);
  assert.match(dittoFilesSrc, /const \{ audioTracks: _recorded, \.\.\.data \} = exported/);
});

test("Pass 103 (4): electron/ditto.ts enforces blockedLoopbackPorts and public edition/producer loaders use injected pinned transports", async () => {
  let serverHits = 0;
  const server = createServer((_req, res) => {
    serverHits++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: { balance: 10, currency: "USD" } }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;

  try {
    await assert.rejects(
      () =>
        requestPinnedJson({
          url: `http://127.0.0.1:${port}/v1/key`,
          label: "DITTO_ROUTER_BASE",
          method: "GET",
          headers: { Authorization: "Bearer fake-endpoint-token-for-test", Accept: "application/json" },
          maxBytes: 1024 * 1024,
          timeoutMs: 8000,
          blockedLoopbackPorts: [port],
        }),
      /local bridge port/i,
    );
    assert.equal(serverHits, 0, "blocked loopback port must never receive Ditto HTTP requests");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }

  const dittoSrc = readFileSync(resolve("electron/ditto.ts"), "utf8");
  assert.match(dittoSrc, /export function setDittoBlockedLoopbackPorts\(/);
  assert.equal((dittoSrc.match(/blockedLoopbackPorts:\s*blockedLoopbackPortsProvider\(\)/g) ?? []).length, 2);

  // Verify readPublicEdition, fromLink, and producer route through injected fetchResponse without global fetch.
  const origFetch = globalThis.fetch;
  let globalFetchCalls = 0;
  globalThis.fetch = (async () => {
    globalFetchCalls++;
    throw new Error("global fetch must not be used when fetchResponse is injected");
  }) as typeof fetch;

  const validSong = { version: 3, timestamp: 1, name: "Pinned Track", bpm: 124, timeSignature: [4, 4], key: "C", scale: "minor", tracks: [], sections: [], arrangement: [] };
  const editionDoc = {
    clientId: "omnisynth-15ab81",
    handle: "alice",
    format: "music.omnisynth.project",
    title: "Pinned Track",
    data: validSong,
  };
  const profileDoc = {
    handle: "alice",
    bio: "Synth maker",
    links: [{ title: "Pinned Track", url: "https://share.omnisynth.music/project/@alice/pinned-track/ed123" }],
  };
  const requestedUrls: string[] = [];
  const injectedFetch = async (url: string) => {
    requestedUrls.push(url);
    if (url.endsWith("/profiles/alice")) return new Response(JSON.stringify(profileDoc), { status: 200 });
    if (url.endsWith("/shares/ed123")) return new Response(JSON.stringify(editionDoc), { status: 200 });
    return new Response("not found", { status: 404 });
  };

  try {
    const edition = await readPublicEdition("ed123", { fetchResponse: injectedFetch });
    assert.equal((edition as { title: string }).title, "Pinned Track");

    const fromEdition = await fromLink("https://share.omnisynth.music/project/@alice/pinned-track/ed123", undefined, { fetchResponse: injectedFetch });
    assert.equal(fromEdition.name, "Pinned Track");

    const prof = await producer("@alice", { fetchResponse: injectedFetch });
    assert.ok(prof);
    assert.equal(prof.handle, "alice");
    assert.equal(prof.tracks.length, 1);
    assert.equal(globalFetchCalls, 0, "global fetch must never be called when fetchResponse is provided");
    assert.equal(requestedUrls.length, 4);
  } finally {
    globalThis.fetch = origFetch;
  }

  // Static verification of Electron main, Electron artifacts, and CLI producer wiring.
  const mainSrc = readFileSync(resolve("electron/main.ts"), "utf8");
  assert.match(mainSrc, /setDittoBlockedLoopbackPorts\(/);
  assert.match(mainSrc, /setArtifactBlockedLoopbackPorts\(/);
  assert.match(mainSrc, /sessionApiBase\s*=\s*readDittoSession\(\)\.apiBaseUrl/);
  assert.match(mainSrc, /isBlockedLoopbackPortUrl\(sessionApiBase,\s*blockedPorts\)/);

  const artifactsSrc = readFileSync(resolve("electron/artifacts.ts"), "utf8");
  assert.match(artifactsSrc, /requestPinnedJson/);
  assert.match(artifactsSrc, /readPublicEdition\(id,\s*\{\s*fetchResponse:\s*pinnedArtifactsFetch\s*\}\)/);

  const cliMainSrc = readFileSync(resolve("cli/main.ts"), "utf8");
  assert.match(cliMainSrc, /producer\(positionals\[0\],\s*\{\s*fetchResponse:/);
});

test("Pass 103 (5): src/lib/run.ts guards cancellation and chat switches across engine.init, refreshProviders, playStarter, and perceive awaits", () => {
  const runSrc = readFileSync(resolve("src/lib/run.ts"), "utf8");
  assert.match(runSrc, /await engine\.init\(\);\s*if \(handle\.cancelled\) throw new Error\("cancelled"\);/);
  assert.match(runSrc, /if \(!starting\) await found;\s*if \(handle\.cancelled\) throw new Error\("cancelled"\);/);
  assert.match(runSrc, /await conversation\.begin\([^\n]+\);\s*if \(handle\.cancelled\) throw new Error\("cancelled"\);/);
  assert.match(runSrc, /if \(handle\.cancelled\) \{\s*engine\.stop\(\);\s*throw new Error\("cancelled"\);\s*\}/);
  assert.match(
    runSrc,
    /brief = await perceive\([^\n]+\);\s*if \(handle\.cancelled\) throw new Error\("cancelled"\);\s*if \(thread !== chats\.selected\(\)\) throw Error\(/,
  );
});
