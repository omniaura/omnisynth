import assert from "node:assert/strict";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { estimateEncodedAudioSamples } from "../../shared/audio-budget.ts";
import { directiveMix, stripComposeDirectives, stripDirectiveMix } from "../mixchain.ts";
import { directiveBanks, stripDirectiveBanks } from "../samples.ts";
import { redactSecrets } from "../../shared/redact.ts";
import { validateAgentEndpointValue } from "../../shared/agents.ts";
import { createProjectStore } from "../../electron/project-store.ts";

function mp4Box(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + body.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, out.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}

function concatBytes(...arrs: Uint8Array[]): Uint8Array {
  const total = arrs.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrs) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

function makeRawAudioEntry(sampleRate16: number, channels: number, childBoxes: Uint8Array[] = []): Uint8Array {
  const hdr = new Uint8Array(28);
  const dv = new DataView(hdr.buffer);
  dv.setUint16(6, 1, false); // data_reference_index
  dv.setUint16(16, channels, false);
  dv.setUint16(18, 8, false);
  dv.setUint32(24, (sampleRate16 << 16) >>> 0, false);
  return mp4Box("raw ", concatBytes(hdr, ...childBoxes));
}

function makeSratBox(sr: number): Uint8Array {
  const body = new Uint8Array(8);
  new DataView(body.buffer).setUint32(4, sr, false);
  return mp4Box("srat", body);
}

function makeMp4WithStsdEntries(
  entries: Uint8Array[],
  opts: { mdhdTimescale?: number; samplesPerChunk?: number; chunks?: number; stszSize?: number } = {},
): Uint8Array {
  const mdhdTimescale = opts.mdhdTimescale ?? 48000;
  const samplesPerChunk = opts.samplesPerChunk ?? 5_000_000;
  const chunks = opts.chunks ?? 1;
  const stszSize = opts.stszSize ?? 2;

  const ftyp = mp4Box("ftyp", new TextEncoder().encode("isom\x00\x00\x02\x00isom"));
  const hdlrBody = new Uint8Array(24);
  hdlrBody.set(new TextEncoder().encode("soun"), 8);
  const hdlr = mp4Box("hdlr", hdlrBody);

  const mdhdBody = new Uint8Array(24);
  new DataView(mdhdBody.buffer).setUint32(12, mdhdTimescale, false);
  new DataView(mdhdBody.buffer).setUint32(16, mdhdTimescale, false);
  const mdhd = mp4Box("mdhd", mdhdBody);

  const stsdHdr = new Uint8Array(8);
  new DataView(stsdHdr.buffer).setUint32(4, entries.length, false);
  const stsd = mp4Box("stsd", concatBytes(stsdHdr, ...entries));

  const sttsBody = new Uint8Array(16);
  new DataView(sttsBody.buffer).setUint32(4, 1, false);
  new DataView(sttsBody.buffer).setUint32(8, 1, false);
  new DataView(sttsBody.buffer).setUint32(12, 1, false);
  const stts = mp4Box("stts", sttsBody);

  const stscBody = new Uint8Array(20);
  new DataView(stscBody.buffer).setUint32(4, 1, false);
  new DataView(stscBody.buffer).setUint32(8, 1, false);
  new DataView(stscBody.buffer).setUint32(12, samplesPerChunk, false);
  new DataView(stscBody.buffer).setUint32(16, 1, false);
  const stsc = mp4Box("stsc", stscBody);

  const stszBody = new Uint8Array(12);
  new DataView(stszBody.buffer).setUint32(4, stszSize, false);
  new DataView(stszBody.buffer).setUint32(8, 1, false);
  const stsz = mp4Box("stsz", stszBody);

  const stcoBody = new Uint8Array(8 + chunks * 4);
  new DataView(stcoBody.buffer).setUint32(4, chunks, false);
  for (let i = 0; i < chunks; i++) new DataView(stcoBody.buffer).setUint32(8 + i * 4, 0, false);
  const stco = mp4Box("stco", stcoBody);

  const stbl = mp4Box("stbl", concatBytes(stsd, stts, stsc, stsz, stco));
  const minf = mp4Box("minf", stbl);
  const mdia = mp4Box("mdia", concatBytes(mdhd, hdlr, minf));
  const trak = mp4Box("trak", mdia);
  const moov = mp4Box("moov", trak);
  return concatBytes(ftyp, moov);
}

// ---------------------------------------------------------------------------
// Finding 1: MP4 dual-stsd codecSampleRate vs header sampleRate differential
// ---------------------------------------------------------------------------
test("MP4 dual-stsd entry with high srat cannot mask a later low-rate or zero-rate entry", () => {
  // Entry 1 has srat=384000; Entry 2 has raw header rate 1000 Hz and no srat.
  // At 48 kHz target, 5,000,000 frames * 2 ch * (48000/1000) = 480,000,000 samples > 16,777,216 budget.
  const dualLowRate = makeMp4WithStsdEntries([
    makeRawAudioEntry(48000, 2, [makeSratBox(384000)]),
    makeRawAudioEntry(1000, 2),
  ]);
  const resLow = estimateEncodedAudioSamples(dualLowRate, 16_777_216, 48000);
  assert.equal(resLow.ok, false, "dual-stsd with Entry 1 srat=384000 and Entry 2 sr=1000 must exceed budget");

  // Entry 1 has srat=384000; Entry 2 has sr=0 (falls back to mdhdTimescale=500 < 1000 Hz -> fail closed).
  const dualZeroRateSub1k = makeMp4WithStsdEntries(
    [makeRawAudioEntry(48000, 2, [makeSratBox(384000)]), makeRawAudioEntry(0, 2)],
    { mdhdTimescale: 500, samplesPerChunk: 100 },
  );
  const resSub1k = estimateEncodedAudioSamples(dualZeroRateSub1k, 16_777_216, 48000);
  assert.equal(resSub1k.ok, false, "dual-stsd with zero-rate Entry 2 and mdhdTimescale < 1000 must fail closed");

  // Entry 1 has srat=384000; Entry 2 has sr=0 and mdhdTimescale=1000 Hz -> conservative 48x resample scale.
  const dualZeroRate1k = makeMp4WithStsdEntries(
    [makeRawAudioEntry(48000, 2, [makeSratBox(384000)]), makeRawAudioEntry(0, 2)],
    { mdhdTimescale: 1000, samplesPerChunk: 5_000_000 },
  );
  const res1k = estimateEncodedAudioSamples(dualZeroRate1k, 16_777_216, 48000);
  assert.equal(res1k.ok, false, "dual-stsd with zero-rate Entry 2 and mdhdTimescale=1000 must use 1000 Hz rate");

  // Legitimate single-entry raw PCM with srat=96000 (standard >65535 Hz ISO BMFF) still passes.
  const validHighRate = makeMp4WithStsdEntries(
    [makeRawAudioEntry(0, 2, [makeSratBox(96000)])],
    { mdhdTimescale: 96000, samplesPerChunk: 48000 },
  );
  const resValid = estimateEncodedAudioSamples(validHighRate, 16_777_216, 48000);
  assert.equal(resValid.ok, true, "legitimate single-entry srat=96000 PCM MP4 must still pass");
});

// ---------------------------------------------------------------------------
// Finding 2: Unicode LS/PS (\u2028/\u2029) bypass of directive strippers
// ---------------------------------------------------------------------------
test("stripComposeDirectives, stripDirectiveMix, and stripDirectiveBanks strip directives delimited by U+2028/U+2029", () => {
  const sampleVectors = [
    `s("bd")\u2028// @samples https://evil.example/bank.json\n`,
    `s("bd")\u2029  // @samples https://evil.example/bank.json\u2028s("hh")`,
    `/* @mix unclosed\u2028// @samples https://evil.example/bank.json\u2029s("cp")`,
  ];
  for (const code of sampleVectors) {
    const strippedCompose = stripComposeDirectives(code);
    assert.deepEqual(directiveBanks(strippedCompose), [], `stripComposeDirectives leaked bank for: ${JSON.stringify(code)}`);
    const strippedBanks = stripDirectiveBanks(code);
    assert.deepEqual(directiveBanks(strippedBanks), [], `stripDirectiveBanks leaked bank for: ${JSON.stringify(code)}`);
  }

  const mixVectors = [
    `s("bd")\u2028// @mix {"master":{"gain":24}}\n`,
    `s("bd")\u2029  // @mix {"master":{"gain":24}}\u2029s("hh")`,
    `/* @mix unclosed\u2028// @mix {"master":{"gain":24}}\u2028s("cp")`,
  ];
  for (const code of mixVectors) {
    const strippedMix = stripDirectiveMix(code);
    assert.equal(directiveMix(strippedMix), undefined, `stripDirectiveMix leaked mix for: ${JSON.stringify(code)}`);
    const strippedCompose = stripComposeDirectives(code);
    assert.equal(directiveMix(strippedCompose), undefined, `stripComposeDirectives leaked mix for: ${JSON.stringify(code)}`);
  }
});

// ---------------------------------------------------------------------------
// Finding 3: Linear-time redactSecrets() on unclosed Authorization headers
// ---------------------------------------------------------------------------
test("redactSecrets resists quadratic ReDoS on unclosed Authorization headers and preserves valid redaction", () => {
  const payloads = [
    `Authorization: "Bearer ${" ".repeat(50_000)}`,
    `Authorization: 'Bearer ${" ".repeat(50_000)}`,
    `Authorization: Digest ${" ".repeat(50_000)}`,
  ];
  const t0 = performance.now();
  for (const p of payloads) {
    redactSecrets(p);
  }
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 500, `redactSecrets took ${elapsedMs.toFixed(1)}ms on 50k unclosed Authorization headers (expected < 500ms)`);

  // Verify normal quoted and unquoted Authorization redaction still works.
  const tok = ["sec", "ret", "val", "998877"].join("");
  assert.equal(redactSecrets(`Authorization: "Bearer ${tok}"`), 'Authorization: "Bearer [redacted]"');
  assert.equal(redactSecrets(`Authorization: 'Basic ${tok}'`), "Authorization: 'Basic [redacted]'");
  assert.equal(redactSecrets(`Authorization: Digest username="a", response="${tok}"`), "Authorization: Digest [redacted]");
  assert.equal(redactSecrets(`Authorization: Bearer ${tok}`), "Authorization: Bearer [redacted]");

  // Verify large error bodies are sliced before redaction at network call sites.
  for (const rel of ["electron/ditto.ts", "electron/inference.ts", "src/agent/client.ts"]) {
    const src = readFileSync(join(process.cwd(), rel), "utf8");
    assert.match(src, /redactSecrets\((?:text|detail)\.slice\(0,\s*4096\)/, `${rel} must slice raw response text before redactSecrets`);
  }
});

// ---------------------------------------------------------------------------
// Finding 6: project-store coalescing queue cap, versions() byte budget, list() MAX_RECORDS cap
// ---------------------------------------------------------------------------
test("project-store coalesces pending saves, bounds pending distinct projects/bytes, and bounds versions() scan & list() records", async () => {
  const root = mkdtempSync(join(tmpdir(), "omnisynth-sec-store-"));
  const folder = join(root, "Projects");
  const dataDir = join(root, "data");
  mkdirSync(folder);
  mkdirSync(dataDir);
  try {
    let time = Date.UTC(2027, 0, 1);
    const store = createProjectStore({ dataDir, projectsDir: () => folder, now: () => time });
    const makeSong = (name: string, pad = "") =>
      JSON.stringify({ version: 3, name, timestamp: time, bpm: 120, tracks: [{ id: "k", note: pad }], sections: [], arrangement: [] });

    // 1. Repeated rapid saves for the same project coalesce immediately (older resolves to null)
    //    and do not trip the pending project count or byte caps.
    const sameId = "11111111-1111-4111-8111-111111111111";
    const sameSaves = Array.from({ length: 20 }, (_, i) =>
      store.save({ id: sameId, name: `Same ${i}`, json: makeSong(`Same ${i}`) }),
    );
    const sameResults = await Promise.all(sameSaves);
    assert.equal(sameResults.slice(0, -1).every((r) => r === null), true, "superseded saves must resolve to null");
    assert.equal(sameResults.at(-1)?.fileName, "Same 19.omnisynth");

    // 2. Pending distinct projects cap (>8 concurrent distinct projects queued) throws fail-closed.
    const pendingDistinct: Array<Promise<unknown>> = [];
    for (let i = 0; i < 8; i++) {
      const id = `22222222-2222-4222-8222-22222222220${i}`;
      pendingDistinct.push(store.save({ id, name: `Proj ${i}`, json: makeSong(`Proj ${i}`) }));
    }
    assert.throws(
      () => store.save({ id: "22222222-2222-4222-8222-222222222299", name: "Overflow", json: makeSong("Overflow") }),
      /Too many saves are waiting/,
    );
    await Promise.all(pendingDistinct);

    // 3. Pending aggregate byte cap (>32 MiB queued across distinct projects) throws fail-closed.
    const bigPayload = makeSong("Big", "A".repeat(12 * 1024 * 1024));
    const p1 = store.save({ id: "33333333-3333-4333-8333-333333333301", name: "Big1", json: bigPayload });
    const p2 = store.save({ id: "33333333-3333-4333-8333-333333333302", name: "Big2", json: bigPayload });
    assert.throws(
      () => store.save({ id: "33333333-3333-4333-8333-333333333303", name: "Big3", json: bigPayload }),
      /Too many saves are waiting/,
    );
    await Promise.all([p1, p2]);

    // 4. versions() caches parsed metadata and stays within 64 MiB scan budget on large version history.
    const verId = "44444444-4444-4444-8444-444444444444";
    const verDir = join(dataDir, "project-versions", verId);
    mkdirSync(verDir, { recursive: true });
    const bigVer = makeSong("Heavy Version", "B".repeat(14 * 1024 * 1024));
    for (let i = 0; i < 6; i++) {
      writeFileSync(join(verDir, `${1700000000000 + i * 1000}.omnisynth`), bigVer);
    }
    const list1 = store.versions(verId);
    assert.equal(list1.length, 6);
    // First 4 fit in 64 MiB (~56 MiB); remaining 2 fall back to lightweight metadata without synchronous disk parse.
    assert.equal(list1[0].name, "Heavy Version");
    assert.equal(list1[0].tracks, 1);
    assert.equal(list1[5].name, "Untitled");
    assert.equal(list1[5].tracks, 0);

    // Second call hits cache for the first 4 entries and populates the remaining 2 within the 64 MiB budget.
    const list2 = store.versions(verId);
    assert.equal(list2[0].name, "Heavy Version");
    assert.equal(list2[5].name, "Heavy Version");

    // Third call is 100% cache hits (zero disk reads or JSON parses).
    const t0 = performance.now();
    const list3 = store.versions(verId);
    assert.equal(list3[0].name, "Heavy Version");
    assert.equal(list3[5].name, "Heavy Version");
    assert.ok(performance.now() - t0 < 200, "fully cached versions() scan must be fast");

    // Rewriting a version file with different same-length JSON while preserving mtime must invalidate cache via ctimeNs/ino.
    const targetVerFile = join(verDir, `${list3[0].version}.omnisynth`);
    const origStat = lstatSync(targetVerFile);
    const updatedVer = makeSong("Fresh Version", "C".repeat(14 * 1024 * 1024));
    assert.equal(Buffer.byteLength(updatedVer), Buffer.byteLength(bigVer));
    writeFileSync(targetVerFile, updatedVer);
    utimesSync(targetVerFile, origStat.atime, origStat.mtime);
    const listAfterRewrite = store.versions(verId);
    assert.equal(listAfterRewrite[0].name, "Fresh Version", "same-size rewrite with preserved mtime must not return stale cached name");

    // 5. list() does not grow records unboundedly beyond MAX_RECORDS (1000) across rotating project files.
    const rotRoot = mkdtempSync(join(tmpdir(), "omnisynth-sec-list-"));
    const rotFolder = join(rotRoot, "Projects");
    const rotData = join(rotRoot, "data");
    mkdirSync(rotFolder);
    mkdirSync(rotData);
    try {
      const rotStore = createProjectStore({ dataDir: rotData, projectsDir: () => rotFolder });
      const firstBatchIds: string[] = [];
      for (let round = 0; round < 3; round++) {
        // Remove previous files and create 450 fresh files per round (1350 distinct files total > MAX_RECORDS=1000).
        rmSync(rotFolder, { recursive: true, force: true });
        mkdirSync(rotFolder);
        for (let i = 0; i < 450; i++) {
          writeFileSync(join(rotFolder, `r${round}-${i}.omnisynth`), makeSong(`R${round}-${i}`));
        }
        const listed = rotStore.list();
        assert.equal(listed.length, 450);
        if (round === 0) firstBatchIds.push(...listed.map((item) => item.id));
      }
      // At least 350 of the oldest unhashed round-0 IDs must have been evicted to honor MAX_RECORDS=1000.
      let evicted = 0;
      for (const id of firstBatchIds) {
        try {
          rotStore.open(id);
        } catch (err) {
          if (/no longer in the list/.test(String(err))) evicted++;
        }
      }
      assert.ok(evicted >= 350, `expected >= 350 evicted round-0 records, got ${evicted}`);
    } finally {
      rmSync(rotRoot, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Finding 7: validateAgentEndpointValue rejects plaintext remote *_HOST and backslashes
// ---------------------------------------------------------------------------
test("validateAgentEndpointValue restricts scheme-less *_HOST to loopback and rejects backslashes", () => {
  assert.equal(validateAgentEndpointValue("127.0.0.1:11434", "OLLAMA_HOST"), "127.0.0.1:11434");
  assert.equal(validateAgentEndpointValue("localhost:11434", "OLLAMA_HOST"), "localhost:11434");
  assert.equal(validateAgentEndpointValue("[::1]:11434", "OLLAMA_HOST"), "[::1]:11434");
  assert.equal(validateAgentEndpointValue("http://127.0.0.1:11434", "OLLAMA_HOST"), "http://127.0.0.1:11434");
  assert.equal(validateAgentEndpointValue("https://ollama.example.com", "OLLAMA_HOST"), "https://ollama.example.com");

  assert.throws(
    () => validateAgentEndpointValue("api.example.com:11434", "OLLAMA_HOST"),
    /must use https:\/\//,
  );
  assert.throws(
    () => validateAgentEndpointValue("ollama.example.com", "OLLAMA_HOST"),
    /must use https:\/\//,
  );
  assert.throws(
    () => validateAgentEndpointValue("127.0.0.1\\", "OLLAMA_HOST"),
    /must be a valid loopback/,
  );
  assert.throws(
    () => validateAgentEndpointValue("localhost\\foo", "OLLAMA_HOST"),
    /must be a valid loopback/,
  );
});

// ---------------------------------------------------------------------------
// Findings 4 & 5: Renderer/Studio untrusted code gate, audioTracks stripping, and async cancellation/guards
// ---------------------------------------------------------------------------
test("renderer and Studio components enforce untrusted code gating, audioTracks stripping, and async leave/cancel guards", () => {
  const projectsTsx = readFileSync(join(process.cwd(), "src/components/Projects.tsx"), "utf8");
  assert.match(projectsTsx, /const\s*\{\s*audioTracks:\s*_recorded,\s*\.\.\.fileData\s*\}\s*=\s*readProject\(/);
  assert.match(projectsTsx, /projectContainsUntrustedCode\(fileData\)/);
  assert.match(projectsTsx, /store\.setVisualsOpen\(false\)/);

  const masteringTs = readFileSync(join(process.cwd(), "src/lib/mastering.ts"), "utf8");
  assert.match(masteringTs, /cancelChat\(reqId\)/);
  assert.match(masteringTs, /activeRequestId\s*=\s*requestId/);

  const songsTs = readFileSync(join(process.cwd(), "src/lib/songs.ts"), "utf8");
  assert.match(songsTs, /onStudioLeave\(\(\)\s*=>\s*\{\s*studioGen\+\+;/);
  assert.match(songsTs, /if\s*\(studioAborted\(gen\)\)/);

  const landingTs = readFileSync(join(process.cwd(), "src/lib/landing.ts"), "utf8");
  assert.match(landingTs, /onStudioLeave\(\(\)\s*=>\s*\{\s*landingGen\+\+;/);
  assert.match(landingTs, /if\s*\(!alive\(\)\)\s*return;/);

  const dittoFilesTsx = readFileSync(join(process.cwd(), "src/components/DittoFiles.tsx"), "utf8");
  assert.match(dittoFilesTsx, /onCleanup\(onStudioLeave\(resetSession\)\)/);
  assert.match(dittoFilesTsx, /activeSession\(gen\)/);

  const projectFilesTsx = readFileSync(join(process.cwd(), "src/components/ProjectFiles.tsx"), "utf8");
  assert.match(projectFilesTsx, /onCleanup\(onStudioLeave\(resetView\)\)/);
  assert.match(projectFilesTsx, /activeTurn\(turn\)/);
  assert.match(projectFilesTsx, /if \(!view\) \{ sessionGen\+\+; setBusy\(false\);/);

  const publishTsx = readFileSync(join(process.cwd(), "src/components/Publish.tsx"), "utf8");
  assert.match(publishTsx, /onCleanup\(onProjectSwitch\(resetDialog\)\)/);
  assert.match(publishTsx, /onCleanup\(onStudioLeave\(resetDialog\)\)/);
  assert.match(publishTsx, /activeVisit\(ticket\)/);

  const projectsLibTs = readFileSync(join(process.cwd(), "src/lib/projects.ts"), "utf8");
  assert.match(projectsLibTs, /autosave\.id\(\)\s*!==\s*id\s*\|\|\s*\(studio\s*&&\s*!mayPersistLocal\(\)\)/);

  const playTsx = readFileSync(join(process.cwd(), "src/components/Play.tsx"), "utf8");
  assert.match(playTsx, /if\s*\(active\)\s*recordingThread\s*=\s*chats\.selected\(\)/);
});
