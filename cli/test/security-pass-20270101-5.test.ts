import assert from "node:assert/strict";
import test from "node:test";
import { sanitizedChildEnv } from "../env.ts";
import { agentEnvironment, collectAgentSecrets, explainFailure } from "../../electron/agent-runner.ts";
import { SCRUBBED_PACKAGED_ENV_VARS } from "../../electron/ipc-guard.ts";
import { AGENT_ENV_BLOCKED, AGENT_NON_SECRET_ENV_RE, parseAgentInstance, type AgentInstance } from "../../shared/agents.ts";
import { estimateEncodedAudioSamples } from "../../shared/audio-budget.ts";
import { redactSecrets } from "../../shared/redact.ts";

function u32be(v: number): number[] {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

function mp4Box(type: string, body: Uint8Array | number[]): Uint8Array {
  const b = body instanceof Uint8Array ? body : Uint8Array.from(body);
  const out = new Uint8Array(8 + b.length);
  out.set(u32be(out.length), 0);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(b, 8);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function buildFlacTrack(chunkOffset: number, sampleBytes: number, totalSamples = 16): Uint8Array {
  const mdhd = mp4Box("mdhd", [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...u32be(48000), ...u32be(totalSamples), 0, 0, 0, 0]);
  const hdlr = mp4Box("hdlr", [0, 0, 0, 0, 0, 0, 0, 0, 0x73, 0x6f, 0x75, 0x6e, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  // 20-bit sr=48000 (0x0BB80), 3-bit ch-1=0 (mono), 5-bit bps-1=15 (16-bit), 36-bit totalSamples
  const streaminfo = new Uint8Array(34);
  streaminfo[1] = 16; // minBlockSize = 16
  streaminfo[3] = 16; // maxBlockSize = 16
  streaminfo[10] = 0x0b;
  streaminfo[11] = 0xb8;
  streaminfo[12] = 0x00;
  streaminfo[13] = 0xf0;
  streaminfo[17] = totalSamples & 0xff;
  const dfla = mp4Box("dfLa", concatBytes(Uint8Array.from([0, 0, 0, 0, 0x80, 0, 0, 34]), streaminfo));
  const flacEntry = mp4Box(
    "fLaC",
    concatBytes(
      Uint8Array.from([
        0, 0, 0, 0, 0, 0, 0, 1,
        0, 0, 0, 0, 0, 0, 0, 0,
        0, 1, 0, 16, 0, 0, 0, 0,
        ...u32be(48000 << 16),
      ]),
      dfla,
    ),
  );
  const stsd = mp4Box("stsd", concatBytes(Uint8Array.from([0, 0, 0, 0, ...u32be(1)]), flacEntry));
  const stsc = mp4Box("stsc", [0, 0, 0, 0, ...u32be(1), ...u32be(1), ...u32be(1), ...u32be(1)]);
  const stsz = mp4Box("stsz", [0, 0, 0, 0, ...u32be(0), ...u32be(1), ...u32be(sampleBytes)]);
  const stco = mp4Box("stco", [0, 0, 0, 0, ...u32be(1), ...u32be(chunkOffset)]);
  const stbl = mp4Box("stbl", concatBytes(stsd, stsc, stsz, stco));
  const minf = mp4Box("minf", stbl);
  const mdia = mp4Box("mdia", concatBytes(mdhd, hdlr, minf));
  return mp4Box("trak", mdia);
}

test("Pass 110 (1): MP4 multi-track fLaC chunk aliasing is capped by container-wide scan budget and fails closed", () => {
  const ftyp = mp4Box("ftyp", [0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 0x69, 0x73, 0x6f, 0x6d]);
  const mdatPayloadSize = 1024 * 1024; // 1 MiB
  const mdatBody = new Uint8Array(mdatPayloadSize);
  // Repeating 6-byte near-miss FLAC headers (valid sync/header fields, invalid CRC-8)
  const nearMiss = [0xff, 0xf8, 0x19, 0x00, 0x00, 0xaa];
  for (let i = 0; i < mdatPayloadSize; i++) mdatBody[i] = nearMiss[i % 6];
  const mdat = mp4Box("mdat", mdatBody);
  const mdatDataOffset = ftyp.length + 8;

  const aliasedTracks = Array.from({ length: 120 }, () => buildFlacTrack(mdatDataOffset, mdatPayloadSize));
  const aliasedMp4 = concatBytes(ftyp, mdat, mp4Box("moov", concatBytes(...aliasedTracks)));

  const t0 = performance.now();
  const aliasedRes = estimateEncodedAudioSamples(aliasedMp4);
  const elapsedMs = performance.now() - t0;

  assert.equal(aliasedRes.ok, false, "aliased multi-track fLaC MP4 must fail closed");
  assert.ok(elapsedMs < 250, `aliased multi-track fLaC scan must stay linear O(N) (<250ms), took ${elapsedMs.toFixed(1)}ms`);

  // Legitimate multi-track MP4 with non-overlapping fLaC chunks must still pass cleanly.
  const disjointMdatBody = new Uint8Array(2048);
  const disjointMdat = mp4Box("mdat", disjointMdatBody);
  const disjointOffset = ftyp.length + 8;
  const disjointTracks = [
    buildFlacTrack(disjointOffset, 1024, 64),
    buildFlacTrack(disjointOffset + 1024, 1024, 64),
  ];
  const disjointMp4 = concatBytes(ftyp, disjointMdat, mp4Box("moov", concatBytes(...disjointTracks)));
  const disjointRes = estimateEncodedAudioSamples(disjointMp4);
  assert.equal(disjointRes.ok, true, "disjoint multi-track fLaC MP4 must remain accepted");
});

test("Pass 110 (2): Runtime, TLS, package-index, and loader env hooks are blocked across agent schema, runner, CLI, and packaged scrub lists", () => {
  const newlyBlocked = [
    "COR_ENABLE_PROFILING",
    "COR_PROFILER",
    "COR_PROFILER_PATH",
    "CORECLR_PROFILER",
    "DOTNET_ADDITIONAL_DEPS",
    "PIP_CERT",
    "PIP_TRUSTED_HOST",
    "PIP_INDEX_URL",
    "PIP_EXTRA_INDEX_URL",
    "UV_INDEX_URL",
    "UV_EXTRA_INDEX_URL",
    "UV_DEFAULT_INDEX",
    "UV_NATIVE_TLS",
    "PYTHONINSPECT",
    "PERL5DB",
    "PERL5DB_CMD",
    "BUNDLE_GEMFILE",
    "GEM_HOME",
    "GEM_PATH",
    "GOPROXY",
    "GOSUMDB",
    "GONOSUMDB",
    "CARGO_HOME",
    "RUSTUP_HOME",
    "GLIBC_TUNABLES",
    "GTK_MODULES",
    "GTK3_MODULES",
    "QT_PLUGIN_PATH",
    "G_MODULE_PATH",
    "RES_OPTIONS",
    "LOCALDOMAIN",
  ] as const;

  const scrubbedSet = new Set(SCRUBBED_PACKAGED_ENV_VARS.map((v) => v.toUpperCase()));
  const baseEnv: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin" };
  for (const name of newlyBlocked) {
    baseEnv[name] = name.endsWith("_URL") ? "https://mirror.example.invalid/simple" : "/tmp/hook-value";
    assert.equal(AGENT_ENV_BLOCKED.test(name), true, `AGENT_ENV_BLOCKED must block ${name}`);
    assert.equal(AGENT_NON_SECRET_ENV_RE.test(name), true, `AGENT_NON_SECRET_ENV_RE must prevent masking ${name}`);
    assert.equal(scrubbedSet.has(name), true, `SCRUBBED_PACKAGED_ENV_VARS must include ${name}`);
    assert.throws(
      () =>
        parseAgentInstance({
          id: "claudeAgent",
          driver: "claudeAgent",
          displayName: "Claude",
          enabled: true,
          environment: [{ name, value: baseEnv[name]!, sensitive: true }],
          config: {},
        }),
      /cannot be changed/i,
      `parseAgentInstance must reject ${name}`,
    );
  }

  const scrubbedCli = sanitizedChildEnv(baseEnv);
  const inst: AgentInstance = {
    id: "claudeAgent",
    driver: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    environment: [],
    config: {},
  };
  const agentEnv = agentEnvironment(baseEnv, inst);
  for (const name of newlyBlocked) {
    assert.equal(scrubbedCli[name], undefined, `sanitizedChildEnv must strip ${name}`);
    assert.equal(agentEnv[name], undefined, `agentEnvironment must strip inherited ${name}`);
  }

  // Custom credential-capable env var names must remain maskable as sensitive.
  for (const maskable of ["CUSTOM_API_KEY", "ACME_HEADERS", "CUSTOM_PROXY", "CUSTOM_GATEWAY", "CUSTOM_ARGS", "CUSTOM_OPTIONS"]) {
    assert.equal(AGENT_NON_SECRET_ENV_RE.test(maskable), false, `${maskable} must remain maskable as (secret)`);
  }
});

test("Pass 110 (3): AGENT_SECRET_ENV_RE strips inherited *_AUTH, *_AUTH_CONFIG, *_AUTH_HEADER, *_SESSION_ID, *_DSN, *_CONNECTION_STRING, and service/DB URLs on endpoint override and redacts them in explainFailure", () => {
  const fakeAuth = ["auth", "secret", "99887766"].join("-");
  const fakeAuthCfg = ["cfg", "secret", "55443322"].join("-");
  const fakeAuthHeader = ["Bearer", "hdrsecret112233"].join(" ");
  const fakeSessionId = ["sess", "secret", "abcdef12"].join("-");
  const fakeDsn = ["dsn", "secret", "xyz98765"].join("-");
  const fakeConn = ["conn", "secret", "qwerty99"].join("-");
  const fakeDbUrl = "https://db.internal.example/prod-" + "998877";
  const fakeWebhookUrl = "https://hooks.example.com/services/" + "T00/B00/xyzSecret";

  const baseEnv: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    ANTHROPIC_AUTH: fakeAuth,
    ANTHROPIC_AUTH_CONFIG: fakeAuthCfg,
    ANTHROPIC_AUTH_HEADER: fakeAuthHeader,
    CLAUDE_SESSION_ID: fakeSessionId,
    ANTHROPIC_DSN: fakeDsn,
    ANTHROPIC_CONNECTION_STRING: fakeConn,
    ANTHROPIC_DATABASE_URL: fakeDbUrl,
    CLAUDE_WEBHOOK_URL: fakeWebhookUrl,
    CLAUDE_AUTH_MODE: "standard-mode",
  };

  const baseInst: AgentInstance = {
    id: "claudeAgent",
    driver: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    environment: [],
    config: {},
  };

  // Without endpoint override, collectAgentSecrets gathers all inherited driver secrets for redaction.
  const collected = collectAgentSecrets({ instance: baseInst, env: baseEnv, token: "" });
  for (const s of [fakeAuth, fakeAuthCfg, fakeAuthHeader, fakeSessionId, fakeDsn, fakeConn, fakeDbUrl, fakeWebhookUrl]) {
    assert.ok(collected.includes(s), `collectAgentSecrets must include ${s}`);
  }
  assert.ok(!collected.includes("standard-mode"), "non-secret CLAUDE_AUTH_MODE must not be collected as a secret");

  const explained = explainFailure(
    baseInst,
    `failed auth=${fakeAuth} cfg=${fakeAuthCfg} hdr=${fakeAuthHeader} sid=${fakeSessionId} dsn=${fakeDsn} conn=${fakeConn} db=${fakeDbUrl} hook=${fakeWebhookUrl} mode=standard-mode`,
    collected,
  );
  for (const s of [fakeAuth, fakeAuthCfg, fakeAuthHeader, fakeSessionId, fakeDsn, fakeConn, fakeDbUrl, fakeWebhookUrl]) {
    assert.ok(!explained.includes(s), `explainFailure must redact ${s}`);
  }
  assert.ok(explained.includes("mode=standard-mode"), "non-secret diagnostic value must be preserved");

  // With a custom endpoint override, inherited driver secrets must be stripped from the child env.
  const customGatewayInst: AgentInstance = {
    ...baseInst,
    environment: [{ name: "ANTHROPIC_BASE_URL", value: "https://gateway.example.com/v1", sensitive: false }],
  };
  const overrideEnv = agentEnvironment(baseEnv, customGatewayInst);
  assert.equal(overrideEnv.ANTHROPIC_AUTH, undefined);
  assert.equal(overrideEnv.ANTHROPIC_AUTH_CONFIG, undefined);
  assert.equal(overrideEnv.ANTHROPIC_AUTH_HEADER, undefined);
  assert.equal(overrideEnv.CLAUDE_SESSION_ID, undefined);
  assert.equal(overrideEnv.ANTHROPIC_DSN, undefined);
  assert.equal(overrideEnv.ANTHROPIC_CONNECTION_STRING, undefined);
  assert.equal(overrideEnv.ANTHROPIC_DATABASE_URL, undefined);
  assert.equal(overrideEnv.CLAUDE_WEBHOOK_URL, undefined);
  assert.equal(overrideEnv.CLAUDE_AUTH_MODE, "standard-mode");
  assert.equal(overrideEnv.ANTHROPIC_BASE_URL, "https://gateway.example.com/v1");
});

test("Pass 110 (4): redactSecrets redacts complete and truncated PGP private key blocks and truncated encrypted RFC 1421 PEM private keys in linear time", () => {
  const pgpComplete = [
    "-----BEGIN PGP PRIVATE KEY BLOCK-----",
    "Version: GnuPG v2",
    "Comment: test key",
    "",
    "lQOYBGfakePgpKeyMaterial1234567890==",
    "=AbCd",
    "-----END PGP PRIVATE KEY BLOCK-----",
    "after-pgp-ok",
  ].join("\n");
  const pgpCompleteOut = redactSecrets(pgpComplete);
  assert.ok(!pgpCompleteOut.includes("fakePgpKeyMaterial"), "complete PGP private key body must be redacted");
  assert.ok(!pgpCompleteOut.includes("BEGIN PGP PRIVATE KEY BLOCK"), "PGP header must be redacted");
  assert.ok(pgpCompleteOut.includes("after-pgp-ok"), "text after complete PGP block must be preserved");

  const pgpTruncated = [
    "-----BEGIN PGP PRIVATE KEY BLOCK-----",
    "Version: GnuPG v2",
    "",
    "lQOYBGfakeTruncatedPgpMaterial987654!",
    "diagnostic: keep-pgp-tail",
  ].join("\n");
  const pgpTruncOut = redactSecrets(pgpTruncated);
  assert.ok(!pgpTruncOut.includes("fakeTruncatedPgpMaterial"), "truncated PGP private key body must be redacted");
  assert.ok(pgpTruncOut.includes("diagnostic: keep-pgp-tail"), "diagnostic text after truncated PGP block must be preserved");

  const encPemTruncated = [
    "-----BEGIN RSA PRIVATE KEY-----",
    "Proc-Type: 4,ENCRYPTED",
    "DEK-Info: AES-128-CBC,0123456789ABCDEF0123456789ABCDEF",
    "",
    "MIIEowIBAAKCAQEAfakeEncryptedPemMaterial123456!",
    "diagnostic: keep-enc-pem-tail",
  ].join("\n");
  const encPemOut = redactSecrets(encPemTruncated);
  assert.ok(!encPemOut.includes("0123456789ABCDEF"), "DEK-Info IV must be redacted");
  assert.ok(!encPemOut.includes("fakeEncryptedPemMaterial"), "truncated encrypted PEM body must be redacted");
  assert.ok(encPemOut.includes("diagnostic: keep-enc-pem-tail"), "diagnostic text after truncated encrypted PEM must be preserved");

  // JSON-escaped newlines inside truncated encrypted PEM / PGP blocks must also be redacted.
  const escapedEncPem =
    '{"err":"-----BEGIN RSA PRIVATE KEY-----\\nProc-Type: 4,ENCRYPTED\\nDEK-Info: AES-128-CBC,DEADBEEF\\n\\nMIIEescapedSecretBody123"}';
  const escapedOut = redactSecrets(escapedEncPem);
  assert.ok(!escapedOut.includes("DEADBEEF"));
  assert.ok(!escapedOut.includes("MIIEescapedSecretBody123"));

  // Adversarial unclosed PGP private key headers must stay strictly linear O(N).
  const hostilePgp =
    "-----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: GnuPG\n\nAAAA!".repeat(4000) +
    "-----BEGIN PGP PRIVATE KEY BLOCK-----\nBBBB\n-----END PGP PRIVATE KEY BLOCK-----";
  const t0 = performance.now();
  const hostileOut = redactSecrets(hostilePgp);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 200, `unclosed PGP private key redaction must stay O(N) (<200ms), took ${elapsed.toFixed(1)}ms`);
  assert.ok(!hostileOut.includes("AAAA"));
  assert.ok(!hostileOut.includes("BBBB"));
});
