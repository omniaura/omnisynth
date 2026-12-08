/**
 * Shared Strudel / Superdough / Soundfonts global and Pattern.prototype lockdown
 * for untrusted Strudel code in both the desktop Strudel iframe (`strudel/main.ts`)
 * and the headless CLI render page (`cli/render-page/main.ts`).
 *
 * Keeping a single canonical allow/block list prevents drift or typos between the
 * two runtimes and ensures `@strudel/core`'s `strudelScope` mirror object is
 * sanitized alongside `globalThis`.
 */

const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ReflectDeleteProperty = Reflect.deleteProperty;

/**
 * Globals injected by `@strudel/core`, `@strudel/webaudio` (`superdough`), and
 * `@strudel/soundfonts` that would allow untrusted music code to:
 * - Recover blocked globals through `@strudel/core`'s `strudelScope` mirror object
 * - Start or mutate REPL schedulers/clocks directly (bypassing query/CPS/stop bounds)
 * - Leak or replace the host `AudioContext` / `SuperdoughAudioController` (including
 *   via `gainNode().context`, `getClockBridge().audioContext`, or audio-node factories)
 * - Connect raw audio or dynamic `AudioWorklet` processors (`rawdsp`, `dspWorklet`,
 *   `registerWorklet`, `loadWorklets`) directly to destination
 * - Redirect soundfont base URLs (`setSoundfontUrl`), hijack sample-prefix fetchers
 *   (`registerSamplesPrefix`), or poison/wipe the global sound/effect registries
 * - Mutate DOM/UI state (`backgroundImage`, `cleanupUi`, `draw*`) or enumerate devices
 */
export const BLOCKED_STRUDEL_GLOBALS: readonly string[] = [
  // Scope mirror object populated by evalScope() with live references to every export
  "strudelScope",
  // REPL, evaluator, scheduler, and clock controls
  "evaluate",
  "evalScope",
  "repl",
  "webaudioRepl",
  "Cyclist",
  "ClockCollator",
  "ClockBridge",
  "getClockBridge",
  "createClock",
  "renderPatternAudio",
  "setPattern",
  "getPattern",
  "setCpsFunc",
  "setTriggerFunc",
  "getTriggerFunc",
  "getTrigger",
  "setScheduleFunc",
  "getScheduleFunc",
  "getSchedule",
  "setIsStarted",
  "setTime",
  "setClockTime",
  "setStringParser",
  "reset_state",
  "reset_timelines",
  // AudioContext, controller, direct output, and AudioNode factories that call getAudioContext()
  "getAudioDevices",
  "getAudioContext",
  "getAudioContextCurrentTime",
  "setAudioContext",
  "setDefaultAudioContext",
  "getSuperdoughAudioController",
  "setSuperdoughAudioController",
  "superdough",
  "superdoughTrigger",
  "webaudioOutput",
  "connectToDestination",
  "webAudioTimeout",
  "scheduleAtTime",
  "ensureMinimalOutput",
  "releaseAudioNode",
  "cleanupOnEnd",
  "onceEnded",
  "initAudio",
  "initAudioOnFirstClick",
  "onTriggerSample",
  "onTriggerSynth",
  "gainNode",
  "createFilter",
  "drywet",
  "effectSend",
  "applyFM",
  "applyParameterModulators",
  "connectBusModulator",
  "connectEnvelope",
  "connectLFO",
  "getOscillator",
  "getCompressor",
  "getDistortion",
  "getEnvelope",
  "getLfo",
  "getParamADSR",
  "getParamLfo",
  "getPitchEnvelope",
  "getVibratoOscillator",
  "getZZFX",
  "waveformN",
  "reverseBuffer",
  // Worklet & raw DSP surfaces (including historical/variant spellings)
  "dspWorklet",
  "dough",
  "doughTrigger",
  "doughsamples",
  "getWorklet",
  "registerWorklet",
  "registerWorklets",
  "loadWorklet",
  "loadWorklets",
  "rawdsp",
  "rawdspOutput",
  // Soundfont URL redirection & direct AudioContext triggers
  "setSoundfontUrl",
  "loadSoundfont",
  "startPresetNote",
  "getFontBufferSource",
  "registerSoundfonts",
  // Sample-map fetchers, buffer loaders, global sound/effect registries, and loggers
  "fetchSampleMap",
  "loadBuffer",
  "getLoadedBuffer",
  "getCachedBuffer",
  "getSampleBuffer",
  "getSampleBufferSource",
  "processSampleMap",
  "registerSampleSource",
  "registerSamplesPrefix",
  "registerSound",
  "registerSynthSounds",
  "registerZZFXSounds",
  "registerChainEffect",
  "registerWaveTable",
  "resetGlobalEffects",
  "resetLoadedSounds",
  "resetSeenKeys",
  "setMultiChannelOrbits",
  "setGainCurve",
  "setLogger",
  "errorLogger",
  "logger",
  "soundMap",
  "getSound",
  "soundAlias",
  "tables",
  // DOM/UI/analyser helpers
  "backgroundImage",
  "cleanupUi",
  "drawTimeScope",
  "drawFrequencyScope",
  "drawLine",
  "analysers",
  "analysersData",
  "getAnalyserById",
  "getAnalyzerData",
];

/**
 * Pattern.prototype methods that auto-start playback, wire raw worklets/DSP to
 * destination, or trigger soundfont notes directly on the host AudioContext.
 */
export const BLOCKED_STRUDEL_PATTERN_METHODS: readonly string[] = [
  "play",
  "supradough",
  "dough",
  "rawdsp",
  "soundfont",
];

const blockedPatternNoop = function (this: unknown) {
  return this;
};

function lockGlobalUndefined(target: Record<string, unknown>, name: string): void {
  const existing = _ObjectGetOwnPropertyDescriptor(target, name);
  if (existing?.configurable === false && existing.writable === false && existing.value === undefined) return;
  _ObjectDefineProperty(target, name, {
    value: undefined,
    writable: false,
    configurable: false,
    enumerable: false,
  });
}

export interface StrudelLockdownOptions {
  /** Global object to lock down (defaults to `globalThis`; overrideable for isolated unit tests). */
  target?: Record<string, unknown>;
  /** Pattern.prototype to lock `.play()` / `.supradough()` / `.dough()` / `.rawdsp()` / `.soundfont()` / `.then`. */
  patternProto?: Record<string, unknown> | null;
  /** Additional global names to lock to `undefined` alongside `BLOCKED_STRUDEL_GLOBALS`. */
  extraBlockedGlobals?: readonly string[];
  /** Wrapped replacements to mirror into `strudelScope` (or delete if omitted) so raw upstream functions are never retained. */
  sanitizedScopeOverrides?: Record<string, unknown>;
}

/**
 * Lock down `Pattern.prototype` playback/DSP/soundfont/then surfaces before or after
 * Strudel initialization. Safe to call multiple times (idempotent).
 */
export function lockdownStrudelPatternPrototype(patternProto: Record<string, unknown> | null | undefined): void {
  if (!patternProto) return;
  for (let i = 0; i < BLOCKED_STRUDEL_PATTERN_METHODS.length; i++) {
    const method = BLOCKED_STRUDEL_PATTERN_METHODS[i];
    const existing = _ObjectGetOwnPropertyDescriptor(patternProto, method);
    if (existing?.configurable === false && existing.writable === false && existing.value === blockedPatternNoop) continue;
    _ObjectDefineProperty(patternProto, method, {
      configurable: false,
      writable: false,
      enumerable: false,
      value: blockedPatternNoop,
    });
  }
  const existingThen = _ObjectGetOwnPropertyDescriptor(patternProto, "then");
  if (!(existingThen?.configurable === false && existingThen.writable === false && existingThen.value === undefined)) {
    _ObjectDefineProperty(patternProto, "then", {
      value: undefined,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }
}

/**
 * Strip all blocked globals from both `globalThis` and `@strudel/core`'s `strudelScope`
 * mirror object, lock `globalThis.strudelScope` to `undefined`, and lock dangerous
 * `Pattern.prototype` methods.
 */
export function lockdownStrudelScope(opts: StrudelLockdownOptions = {}): void {
  const target = opts.target ?? (globalThis as Record<string, unknown>);
  const scopeObj = target.strudelScope;
  const extra = opts.extraBlockedGlobals ?? [];

  if (scopeObj && typeof scopeObj === "object") {
    const scopeRec = scopeObj as Record<string, unknown>;
    for (let i = 0; i < BLOCKED_STRUDEL_GLOBALS.length; i++) {
      _ReflectDeleteProperty(scopeRec, BLOCKED_STRUDEL_GLOBALS[i]);
    }
    for (let i = 0; i < extra.length; i++) {
      _ReflectDeleteProperty(scopeRec, extra[i]);
    }
    if (opts.sanitizedScopeOverrides) {
      for (const [k, v] of Object.entries(opts.sanitizedScopeOverrides)) {
        scopeRec[k] = v;
      }
    }
  }

  for (let i = 0; i < BLOCKED_STRUDEL_GLOBALS.length; i++) {
    lockGlobalUndefined(target, BLOCKED_STRUDEL_GLOBALS[i]);
  }
  for (let i = 0; i < extra.length; i++) {
    lockGlobalUndefined(target, extra[i]);
  }

  if (opts.patternProto) {
    lockdownStrudelPatternPrototype(opts.patternProto);
  }
}
