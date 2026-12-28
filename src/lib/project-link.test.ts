import { test } from "node:test";
import assert from "node:assert/strict";
import { fromLink, projectLink, readProject, site, type Project } from "../../shared/project";

const song: Project = {
  name: "夜 · sunrise", version: 3, timestamp: 123, bpm: 127, timeSignature: [7,8], key: "C", scale: "minor",
  tracks: [], sections: [], arrangement: [], customPatches: [], macros: { lift: 0.2 },
  visuals: "osc().out()", strudel: { code: 's("sine")', selected: true, tempo: { bpm: 128, beats: 3.5 } },
};
test("editable project shares round trip through the CLI and browser codec", async () => {
  const link = await projectLink(song);
  assert.equal(new URL(link).pathname, "/project/");
  assert.deepEqual(await fromLink(link), song);
  assert.deepEqual(readProject(JSON.stringify(song)), song);
});
test("refuse unrelated hosts, query redirects, malformed or oversized projects", async () => {
  for (const value of [site + ".example/project/song", site + "/project/song?url=x", site + "/project/#p=broken", "x".repeat(48001)]) {
    await assert.rejects(fromLink(value));
  }
  assert.throws(() => readProject('{"version":4}'));
  assert.throws(() => readProject(JSON.stringify({...song, visuals:"a".repeat(32001)})));
});

test("same-title editions route by ID and only credit the issuing service", async () => {
  const { editionLink, parseProjectLink } = await import("../../shared/project");
  const first = editionLink("alice","Night Relay","take-A");
  const second = editionLink("bob","Night Relay","take-B");
  assert.notEqual(first,second);
  assert.notEqual(first,editionLink("alice","Night Relay","take-C"));
  assert.throws(()=>parseProjectLink(first+"?x=1"));
  assert.throws(()=>parseProjectLink(first+"/more"));
  const original = globalThis.fetch;
  let issuer = "omnisynth-15ab81";
  globalThis.fetch = async (url, init) => {
    assert.equal(url,"https://api.heyditto.ai/app-artifacts/v1/shares/take-A");
    assert.equal(init?.credentials,"omit");
    return Response.json({clientId:issuer, handle:"newalice", title:"Night Relay", format:"music.omnisynth.project",data:song});
  };
  try {
    let url = "";
    assert.deepEqual(await fromLink(first.replace("@alice","@bob"), info=>{url=info.url}),song);
    assert.equal(url,editionLink("newalice","Night Relay","take-A"));
    issuer="other";
    await assert.rejects(fromLink(first),/edition/);
  } finally { globalThis.fetch=original; }
});

test("Pass 84: editionLink guards non-string handle/title and fromLink rejects malformed/bidi edition handles", async () => {
  const { editionLink } = await import("../../shared/project");
  assert.equal(
    editionLink(undefined as unknown as string, undefined as unknown as string, "take-A"),
    site + "/project/@producer/track/take-A",
  );
  assert.equal(
    editionLink("bad handle\u202e", "Night Relay", "take-A"),
    site + "/project/@producer/night-relay/take-A",
  );
  const first = editionLink("alice", "Night Relay", "take-A");
  const original = globalThis.fetch;
  try {
    for (const badHandle of ["alice\u202e", "alice\nfake", "alice bob", "a".repeat(129), ""]) {
      globalThis.fetch = async () =>
        Response.json({
          clientId: "omnisynth-15ab81",
          handle: badHandle,
          title: "Night Relay",
          format: "music.omnisynth.project",
          data: song,
        });
      await assert.rejects(fromLink(first), /edition/, `must reject malformed handle ${JSON.stringify(badHandle)}`);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("producer pages only credit verified public links and never list private files", async () => {
  const { producer, producerUrl } = await import("../../shared/producer");
  const { editionLink } = await import("../../shared/project");
  const original = globalThis.fetch;
  const urls: string[] = [];
  const link = (id:string) => editionLink("alice","Typed title",id);
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    urls.push(url);
    assert.equal(init?.credentials,"omit");
    if (url.endsWith("/profiles/alice")) return Response.json({
      handle:"Alice", bio:"Live", links:[link("one"),link("one"),link("other"),link("gone"),
        "https://example.org/",site+"/project/example"].map(url=>({title:"link",url})),
    });
    if (url.endsWith("/gone")) return new Response(null,{status:404});
    return Response.json({clientId:"omnisynth-15ab81",handle:url.endsWith("/one")?"alice":"bob",
      title:"Actual title",format:"music.omnisynth.project",data:song});
  };
  try {
    assert.equal(producerUrl("@Alice"), site+"/@alice");
    assert.throws(() => producerUrl("../alice"));
    const result = await producer("@Alice");
    assert.deepEqual(result?.tracks,[{title:"Actual title",bpm:127,url:editionLink("alice","Actual title","one")}]);
    assert.equal(result?.unavailable,2);
    assert.deepEqual(urls,["profiles/alice","shares/one","shares/other","shares/gone"].map(path=>"https://api.heyditto.ai/app-artifacts/v1/"+path));
  } finally { globalThis.fetch=original; }
});

test("Pass 88: parseProjectLink rejects leading dot/dash handles and producer/readPublicEdition enforce byte, schema, and sequential fetch bounds", async () => {
  const { parseProjectLink, editionLink, readPublicEdition } = await import("../../shared/project");
  const { producer, MAX_PROFILE_BYTES } = await import("../../shared/producer");

  for (const bad of ["..", ".", ".alice", "-alice"]) {
    assert.throws(
      () => parseProjectLink(`${site}/project/@${bad}/track/take-A`),
      /OmniSynth project link/,
      `parseProjectLink must reject handle ${JSON.stringify(bad)}`,
    );
  }

  const original = globalThis.fetch;
  try {
    // Oversized profile response (> MAX_PROFILE_BYTES) rejected before JSON parsing.
    globalThis.fetch = async () =>
      new Response("x".repeat(MAX_PROFILE_BYTES + 16), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    await assert.rejects(producer("@alice"), /exceeded maximum size/);

    // Oversized bio (> 4000 chars) rejected by schema.
    globalThis.fetch = async () =>
      Response.json({ handle: "alice", bio: "a".repeat(4001), links: [] });
    await assert.rejects(producer("@alice"));

    // Profile without a bio field succeeds cleanly.
    globalThis.fetch = async () =>
      Response.json({ handle: "alice", links: [] });
    const noBio = await producer("@alice");
    assert.equal(noBio?.handle, "alice");
    assert.equal(noBio?.bio, undefined);

    // Oversized edition response rejected by readPublicEdition.
    globalThis.fetch = async () =>
      new Response("{}", {
        status: 200,
        headers: { "content-length": String(20 * 1024 * 1024) },
      });
    await assert.rejects(readPublicEdition("take-A"), /exceeded maximum size/);

    // Featured editions must be fetched sequentially (max in-flight = 1) to bound peak memory.
    let inFlight = 0;
    let maxInFlight = 0;
    const links = ["a1", "a2", "a3"].map((id) => ({ title: id, url: editionLink("alice", id, id) }));
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/profiles/alice")) {
        return Response.json({ handle: "alice", bio: "ok", links });
      }
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return Response.json({
        clientId: "omnisynth-15ab81",
        handle: "alice",
        title: "Track",
        format: "music.omnisynth.project",
        data: song,
      });
    };
    const p = await producer("@alice");
    assert.equal(p?.tracks.length, 3);
    assert.equal(maxInFlight, 1, "producer() must fetch featured editions sequentially");
  } finally {
    globalThis.fetch = original;
  }
});

test("fromLink strips inbound audioTracks references and audio-deck generates CSPRNG ids", async () => {
  const { editionLink } = await import("../../shared/project");
  const withAudio = {
    ...song,
    audioTracks: [{ id: "voice", name: "Voice", volume: 0, pan: 0, muted: false, solo: false, clips: [{ id: "c1", take: "local-take-id", start: 0, offset: 0, duration: 4 }] }],
  } as Project;
  const portable = await projectLink(withAudio);
  const parsedPortable = await fromLink(portable);
  assert.equal("audioTracks" in parsedPortable, false, "portable link must strip inbound audioTracks");

  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      Response.json({
        clientId: "omnisynth-15ab81",
        handle: "alice",
        title: "Track",
        format: "music.omnisynth.project",
        data: withAudio,
      });
    const parsedEdition = await fromLink(editionLink("alice", "Track", "ed1"));
    assert.equal("audioTracks" in parsedEdition, false, "edition link must strip inbound audioTracks");
  } finally {
    globalThis.fetch = original;
  }

  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const deckSrc = readFileSync(resolve(process.cwd(), "src/engine/audio-deck.ts"), "utf8");
  assert.match(deckSrc, /crypto\.randomUUID\(\)/);
  assert.equal(deckSrc.includes("Math.random()"), false, "audio-deck must not use Math.random() for take/clip IDs");
});

test("Pass 93: sanitizeToneShareProject drops hidden unreviewed visuals and inactive Strudel code for Listen remixes", async () => {
  const { sanitizeToneShareProject } = await import("../../shared/project");
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");

  const smuggled: Project = {
    ...song,
    visuals: "osc(999).out() // unreviewed attacker visuals",
    strudel: { code: 'samples("https://attacker.example/s.json"); s("bd")', selected: false },
    audioTracks: [{ id: "t1", name: "Mic", volume: 0, pan: 0, muted: false, solo: false, clips: [] }],
  };
  const clean = sanitizeToneShareProject(smuggled, "osc().out()");
  assert.equal(clean.visuals, "osc().out()");
  assert.deepEqual(clean.strudel, { code: "", selected: false });
  assert.equal("audioTracks" in clean, false);
  assert.equal(clean.name, smuggled.name);
  assert.equal(clean.bpm, smuggled.bpm);

  const listenSrc = readFileSync(resolve(process.cwd(), "src/components/Listen.tsx"), "utf8");
  assert.match(listenSrc, /share\(\{\s*toneOnly:\s*true\s*\}\)/);
});
