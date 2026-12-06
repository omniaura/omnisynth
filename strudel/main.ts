import { initStrudel, evaluate, hush, getAudioContext, getAnalyserById } from "@strudel/web";

type Pattern = { analyze(id: number): Pattern; queryArc(start: number, end: number): unknown[] };
const MAX_STRUDEL_CYCLE_EVENTS = 4096;
const BAND_RANGES: ReadonlyArray<readonly [number, number]> = [[1, 6], [6, 24], [24, 80], [80, 200]];
// Capture primordials before untrusted Strudel code runs in this frame.
const _isSafeInteger = Number.isSafeInteger;
const _isArray = Array.isArray;
const _MathSqrt = Math.sqrt;
const _clearInterval = clearInterval;

const DEV_PARENTS = new Set(["http://localhost:1420", "http://127.0.0.1:1420"]);
function initialReplyOrigin(): string {
  try {
    const refOrigin = document.referrer ? new URL(document.referrer).origin : "";
    if (DEV_PARENTS.has(refOrigin)) return refOrigin;
  } catch {
    /* ignore malformed referrer */
  }
  return "*";
}

let error: string | null = null;
let playing = false;
let generation = 0;
let events = 0;
let ready = false;
let commands: Promise<void> = Promise.resolve();
let replyOrigin = initialReplyOrigin();
const message = (value: Record<string, unknown>) => parent.postMessage({ channel: "omnisynth-strudel", operation: generation, ...value }, replyOrigin);
const state = () => ({ playing, error, events, audioContext: getAudioContext().state });
const initialization = initStrudel({
  editPattern: (pattern: Pattern) => pattern.analyze(1),
  beforeStart: () => getAudioContext().resume(),
  onToggle: (value: boolean) => { playing = value; },
  onUpdateState: (value: { error?: Error }) => { error = value.error?.message ?? null; },
  onEvalError: (value: Error) => { error = value.message; },
}).then(() => { ready = true; message({ type: "ready" }); });
void initialization.catch((value) => {
  error = value instanceof Error ? value.message : String(value);
  // Tell the parent now instead of letting it wait out its 15 s timeout.
  message({ type: "init-error", error });
});

let disposal: Promise<void> | undefined;
function dispose(): Promise<void> {
  return disposal ??= (async () => {
    generation = Number.MAX_SAFE_INTEGER;
    try { hush(); } catch { /* Initialization may still be pending. */ }
    playing = false;
    await getAudioContext().close();
  })();
}
// A pagehide that will be restored from the back-forward cache must keep the engine alive.
window.addEventListener("pagehide", (event) => {
  if (!event.persisted) void dispose().catch(() => {});
});
window.addEventListener("unload", () => void dispose().catch(() => {}));

// Only the app may drive this frame: its file:// window in production or the
// Vite dev server. The asset server's CSP frame-ancestors allows the same set,
// so no other page can embed the frame in the first place.
const TRUSTED_PARENTS = new Set(["file://", "null", "http://localhost:1420", "http://127.0.0.1:1420"]);

window.addEventListener("message", (event) => {
  if (event.source !== parent || !TRUSTED_PARENTS.has(event.origin) || event.data?.channel !== "omnisynth-strudel") return;
  if (DEV_PARENTS.has(event.origin)) replyOrigin = event.origin;
  const { id, action, code, operation } = event.data;
  if (!_isSafeInteger(id) || !_isSafeInteger(operation)) return;
  if (action === "dispose") {
    void dispose().then(() => message({ type: "disposed", id, ok: true }), () => message({ type: "disposed", id, ok: false }));
    return;
  }
  if (operation < generation) { message({ type: "reply", id, ok: false, error: "Superseded command." }); return; }
  generation = operation;
  const ticket = operation;
  // Evaluations stay serialized so stale completion can hush its own result
  // before newer playback starts. Stop bypasses the queue to hush immediately.
  const run = async () => {
  try {
    await initialization;
    if (ticket !== generation) throw new Error("Superseded by a newer transport command.");
    if (action === "stop") { hush(); playing = false; }
    else if (action === "evaluate") {
      if (typeof code !== "string" || !code.trim() || code.length > 32000) throw new Error("Use 1–32,000 characters of Strudel code.");
      if (ticket !== generation) throw new Error("Superseded by a newer transport command.");
      error = null;
      await getAudioContext().resume();
      if (ticket !== generation) throw new Error("Superseded by a newer transport command.");
      const pattern = await evaluate(code, true) as Pattern | undefined;
      if (ticket !== generation) { hush(); playing = false; message({ type: "reply", id, ok: false, error: "Superseded by a newer transport command." }); return; }
      if (error || !pattern || typeof pattern.queryArc !== "function") { hush(); playing = false; throw new Error(error || "Code did not produce a Strudel pattern."); }
      // Probe a 1/32-cycle slice first so runaway fast()/setcps() patterns are stopped before querying a full cycle.
      const probe = pattern.queryArc(0, 1 / 32);
      if (!_isArray(probe) || probe.length > MAX_STRUDEL_CYCLE_EVENTS / 32) {
        hush();
        playing = false;
        throw new Error(`Pattern exceeds safety limit (maximum ${MAX_STRUDEL_CYCLE_EVENTS} events per cycle).`);
      }
      const haps = pattern.queryArc(0, 1);
      if (!_isArray(haps) || haps.length > MAX_STRUDEL_CYCLE_EVENTS) {
        hush();
        playing = false;
        throw new Error(`Pattern exceeds safety limit (maximum ${MAX_STRUDEL_CYCLE_EVENTS} events per cycle).`);
      }
      events = haps.length;
    } else throw new Error("Unknown Strudel action.");
    message({ type: "reply", id, ok: true, state: state() });
  } catch (value) {
    const failure = value instanceof Error ? value.message : String(value);
    if (ticket === generation) error = failure;
    message({ type: "reply", id, ok: false, error: failure, state: ready ? state() : undefined });
  }
  };
  if (action === "stop") void run();
  else commands = commands.catch(() => {}).then(run);
});

const samples = new Float32Array(1024);
const spectrum = new Uint8Array(512);
let meter: ReturnType<typeof setInterval> | undefined;
meter = setInterval(() => {
  if (disposal) { if (meter !== undefined) _clearInterval(meter); return; }
  if (!ready) return;
  const node = getAnalyserById(1, 1024);
  if (!node) return;
  node.getFloatTimeDomainData(samples);
  node.getByteFrequencyData(spectrum);
  let energy = 0;
  for (let i = 0; i < samples.length; i++) energy += samples[i] * samples[i];
  const bands: number[] = [];
  for (let b = 0; b < BAND_RANGES.length; b++) {
    const lo = BAND_RANGES[b][0];
    const hi = BAND_RANGES[b][1];
    let sum = 0;
    for (let i = lo; i < hi; i++) sum += spectrum[i];
    bands[b] = sum / (hi - lo) / 255;
  }
  message({ type: "meter", rms: _MathSqrt(energy / samples.length), bands, ...state() });
}, 100);
