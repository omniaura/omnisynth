/**
 * Shared Strudel / Superdough / Soundfonts global and Pattern.prototype lockdown
 * for untrusted Strudel code in both the desktop Strudel iframe (`strudel/main.ts`)
 * and the headless CLI render page (`cli/render-page/main.ts`).
 *
 * Keeping a single canonical allow/block list prevents drift or typos between the
 * two runtimes and ensures `@strudel/core`'s `strudelScope` mirror object is
 * sanitized alongside `globalThis`.
 */

const _Number = Number;
const _isFinite = Number.isFinite;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathTrunc = Math.trunc;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectHasOwn = Object.hasOwn;
const _ObjectKeys = Object.keys;
const _ReflectApply = Reflect.apply;
const _ReflectDeleteProperty = Reflect.deleteProperty;
const _StringToLowerCase = String.prototype.toLowerCase;
const _StringSplit = String.prototype.split;
const _Set = Set;
const _SetHas = Set.prototype.has;
const _WeakSet = WeakSet;
const _WeakSetHas = WeakSet.prototype.has;
const _WeakSetAdd = WeakSet.prototype.add;

/** Maximum additive harmonic partial count allowed for Strudel synth waveforms before `waveformN` allocation. */
export const MAX_STRUDEL_SYNTH_PARTIALS = 4096;
/** Maximum total duration (seconds) synthesized in JS by Superdough ZZFX `buildSamples` before `createBuffer`. */
export const MAX_STRUDEL_ZZFX_SECONDS = 20;

/** Hap control keys that trigger dynamic `new Function` evaluation inside Superdough's preloaded AudioWorklets. */
export const BLOCKED_STRUDEL_HAP_KEYS: readonly string[] = [
  "workletSrc",
  "workletInputs",
  "byteBeatExpression",
  "bbexpr",
  "byteBeatStartTime",
  "bbst",
];

const BLOCKED_HAP_KEY_SET = new _Set<string>(BLOCKED_STRUDEL_HAP_KEYS);
const SYNTH_PARTIAL_SOUNDS = new _Set<string>(["triangle", "tri", "square", "sqr", "sawtooth", "saw", "user"]);
const ZZFX_SOUNDS = new _Set<string>(["zzfx", "z_sine", "z_sawtooth", "z_triangle", "z_square", "z_tan", "z_noise"]);
const ZZFX_TIME_INDICES: readonly [number, number][] = [
  [3, 0],   // attack
  [4, 0],   // sustain
  [5, 0.1], // release
  [16, 0],  // delay
  [18, 0],  // decay
];
const wrappedSoundTriggers = new _WeakSet<object>();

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
  // Worklet & raw DSP surfaces (including historical/variant spellings and dynamic worklet evaluators)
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
  "compileKabel",
  "worklet",
  "bbexpr",
  "byteBeatExpression",
  "byteBeatStartTime",
  "bbst",
  // Persistent Superdough / Strudel default & registry mutators
  "setDefault",
  "setDefaultValue",
  "setDefaultValues",
  "resetDefaults",
  "resetDefaultValues",
  "setVersionDefaults",
  "registerControl",
  "registerMultiControl",
  "registerLanguage",
  "registerWidgetType",
  "setDefaultJoin",
  "noises",
  "distortionAlgorithms",
  "multiChannelOrbits",
  "voicingRegistry",
  "addVoicings",
  "registerVoicings",
  "resetVoicings",
  "setDefaultVoicings",
  "setVoicingRange",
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
  "worklet",
  "bbexpr",
  "byteBeatExpression",
  "byteBeatStartTime",
  "bbst",
];

const blockedPatternNoop = function (this: unknown) {
  return this;
};

const silentUndefinedGetter = function (): undefined {
  return undefined;
};
const silentNoopSetter = function (_value: unknown): void {
  /* intentionally ignored */
};

/**
 * Globals that `@strudel/web`'s `repl.evaluate()` re-assigns via `evalScope(...)` on
 * every evaluation; locking them as non-configurable no-op accessors keeps them
 * permanently `undefined` without breaking strict-mode `window[k] = v` inside `@strudel/web`.
 */
const SILENT_WRITE_BLOCKED_GLOBALS = new _Set<string>(["compileKabel"]);

function lockGlobalUndefined(target: Record<string, unknown>, name: string): void {
  const existing = _ObjectGetOwnPropertyDescriptor(target, name);
  if (_ReflectApply(_SetHas, SILENT_WRITE_BLOCKED_GLOBALS, [name])) {
    if (existing?.configurable === false && existing.get === silentUndefinedGetter && existing.set === silentNoopSetter) {
      return;
    }
    _ObjectDefineProperty(target, name, {
      get: silentUndefinedGetter,
      set: silentNoopSetter,
      configurable: false,
      enumerable: false,
    });
    return;
  }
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
      const name = BLOCKED_STRUDEL_GLOBALS[i];
      if (_ReflectApply(_SetHas, SILENT_WRITE_BLOCKED_GLOBALS, [name])) {
        lockGlobalUndefined(scopeRec, name);
      } else {
        _ReflectDeleteProperty(scopeRec, name);
      }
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

function normalizeSoundKey(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  const parts = _ReflectApply(_StringSplit, raw, [":"]) as string[];
  return _ReflectApply(_StringToLowerCase, parts[0] ?? "", []) as string;
}

function resolveEffectiveSoundName(value: Record<string, unknown>, explicitSoundName?: string): string | null {
  if (explicitSoundName) {
    return normalizeSoundKey(explicitSoundName);
  }
  const raw = value.s ?? value.sound;
  const key = raw == null
    ? (value.note != null || value.freq != null || value.n != null ? "triangle" : null)
    : normalizeSoundKey(raw);
  if (value.bank && !(key && _ReflectApply(_SetHas, SYNTH_PARTIAL_SOUNDS, [key]))) return null;
  return key;
}

function clampPartialsValue(raw: unknown): unknown {
  if (raw === undefined || raw === null) return raw;
  if (typeof raw === "object") {
    const rawLen = _Number((raw as { length?: unknown }).length);
    if (!_isFinite(rawLen) || rawLen <= 0) return [];
    const len = _MathMin(MAX_STRUDEL_SYNTH_PARTIALS, _MathTrunc(rawLen));
    const copy: number[] = new Array(len);
    for (let i = 0; i < len; i++) {
      const v = _Number((raw as Record<number, unknown>)[i]);
      copy[i] = _isFinite(v) ? v : 0;
    }
    return copy;
  }
  const n = _Number(raw);
  if (!_isFinite(n) || n <= 0) return 0;
  return _MathMin(MAX_STRUDEL_SYNTH_PARTIALS, _MathTrunc(n));
}

function clampZzfxParamsArray(raw: unknown): Array<number | undefined> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const rawLen = _Number((raw as { length?: unknown }).length);
  if (!_isFinite(rawLen) || rawLen <= 0) return [];
  const len = _MathMin(20, _MathTrunc(rawLen));
  const out: Array<number | undefined> = new Array(len);
  for (let i = 0; i < len; i++) {
    const entry = (raw as Record<number, unknown>)[i];
    if (entry === undefined) {
      out[i] = undefined;
    } else {
      const n = _Number(entry);
      out[i] = _isFinite(n) ? n : undefined;
    }
  }
  let total = 0;
  for (let i = 0; i < ZZFX_TIME_INDICES.length; i++) {
    const [idx, fallback] = ZZFX_TIME_INDICES[i];
    if (idx < len && out[idx] !== undefined) {
      const clamped = _MathMax(0, _MathMin(MAX_STRUDEL_ZZFX_SECONDS, out[idx]!));
      out[idx] = clamped;
      total += clamped;
    } else {
      total += fallback;
    }
  }
  if (total > MAX_STRUDEL_ZZFX_SECONDS) {
    const scale = MAX_STRUDEL_ZZFX_SECONDS / total;
    for (let i = 0; i < ZZFX_TIME_INDICES.length; i++) {
      const [idx] = ZZFX_TIME_INDICES[i];
      if (idx < len && out[idx] !== undefined && out[idx]! > 0) {
        out[idx] = out[idx]! * scale;
      }
    }
  }
  return out;
}

function clampNonNegativeDuration(raw: unknown, fallback: number): number {
  const n = _Number(raw);
  if (!_isFinite(n)) return fallback;
  return _MathMax(0, _MathMin(MAX_STRUDEL_ZZFX_SECONDS, n));
}

function clampZzfxControlTimings(out: Record<string, unknown>): void {
  const hasAttack = out.attack !== undefined;
  const hasDecay = out.decay !== undefined;
  const hasRelease = out.release !== undefined;
  const hasZdelay = out.zdelay !== undefined;
  const hasDuration = out.duration !== undefined;

  let attack = hasAttack ? clampNonNegativeDuration(out.attack, 0) : 0;
  let decay = hasDecay ? clampNonNegativeDuration(out.decay, 0) : 0;
  let release = hasRelease ? clampNonNegativeDuration(out.release, 0.1) : 0.1;
  let zdelay = hasZdelay ? clampNonNegativeDuration(out.zdelay, 0) : 0;
  let duration = hasDuration ? clampNonNegativeDuration(out.duration, 0.2) : 0.2;

  const total = _MathMax(duration, attack + decay) + release + zdelay;
  if (total > MAX_STRUDEL_ZZFX_SECONDS) {
    const scale = MAX_STRUDEL_ZZFX_SECONDS / total;
    attack *= scale;
    decay *= scale;
    release *= scale;
    zdelay *= scale;
    duration *= scale;
  }

  if (hasAttack) out.attack = attack;
  if (hasDecay) out.decay = decay;
  if (hasRelease) out.release = release;
  if (hasZdelay) out.zdelay = zdelay;
  if (hasDuration) out.duration = duration;
}

/**
 * Return a sanitized shallow copy of a Strudel hap value before handing it to
 * Superdough:
 * - Strips dynamic AudioWorklet evaluation keys (`workletSrc`, `workletInputs`,
 *   `byteBeatExpression`, `bbexpr`, `byteBeatStartTime`, `bbst`) and shadows
 *   any inherited values on `Object.prototype`
 * - Clamps `partials` (and `n` on additive synth waveforms) to `MAX_STRUDEL_SYNTH_PARTIALS`
 *   before `waveformN` allocates `Float32Array`s
 * - Bounds ZZFX `zzfx` parameter arrays and `attack`/`decay`/`release`/`zdelay`/`duration`
 *   so `buildSamples` cannot allocate unbounded JS arrays before `createBuffer`
 */
export function sanitizeStrudelHapValue(
  value: Record<string, unknown>,
  explicitSoundName?: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const keys = _ObjectKeys(value);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === "__proto__" || _ReflectApply(_SetHas, BLOCKED_HAP_KEY_SET, [k])) continue;
    out[k] = value[k];
  }
  // Shadow any blocked control key inherited from a poisoned prototype (e.g. Object.prototype.workletSrc).
  for (let i = 0; i < BLOCKED_STRUDEL_HAP_KEYS.length; i++) {
    const k = BLOCKED_STRUDEL_HAP_KEYS[i];
    if (out[k] !== undefined) {
      _ObjectDefineProperty(out, k, {
        value: undefined,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }

  const effectiveSound = resolveEffectiveSoundName(out, explicitSoundName);
  if (out.partials !== undefined) {
    out.partials = clampPartialsValue(out.partials);
  }
  if (effectiveSound && _ReflectApply(_SetHas, SYNTH_PARTIAL_SOUNDS, [effectiveSound]) && out.n !== undefined) {
    out.n = clampPartialsValue(out.n);
  }
  if (out.zzfx !== undefined) {
    const clampedZzfx = clampZzfxParamsArray(out.zzfx);
    if (clampedZzfx === undefined) {
      _ReflectDeleteProperty(out, "zzfx");
    } else {
      out.zzfx = clampedZzfx;
    }
  }
  if (effectiveSound && _ReflectApply(_SetHas, ZZFX_SOUNDS, [effectiveSound])) {
    clampZzfxControlTimings(out);
  }
  return out;
}

export interface SuperdoughSoundMapLike {
  get(): Record<string, unknown>;
  set(next: Record<string, unknown>): void;
}

/**
 * Harden Superdough's registered `soundMap`:
 * - Removes `bytebeat` so `ByteBeatProcessor`'s `new Function` AudioWorklet evaluator
 *   cannot be invoked by untrusted Strudel patterns
 * - Wraps ZZFX (`zzfx`, `z_*`) and additive synth waveform (`sawtooth`, `square`,
 *   `triangle`, `user`, aliases) triggers so resolved hap values (including slow-pattern
 *   `duration`) are always sanitized prior to JS-heap pre-allocation
 *
 * Idempotent and safe to call repeatedly.
 */
export function hardenSuperdoughSoundMap(soundMapObj: SuperdoughSoundMapLike | null | undefined): void {
  if (!soundMapObj || typeof soundMapObj.get !== "function" || typeof soundMapObj.set !== "function") return;
  const current = soundMapObj.get();
  if (!current || typeof current !== "object") return;
  const next: Record<string, unknown> = {};
  const keys = _ObjectKeys(current);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const lower = _ReflectApply(_StringToLowerCase, key, []) as string;
    if (lower === "bytebeat") continue;
    const entry = current[key];
    if (
      entry &&
      typeof entry === "object" &&
      (_ReflectApply(_SetHas, ZZFX_SOUNDS, [lower]) || _ReflectApply(_SetHas, SYNTH_PARTIAL_SOUNDS, [lower]))
    ) {
      const rec = entry as { onTrigger?: (...args: unknown[]) => unknown; data?: unknown };
      const orig = rec.onTrigger;
      if (typeof orig === "function" && !_ReflectApply(_WeakSetHas, wrappedSoundTriggers, [orig])) {
        const wrapped = function (this: unknown, t: unknown, val: unknown, onended: unknown, cps: unknown) {
          const safeVal = val && typeof val === "object" ? sanitizeStrudelHapValue(val as Record<string, unknown>, lower) : val;
          return _ReflectApply(orig, this, [t, safeVal, onended, cps]);
        };
        _ReflectApply(_WeakSetAdd, wrappedSoundTriggers, [wrapped]);
        const wrappedEntry: Record<string, unknown> = {};
        const entryKeys = _ObjectKeys(rec);
        for (let j = 0; j < entryKeys.length; j++) {
          const ek = entryKeys[j];
          if (_ObjectHasOwn(rec, ek)) wrappedEntry[ek] = (rec as Record<string, unknown>)[ek];
        }
        wrappedEntry.onTrigger = wrapped;
        next[key] = wrappedEntry;
        continue;
      }
    }
    next[key] = entry;
  }
  soundMapObj.set(next);
}
