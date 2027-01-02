/**
 * Primordial-safe Web Audio allocation caps, pre-decode container sample estimation,
 * and live Strudel cycle onset deduplication shared by desktop Strudel (`strudel/main.ts`)
 * and headless CLI renders (`cli/render-page/main.ts`).
 */

import {
  estimateWorkletPayloadBytes,
  isProtectedWorkletPort,
  MAX_WORKLET_PROCESSOR_OPTIONS_BYTES,
  registerProtectedWorkletPort,
  registerWorkletPortBridge,
  sanitizeUntrustedStructuredClone,
  unregisterWorkletPortBridge,
} from "./graphics-budget.ts";

// 32M float32 samples (~128 MiB) live budget: covers ~6 min stereo @ 44.1 kHz while blocking GiB audio OOMs.
export const MAX_UNTRUSTED_AUDIO_SAMPLES = 32_000_000;
// Keep aligned with MAX_ASSET_BYTES in cli/samples.ts: fetched audio assets up to this limit must be decodable.
export const MAX_DECODE_INPUT_BYTES = 50 * 1024 * 1024;
export const MAX_DELAY_SECONDS = 20;
export const DELAY_MIN_ACCOUNTED_CHANNELS = 8;
export const CONVOLVER_IR_SAMPLE_MULTIPLIER = 4;
export const MAX_PERIODIC_WAVE_LENGTH = 65_536;
export const MAX_WAVESHAPER_CURVE_LENGTH = 262_144;
export const MAX_AUDIOPARAM_CURVE_LENGTH = 262_144;
export const MAX_AUDIOPARAM_CURVE_EVENTS = 65_536;
export const MAX_AUDIOPARAM_TIMELINE_EVENTS = 262_144;
export const ANALYSER_FFT_SAMPLE_MULTIPLIER = 4;
export const SCRIPT_PROCESSOR_BUFFER_MULTIPLIER = 2;
export const AUDIOPARAM_SCALAR_EVENT_SAMPLES = 12;
export const AUDIOPARAM_SCALAR_EVENT_BLOCK = 64;
export const AUDIO_WORKLET_NODE_SAMPLES_PER_CHANNEL = 4096;
export const MAX_AUDIO_WORKLET_NODE_BUSES = 32;
export const MAX_AUDIO_WORKLET_NODE_PARAMS = 64;
export const AUDIO_WORKLET_NODE_SAMPLES_PER_PARAM = 1024;
export const MAX_LIVE_AUDIO_CONTEXTS = 8;
export const MAX_LIVE_OFFLINE_AUDIO_CONTEXTS = 16;
export const HRTF_PANNER_NODE_SAMPLES = 16_384;
export const HRTF_DATABASE_SAMPLES = 1_500_000;
export const MAX_HRTF_SAMPLE_RATES = 4;

// Capture primordials at module load before any untrusted Strudel code can tamper with globals or prototypes.
const _Number = Number;
const _String = String;
const _Boolean = Boolean;
const _RangeError = RangeError;
const _TypeError = TypeError;
const _Error = Error;
const _Set = Set;
const _SetAdd = Set.prototype.add;
const _SetHas = Set.prototype.has;
const _SetValues = Set.prototype.values;
const _SetIterNext = (Object.getPrototypeOf(new Set().values()) as { next: () => IteratorResult<unknown> }).next;
const _StringIndexOf = String.prototype.indexOf;
const _ObjectToString = Object.prototype.toString;
const _isFinite = Number.isFinite;
const _ArrayIsArray = Array.isArray;
const _ArrayBufferIsView = ArrayBuffer.isView;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathAbs = Math.abs;
const _MathCeil = Math.ceil;
const _MathFloor = Math.floor;
const _MathFround = Math.fround;
const _MathPow = Math.pow;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectSetPrototypeOf = Object.setPrototypeOf;
const _ObjectKeys = Object.keys;
const _ObjectPreventExtensions = Object.preventExtensions;
const _Proxy = Proxy;
const _ReflectApply = Reflect.apply;
const _ReflectConstruct = Reflect.construct;
const _ReflectOwnKeys = Reflect.ownKeys;
const _Uint8Array = Uint8Array;
const _Uint32Array = Uint32Array;
const _u8Subarray = Uint8Array.prototype.subarray;
const _DataView = DataView;
const _dvGetFloat64 = DataView.prototype.getFloat64;
const _Float32Array = typeof Float32Array === "function" ? Float32Array : undefined;
const _Float64Array = typeof Float64Array === "function" ? Float64Array : undefined;
const _SymbolIterator = Symbol.iterator;
const _SymbolHasInstance = Symbol.hasInstance;
const _ArrayBufferProto = ArrayBuffer.prototype;
const _abByteLengthGet = _ObjectGetOwnPropertyDescriptor(_ArrayBufferProto, "byteLength")?.get;
const _typedArrayProto = typeof Uint8Array !== "undefined" ? (_ObjectGetPrototypeOf(Uint8Array.prototype) as object | null) : null;
const _typedArrayLenGet = _typedArrayProto ? _ObjectGetOwnPropertyDescriptor(_typedArrayProto, "length")?.get : undefined;
const _BaseAudioContextWorkletGet =
  typeof BaseAudioContext !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(BaseAudioContext.prototype, "audioWorklet")?.get
    : undefined;
const _Promise = Promise;
const _PromiseReject = Promise.reject.bind(Promise);
const _PromiseResolve = Promise.resolve.bind(Promise);
const _PromiseThen = Promise.prototype.then;
const _ReflectDeleteProperty = Reflect.deleteProperty;

/**
 * Invoke native `Promise.prototype.then` while temporarily shadowing own `constructor: undefined`
 * so ECMA-262 `SpeciesConstructor(promise, %Promise%)` returns `%Promise%` directly without
 * reading `Promise[Symbol.species]` or `Promise.prototype.constructor`.
 */
function safePromiseThen<T, R1 = T, R2 = never>(
  promise: PromiseLike<T>,
  onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null,
  onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
): Promise<R1 | R2> {
  let shadowed = false;
  let prevDesc: PropertyDescriptor | undefined;
  let hadOwn = false;
  try {
    if (promise && typeof promise === "object") {
      prevDesc = _ObjectGetOwnPropertyDescriptor(promise, "constructor");
      hadOwn = prevDesc !== undefined;
      if (!prevDesc || prevDesc.configurable !== false) {
        try {
          _ObjectDefineProperty(promise, "constructor", {
            value: undefined,
            configurable: true,
            writable: true,
            enumerable: false,
          });
          shadowed = true;
        } catch {
          /* non-extensible promise */
        }
      }
    }
    return _ReflectApply(_PromiseThen, promise, [onFulfilled, onRejected]) as Promise<R1 | R2>;
  } finally {
    if (shadowed) {
      try {
        if (hadOwn && prevDesc) {
          _ObjectDefineProperty(promise, "constructor", prevDesc);
        } else {
          _ReflectDeleteProperty(promise, "constructor");
        }
      } catch {
        /* ignore */
      }
    }
  }
}
const _EventTargetAddListener =
  typeof EventTarget !== "undefined"
    ? (_ObjectGetOwnPropertyDescriptor(EventTarget.prototype, "addEventListener")?.value as
        | ((type: string, listener: EventListenerOrEventListenerObject, options?: AddEventListenerOptions) => void)
        | undefined)
    : undefined;
const _EventTargetRemoveListener =
  typeof EventTarget !== "undefined"
    ? (_ObjectGetOwnPropertyDescriptor(EventTarget.prototype, "removeEventListener")?.value as
        | ((type: string, listener: EventListenerOrEventListenerObject, options?: EventListenerOptions) => void)
        | undefined)
    : undefined;
const _EventIsTrustedGet: ((this: Event) => boolean) | null = (() => {
  if (typeof Event === "undefined") return null;
  const protoGet = _ObjectGetOwnPropertyDescriptor(Event.prototype, "isTrusted")?.get;
  if (typeof protoGet === "function") return protoGet as (this: Event) => boolean;
  try {
    const instGet = _ObjectGetOwnPropertyDescriptor(new Event("x"), "isTrusted")?.get;
    if (typeof instGet === "function") return instGet as (this: Event) => boolean;
  } catch {
    /* ignore */
  }
  return null;
})();
const isTrustedAudioEvent = (ev: unknown): boolean => {
  if (!ev || typeof ev !== "object") return false;
  if (_EventIsTrustedGet) {
    try {
      return _ReflectApply(_EventIsTrustedGet, ev, []) === true;
    } catch {
      return false;
    }
  }
  return false;
};
const _OacRenderedBufferGet =
  typeof OfflineAudioCompletionEvent !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(OfflineAudioCompletionEvent.prototype, "renderedBuffer")?.get
    : undefined;
const _MessageChannel = typeof MessageChannel === "function" ? MessageChannel : undefined;
const _MessageChannelPort1Get =
  _MessageChannel ? _ObjectGetOwnPropertyDescriptor(_MessageChannel.prototype, "port1")?.get : undefined;
const _MessageChannelPort2Get =
  _MessageChannel ? _ObjectGetOwnPropertyDescriptor(_MessageChannel.prototype, "port2")?.get : undefined;
const _MessagePortPostMessage =
  typeof MessagePort !== "undefined"
    ? (_ObjectGetOwnPropertyDescriptor(MessagePort.prototype, "postMessage")?.value as
        | ((message: unknown, transfer?: unknown[]) => void)
        | undefined)
    : undefined;
const _MessagePortStart =
  typeof MessagePort !== "undefined"
    ? (_ObjectGetOwnPropertyDescriptor(MessagePort.prototype, "start")?.value as (() => void) | undefined)
    : undefined;
const _MessagePortClose =
  typeof MessagePort !== "undefined"
    ? (_ObjectGetOwnPropertyDescriptor(MessagePort.prototype, "close")?.value as (() => void) | undefined)
    : undefined;
const _MessageEventDataGet =
  typeof MessageEvent !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(MessageEvent.prototype, "data")?.get
    : undefined;
const _MessageEventPortsGet =
  typeof MessageEvent !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(MessageEvent.prototype, "ports")?.get
    : undefined;
const _NativeAudioWorkletNodePortGet =
  typeof AudioWorkletNode !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(AudioWorkletNode.prototype, "port")?.get
    : undefined;
const _NativeAudioWorkletPortGet =
  typeof AudioWorklet !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(AudioWorklet.prototype, "port")?.get
    : undefined;
const _WorkletWeakMap = WeakMap;
const _WorkletWeakMapGet = WeakMap.prototype.get;
const _WorkletWeakMapSet = WeakMap.prototype.set;
const _WeakSet = WeakSet;
const _WeakSetHas = WeakSet.prototype.has;
const _WeakSetAdd = WeakSet.prototype.add;
const hostRealWorkletPorts = new _WorkletWeakMap<object, MessagePort>();
const userBridgedWorkletPorts = new _WorkletWeakMap<object, MessagePort>();
const workletBridgeTeardowns = new _WorkletWeakMap<object, () => void>();

const MAX_WORKLET_TO_MAIN_MESSAGES = 64;
const MAX_WORKLET_TO_MAIN_MSG_BYTES = 64 * 1024;
const MAX_WORKLET_TO_MAIN_TOTAL_BYTES = 1024 * 1024;

function closeTransferredPorts(ports: unknown): boolean {
  if (!ports || typeof ports !== "object") return false;
  const len = _Number((ports as ArrayLike<unknown>).length);
  if (!_isFinite(len) || len <= 0) return false;
  const count = _MathMin(256, _MathFloor(len));
  for (let i = 0; i < count; i++) {
    const p = (ports as ArrayLike<unknown>)[i];
    if (p && typeof p === "object" && _MessagePortClose) {
      try {
        _ReflectApply(_MessagePortClose, p, []);
      } catch {
        /* ignore */
      }
    }
  }
  return true;
}

function ensureWorkletPortBridge(node: object, realPort: MessagePort): MessagePort {
  const existing = _ReflectApply(_WorkletWeakMapGet, userBridgedWorkletPorts, [node]) as MessagePort | undefined;
  if (existing) return existing;
  _ReflectApply(_WorkletWeakMapSet, hostRealWorkletPorts, [node, realPort]);
  registerProtectedWorkletPort(realPort);
  if (!_MessageChannel || !_MessagePortPostMessage || !_MessagePortStart || !_EventTargetAddListener) {
    return realPort;
  }
  // Verify `realPort` is a genuine native MessagePort before allocating a MessageChannel so
  // mock AudioWorkletNode objects in unit tests do not leave open MessagePort handles.
  try {
    _ReflectApply(_MessagePortStart, realPort, []);
  } catch {
    return realPort;
  }
  const channel = new _MessageChannel();
  const userPort = (_MessageChannelPort1Get ? _ReflectApply(_MessageChannelPort1Get, channel, []) : channel.port1) as MessagePort;
  const bridgePort = (_MessageChannelPort2Get ? _ReflectApply(_MessageChannelPort2Get, channel, []) : channel.port2) as MessagePort;
  registerProtectedWorkletPort(userPort);
  registerProtectedWorkletPort(bridgePort);
  registerWorkletPortBridge(userPort, realPort);

  let closed = false;
  let fromWorkletCount = 0;
  let fromWorkletBytes = 0;
  const onFromUser = (ev: Event) => {
    if (closed) return;
    try {
      const rawPorts = _MessageEventPortsGet ? _ReflectApply(_MessageEventPortsGet, ev, []) : (ev as MessageEvent).ports;
      if (closeTransferredPorts(rawPorts)) return;
      const data = _MessageEventDataGet ? _ReflectApply(_MessageEventDataGet, ev, []) : (ev as MessageEvent).data;
      _ReflectApply(_MessagePortPostMessage, realPort, [data]);
    } catch {
      /* ignore forwarding failure */
    }
  };
  const onFromWorklet = (ev: Event) => {
    if (closed) return;
    try {
      const rawPorts = _MessageEventPortsGet ? _ReflectApply(_MessageEventPortsGet, ev, []) : (ev as MessageEvent).ports;
      if (closeTransferredPorts(rawPorts)) return;
      if (fromWorkletCount >= MAX_WORKLET_TO_MAIN_MESSAGES) return;
      const data = _MessageEventDataGet ? _ReflectApply(_MessageEventDataGet, ev, []) : (ev as MessageEvent).data;
      const msgBytes = estimateWorkletPayloadBytes(data, MAX_WORKLET_TO_MAIN_MSG_BYTES, 64, 4);
      fromWorkletCount++;
      if (msgBytes > MAX_WORKLET_TO_MAIN_MSG_BYTES || fromWorkletBytes + msgBytes > MAX_WORKLET_TO_MAIN_TOTAL_BYTES) {
        return;
      }
      fromWorkletBytes += msgBytes;
      _ReflectApply(_MessagePortPostMessage, bridgePort, [data]);
    } catch {
      /* ignore forwarding failure */
    }
  };
  try {
    _ReflectApply(_EventTargetAddListener, bridgePort, ["message", onFromUser]);
    _ReflectApply(_EventTargetAddListener, realPort, ["message", onFromWorklet]);
    _ReflectApply(_MessagePortStart, bridgePort, []);
  } catch {
    unregisterWorkletPortBridge(userPort);
    try {
      if (_MessagePortClose) {
        _ReflectApply(_MessagePortClose, userPort, []);
        _ReflectApply(_MessagePortClose, bridgePort, []);
      }
    } catch {
      /* ignore */
    }
    return realPort;
  }
  _ReflectApply(_WorkletWeakMapSet, workletBridgeTeardowns, [
    node,
    () => {
      if (closed) return;
      closed = true;
      unregisterWorkletPortBridge(userPort);
      try {
        if (_EventTargetRemoveListener) {
          _ReflectApply(_EventTargetRemoveListener, bridgePort, ["message", onFromUser]);
          _ReflectApply(_EventTargetRemoveListener, realPort, ["message", onFromWorklet]);
        }
      } catch {
        /* ignore */
      }
      try {
        if (_MessagePortClose) _ReflectApply(_MessagePortClose, bridgePort, []);
      } catch {
        /* ignore */
      }
      try {
        if (_MessagePortClose) _ReflectApply(_MessagePortClose, userPort, []);
      } catch {
        /* ignore */
      }
    },
  ]);
  _ReflectApply(_WorkletWeakMapSet, userBridgedWorkletPorts, [node, userPort]);
  return userPort;
}

/**
 * Post `"__omnisynth_stop__"` directly to the host-private native `MessagePort` of an
 * `AudioWorkletNode` and tear down its exposed user-port bridge. Because untrusted code only
 * ever receives the facade `userPort`, even cross-origin `top.postMessage(..., [node.port])`
 * cannot neuter the host's native stop channel.
 */
export function postHostWorkletStop(node: object): boolean {
  if (!node || typeof node !== "object") return false;
  const teardown = _ReflectApply(_WorkletWeakMapGet, workletBridgeTeardowns, [node]) as (() => void) | undefined;
  if (teardown) {
    try {
      teardown();
    } catch {
      /* ignore */
    }
  }
  let realPort = _ReflectApply(_WorkletWeakMapGet, hostRealWorkletPorts, [node]) as MessagePort | undefined;
  if (!realPort && _NativeAudioWorkletNodePortGet) {
    try {
      realPort = _ReflectApply(_NativeAudioWorkletNodePortGet, node, []) as MessagePort | undefined;
    } catch {
      realPort = undefined;
    }
  }
  if (!realPort || typeof realPort !== "object") return false;
  try {
    if (_MessagePortPostMessage) {
      _ReflectApply(_MessagePortPostMessage, realPort, ["__omnisynth_stop__"]);
      if (_MessagePortClose) {
        try {
          _ReflectApply(_MessagePortClose, realPort, []);
        } catch {
          /* ignore mock port without close() */
        }
      }
      return true;
    }
    if (typeof (realPort as { postMessage?: (m: unknown) => void }).postMessage === "function") {
      (realPort as { postMessage: (m: unknown) => void }).postMessage("__omnisynth_stop__");
      if (typeof (realPort as { close?: () => void }).close === "function") {
        try {
          (realPort as { close: () => void }).close();
        } catch {
          /* ignore */
        }
      }
      return true;
    }
  } catch {
    return false;
  }
  return false;
}
const _Map = Map;
const _MapGet = Map.prototype.get;
const _MapSet = Map.prototype.set;
const _MapDelete = Map.prototype.delete;
const _MapKeys = Map.prototype.keys;
const _MapEntries = Map.prototype.entries;
const _MapIterNext = (Object.getPrototypeOf(new Map().entries()) as { next: () => IteratorResult<unknown> }).next;
const _MapSizeGet = _ObjectGetOwnPropertyDescriptor(Map.prototype, "size")?.get;

function pushArr<T>(arr: T[], value: T): void {
  _ObjectDefineProperty(arr, arr.length, { value, writable: true, enumerable: true, configurable: true });
}
function setArrElem<T>(arr: T[], index: number, value: T): void {
  _ObjectDefineProperty(arr, index, { value, writable: true, enumerable: true, configurable: true });
}
const _WeakMap = WeakMap;
const _WeakMapGet = WeakMap.prototype.get;
const _WeakMapSet = WeakMap.prototype.set;
const _WeakMapDelete = WeakMap.prototype.delete;
const _FinalizationRegistry = typeof FinalizationRegistry === "function" ? FinalizationRegistry : null;
const _frRegister = _FinalizationRegistry ? _FinalizationRegistry.prototype.register : null;
const _frUnregister = _FinalizationRegistry ? _FinalizationRegistry.prototype.unregister : null;

export interface FinalizationRegistryLike {
  register(target: object, heldValue: number, unregisterToken?: object): void;
  unregister?(unregisterToken: object): boolean;
}

export interface AudioSampleBudget {
  readonly maxSamples: number;
  liveSamples(): number;
  reserve(samples: number, label: string): () => void;
  commit(target: object, samples: number, rollback: () => void, unregisterToken?: object): void;
  commitObject(target: object, samples: number, rollback: () => void): void;
  prepareObjectUpdate(target: object, newSamples: number, label: string): { commit: () => void; rollback: () => void };
  releaseObject(target: object): void;
  objectSamples(target: object): number;
  unregister(token: object): void;
  releaseToken(token: object, samples: number): void;
  transfer(fromToken: object, toTarget: object, samples: number): void;
}

/** Compute WebIDL unsigned-long (`>>> 0`) total sample count for a Web Audio allocation. */
export function computeAudioSampleCount(channels: number, length: number): number {
  const ch = _isFinite(channels) ? channels >>> 0 : 0;
  const len = _isFinite(length) ? length >>> 0 : 0;
  return ch > 0 && len > 0 ? ch * len : 0;
}

/**
 * Create a cumulative live Web Audio sample budget backed by `FinalizationRegistry`.
 * Reservations happen BEFORE native allocation, roll back on native throw, and release
 * automatically when the owning AudioBuffer / OfflineAudioContext / AudioNode is garbage-collected.
 */
export function createAudioSampleBudget(opts: {
  maxSamples?: number;
  createRegistry?: (cleanup: (heldValue: number) => void) => FinalizationRegistryLike | null;
} = {}): AudioSampleBudget {
  const maxSamples = opts.maxSamples ?? MAX_UNTRUSTED_AUDIO_SAMPLES;
  let live = 0;
  type ObjRecord = { samples: number; token: object };
  const mutableRecords = new _WeakMap<object, ObjRecord>();
  const mutableEpochs = new _WeakMap<object, number>();
  const bumpMutableEpoch = (target: object): void => {
    const cur = (_ReflectApply(_WeakMapGet, mutableEpochs, [target]) as number | undefined) ?? 0;
    _ReflectApply(_WeakMapSet, mutableEpochs, [target, cur + 1]);
  };

  const onFinalize = (samples: number) => {
    live = _MathMax(0, live - samples);
  };
  const customRegistry = opts.createRegistry ? opts.createRegistry(onFinalize) : undefined;
  const nativeRegistry =
    customRegistry === undefined && _FinalizationRegistry ? new _FinalizationRegistry<number>(onFinalize) : null;

  const registerObj = (target: object, samples: number, token?: object): boolean => {
    if (customRegistry) {
      customRegistry.register(target, samples, token);
      return true;
    }
    if (nativeRegistry && _frRegister) {
      if (token !== undefined) _ReflectApply(_frRegister, nativeRegistry, [target, samples, token]);
      else _ReflectApply(_frRegister, nativeRegistry, [target, samples]);
      return true;
    }
    return false;
  };

  const unregisterToken = (token: object): void => {
    if (customRegistry?.unregister) {
      customRegistry.unregister(token);
      return;
    }
    if (nativeRegistry && _frUnregister) {
      _ReflectApply(_frUnregister, nativeRegistry, [token]);
    }
  };

  const setMutableRecord = (target: object, newSamples: number): boolean => {
    const existing = _ReflectApply(_WeakMapGet, mutableRecords, [target]) as ObjRecord | undefined;
    if (existing) {
      unregisterToken(existing.token);
    }
    if (newSamples <= 0) {
      if (existing) _ReflectApply(_WeakMapDelete, mutableRecords, [target]);
      return true;
    }
    const token = _ObjectCreate(null) as object;
    try {
      if (registerObj(target, newSamples, token)) {
        _ReflectApply(_WeakMapSet, mutableRecords, [target, { samples: newSamples, token }]);
        return true;
      }
    } catch {
      /* ignore registration error */
    }
    if (existing) _ReflectApply(_WeakMapDelete, mutableRecords, [target]);
    return false;
  };

  return {
    maxSamples,
    liveSamples: () => live,
    reserve(samples: number, label: string): () => void {
      if (!_isFinite(samples) || samples < 0) {
        throw new _RangeError(`${label} exceeds maximum audio sample budget (${maxSamples} samples).`);
      }
      if (samples === 0) return () => {};
      if (samples > maxSamples || live + samples > maxSamples) {
        throw new _RangeError(`${label} exceeds maximum audio sample budget (${maxSamples} samples).`);
      }
      live += samples;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        live = _MathMax(0, live - samples);
      };
    },
    commit(target: object, samples: number, rollback: () => void, token?: object): void {
      if (samples <= 0) {
        rollback();
        return;
      }
      try {
        if (!registerObj(target, samples, token)) {
          // Environment lacks FinalizationRegistry: avoid leaking the live counter permanently.
          rollback();
        }
      } catch {
        rollback();
      }
    },
    commitObject(target: object, samples: number, rollback: () => void): void {
      if (samples <= 0) {
        rollback();
        return;
      }
      const prevEpoch = (_ReflectApply(_WeakMapGet, mutableEpochs, [target]) as number | undefined) ?? 0;
      bumpMutableEpoch(target);
      const existing = _ReflectApply(_WeakMapGet, mutableRecords, [target]) as ObjRecord | undefined;
      const prevSamples = existing ? existing.samples : 0;
      if (!setMutableRecord(target, samples)) {
        const curEpoch = (_ReflectApply(_WeakMapGet, mutableEpochs, [target]) as number | undefined) ?? 0;
        if (!existing && curEpoch === prevEpoch + 1) {
          _ReflectApply(_WeakMapSet, mutableEpochs, [target, prevEpoch]);
        }
        rollback();
        return;
      }
      if (prevSamples > 0) live = _MathMax(0, live - prevSamples);
    },
    prepareObjectUpdate(target: object, newSamples: number, label: string): { commit: () => void; rollback: () => void } {
      if (!_isFinite(newSamples) || newSamples < 0) {
        throw new _RangeError(`${label} exceeds maximum audio sample budget (${maxSamples} samples).`);
      }
      const startEpoch = (_ReflectApply(_WeakMapGet, mutableEpochs, [target]) as number | undefined) ?? 0;
      const existing = _ReflectApply(_WeakMapGet, mutableRecords, [target]) as ObjRecord | undefined;
      const prevSamples = existing ? existing.samples : 0;
      const delta = newSamples - prevSamples;
      if (delta > 0 && (newSamples > maxSamples || live + delta > maxSamples)) {
        throw new _RangeError(`${label} exceeds maximum audio sample budget (${maxSamples} samples).`);
      }
      let reservedDelta = 0;
      if (delta > 0) {
        live += delta;
        reservedDelta = delta;
      }
      let settled = false;
      return {
        commit() {
          if (settled) return;
          settled = true;
          const curEpoch = (_ReflectApply(_WeakMapGet, mutableEpochs, [target]) as number | undefined) ?? 0;
          if (curEpoch !== startEpoch) {
            if (reservedDelta > 0) {
              live = _MathMax(0, live - reservedDelta);
            }
            return;
          }
          bumpMutableEpoch(target);
          if (delta < 0) {
            live = _MathMax(0, live + delta);
          }
          if (!setMutableRecord(target, newSamples) && newSamples > 0) {
            live = _MathMax(0, live - newSamples);
          }
        },
        rollback() {
          if (settled) return;
          settled = true;
          if (reservedDelta > 0) {
            live = _MathMax(0, live - reservedDelta);
          }
        },
      };
    },
    releaseObject(target: object): void {
      const existing = _ReflectApply(_WeakMapGet, mutableRecords, [target]) as ObjRecord | undefined;
      if (!existing) return;
      bumpMutableEpoch(target);
      unregisterToken(existing.token);
      live = _MathMax(0, live - existing.samples);
      _ReflectApply(_WeakMapDelete, mutableRecords, [target]);
    },
    objectSamples(target: object): number {
      const existing = _ReflectApply(_WeakMapGet, mutableRecords, [target]) as ObjRecord | undefined;
      return existing ? existing.samples : 0;
    },
    unregister(token: object): void {
      unregisterToken(token);
    },
    releaseToken(token: object, samples: number): void {
      unregisterToken(token);
      if (samples > 0) live = _MathMax(0, live - samples);
    },
    transfer(fromToken: object, toTarget: object, samples: number): void {
      if (samples <= 0) return;
      try {
        if (registerObj(toTarget, samples)) {
          unregisterToken(fromToken);
        }
      } catch {
        /* keep original registration active */
      }
    },
  };
}

// --- Pre-decode audio container sample estimators (no prototype/string methods on untrusted data) ---

function u16le(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8);
}

function u16be(b: Uint8Array, o: number): number {
  return (b[o] << 8) | b[o + 1];
}

function u32le(b: Uint8Array, o: number): number {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function u32be(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function u64le(b: Uint8Array, o: number): number {
  return u32le(b, o) + u32le(b, o + 4) * 4294967296;
}

function u64be(b: Uint8Array, o: number): number {
  return u32be(b, o) * 4294967296 + u32be(b, o + 4);
}

function match4(b: Uint8Array, o: number, c0: number, c1: number, c2: number, c3: number): boolean {
  return o + 4 <= b.length && b[o] === c0 && b[o + 1] === c1 && b[o + 2] === c2 && b[o + 3] === c3;
}

function resampleScale(fileSampleRate: number, targetSampleRate: number): number {
  if (!_isFinite(fileSampleRate) || fileSampleRate <= 0) return Infinity;
  if (!_isFinite(targetSampleRate) || targetSampleRate <= 0) return 1;
  return targetSampleRate > fileSampleRate ? targetSampleRate / fileSampleRate : 1;
}

function findLastNonZeroIndex(b: Uint8Array): number {
  for (let i = b.length - 1; i >= 0; i--) if (b[i] !== 0) return i;
  return -1;
}

function isAllZeroFrom(b: Uint8Array, start: number): boolean {
  for (let i = start; i < b.length; i++) if (b[i] !== 0) return false;
  return true;
}

// Standard Microsoft KSDATAFORMAT_SUBTYPE_WAVEFORMATEX GUID tail (bytes 4..15):
// xxxx0000-0000-0010-8000-00aa00389b71 (little-endian Data1/Data2/Data3, big-endian Data4).
const WAV_EXTENSIBLE_GUID_TAIL = [0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];

function isWaveFormatExGuidTail(b: Uint8Array, offset: number): boolean {
  if (offset + 12 > b.length) return false;
  for (let i = 0; i < 12; i++) {
    if (b[offset + i] !== WAV_EXTENSIBLE_GUID_TAIL[i]) return false;
  }
  return true;
}

function estimateWav(b: Uint8Array, maxSamples: number, targetSampleRate: number): { ok: true; samples: number } | { ok: false; reason: string } {
  const isRf64 = match4(b, 0, 0x52, 0x46, 0x36, 0x34); // RF64
  let foundFmt = false;
  let audioFormat = 0;
  let effectiveFormat = 0;
  let invalidExtensible = false;
  let channels = 0;
  let sampleRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let factFrames = 0;
  let rf64DataSize = 0;
  let declaredDataBytes = 0;
  let actualDataBytes = 0;
  const dataSlices: Array<{ start: number; end: number }> = [];
  let pos = 12;
  let chunks = 0;

  while (pos + 8 <= b.length && chunks < 2048) {
    chunks++;
    const size = u32le(b, pos + 4);
    const dataPos = pos + 8;
    const isDs64 = match4(b, pos, 0x64, 0x73, 0x36, 0x34); // ds64
    const isFmt = match4(b, pos, 0x66, 0x6d, 0x74, 0x20); // "fmt "
    const isFact = match4(b, pos, 0x66, 0x61, 0x63, 0x74); // "fact"
    const isData = match4(b, pos, 0x64, 0x61, 0x74, 0x61); // "data"

    let advanceSize = size;
    if (isRf64 && !isData && size === 0xffffffff) {
      // Non-`data` RF64 64-bit chunks (including `fact`/`fmt `/`ds64`/`JUNK`) require the ds64
      // size table; fail closed before per-chunk branches rather than stopping scan early.
      return { ok: false, reason: "unsupported RF64 64-bit non-data chunk" };
    }
    if (isDs64 && size >= 24 && dataPos + 24 <= b.length) {
      rf64DataSize = u64le(b, dataPos + 8);
    } else if (isFmt) {
      if (foundFmt) return { ok: false, reason: "duplicate WAV fmt chunk" };
      if (size < 16 || dataPos + 16 > b.length) return { ok: false, reason: "truncated WAV fmt chunk" };
      foundFmt = true;
      audioFormat = u16le(b, dataPos);
      effectiveFormat = audioFormat;
      invalidExtensible = false;
      channels = u16le(b, dataPos + 2);
      sampleRate = u32le(b, dataPos + 4);
      blockAlign = u16le(b, dataPos + 12);
      bitsPerSample = u16le(b, dataPos + 14);
      if (audioFormat === 0xfffe) {
        // WAVE_FORMAT_EXTENSIBLE: resolve the actual 16-bit SubFormat tag inside the 16-byte GUID
        // (offset +24..+39) so compressed SubFormats (e.g. MP3 0x0055) cannot masquerade as PCM.
        if (size < 40 || dataPos + 40 > b.length || u16le(b, dataPos + 26) !== 0 || !isWaveFormatExGuidTail(b, dataPos + 28)) {
          invalidExtensible = true;
        } else {
          effectiveFormat = u16le(b, dataPos + 24);
        }
      }
    } else if (isFact && size >= 4 && dataPos + 4 <= b.length) {
      factFrames = _MathMax(factFrames, u32le(b, dataPos));
    } else if (isData) {
      // Streaming WAVs set data chunk size to 0 (or 0xffffffff on non-RF64 / zero-ds64 RF64),
      // causing FFmpeg's wavdec to decode all remaining bytes through EOF.
      const remainingBytes = _MathMax(0, b.length - dataPos);
      const isStreamingData =
        size === 0 || (!isRf64 && size === 0xffffffff) || (isRf64 && size === 0xffffffff && rf64DataSize === 0);
      const effectiveSize = isStreamingData ? remainingBytes : isRf64 && size === 0xffffffff ? rf64DataSize : size;
      advanceSize = effectiveSize;
      declaredDataBytes += effectiveSize;
      const sliceBytes = _MathMin(effectiveSize, remainingBytes);
      actualDataBytes += sliceBytes;
      if (sliceBytes > 0) {
        pushArr(dataSlices, { start: dataPos, end: dataPos + sliceBytes });
      }
      if (isStreamingData) break;
    }

    const step = advanceSize + (advanceSize % 2);
    const next = dataPos + step;
    if (!_isFinite(next) || next <= pos || next > b.length) break;
    pos = next;
  }

  if (chunks >= 2048 && pos + 8 <= b.length) {
    return { ok: false, reason: "WAV container exceeds maximum chunk count" };
  }
  if (!foundFmt || invalidExtensible || channels < 1 || channels > 32 || sampleRate < 1000 || sampleRate > 384000) {
    return { ok: false, reason: "invalid WAV audio header" };
  }
  const scale = resampleScale(sampleRate, targetSampleRate);
  const maxBytes = _MathMax(declaredDataBytes, actualDataBytes);
  if (effectiveFormat === 0x0050 || effectiveFormat === 0x0055) {
    // MPEG / MP3-in-WAV: never trust fmt sampleRate/channels/bitsPerSample; parse actual MPEG frames inside data.
    if (dataSlices.length === 0) {
      return { ok: false, reason: "empty MPEG-in-WAV audio payload" };
    }
    let mp3Samples = 0;
    for (let i = 0; i < dataSlices.length; i++) {
      const slice = _ReflectApply(_u8Subarray, b, [dataSlices[i].start, dataSlices[i].end]) as Uint8Array;
      const rem = maxSamples - mp3Samples;
      const est = estimateMp3(slice, rem, targetSampleRate, 2048, 2048, false);
      if (!est.ok) return est;
      mp3Samples += est.samples;
      if (!_isFinite(mp3Samples) || mp3Samples > maxSamples) {
        return { ok: false, reason: `decoded WAV exceeds maximum audio sample budget (${maxSamples} samples)` };
      }
    }
    const declaredExtra = _MathMax(0, declaredDataBytes - actualDataBytes);
    const extraScale = resampleScale(8000, targetSampleRate);
    const declaredBound = mp3Samples + _MathCeil(declaredExtra * 24 * extraScale);
    const factBound = _MathCeil(factFrames * channels * scale);
    const samples = _MathMax(mp3Samples, declaredBound, factBound);
    if (!_isFinite(samples) || samples > maxSamples) {
      return { ok: false, reason: `decoded WAV exceeds maximum audio sample budget (${maxSamples} samples)` };
    }
    return { ok: true, samples };
  }
  let rawSamples: number;
  if (effectiveFormat === 1 || effectiveFormat === 3) {
    const bps = bitsPerSample >= 1 ? _MathMin(8, _MathCeil(bitsPerSample / 8)) : 1;
    const nominalFrameBytes = _MathMax(1, bps * channels);
    const frameBytes = _MathMax(1, blockAlign > 0 ? _MathMin(blockAlign, nominalFrameBytes) : nominalFrameBytes);
    const frames = _MathCeil(maxBytes / frameBytes);
    rawSamples = frames * channels;
  } else if (effectiveFormat === 6 || effectiveFormat === 7) {
    // A-law / mu-law: 1 byte per sample.
    rawSamples = _MathMax(maxBytes, factFrames * channels);
  } else {
    // Fail closed on unrecognized or compressed WAV codec tags whose expansion ratio is unbounded.
    return { ok: false, reason: `unsupported compressed WAV audio format (${_String(effectiveFormat)})` };
  }
  const samples = _MathCeil(rawSamples * scale);
  if (!_isFinite(samples) || samples > maxSamples) {
    return { ok: false, reason: `decoded WAV exceeds maximum audio sample budget (${maxSamples} samples)` };
  }
  return { ok: true, samples };
}

function decodeExtended80(b: Uint8Array, o: number): number {
  const exp = ((b[o] & 0x7f) << 8) | b[o + 1];
  const hiMant = u32be(b, o + 2);
  if (exp === 0 || exp === 0x7fff || hiMant === 0) return 0;
  return hiMant * _MathPow(2, exp - 16383 - 31);
}

function isUncompressedAifcCodec(b: Uint8Array, o: number): boolean {
  return (
    match4(b, o, 0x4e, 0x4f, 0x4e, 0x45) || // NONE
    match4(b, o, 0x73, 0x6f, 0x77, 0x74) || // sowt
    match4(b, o, 0x74, 0x77, 0x6f, 0x73) || // twos
    match4(b, o, 0x72, 0x61, 0x77, 0x20) || // raw 
    match4(b, o, 0x66, 0x6c, 0x33, 0x32) || // fl32
    match4(b, o, 0x46, 0x4c, 0x33, 0x32) || // FL32
    match4(b, o, 0x66, 0x6c, 0x36, 0x34) || // fl64
    match4(b, o, 0x46, 0x4c, 0x36, 0x34) || // FL64
    match4(b, o, 0x69, 0x6e, 0x32, 0x34) || // in24
    match4(b, o, 0x69, 0x6e, 0x33, 0x32) || // in32
    match4(b, o, 0x75, 0x6c, 0x61, 0x77) || // ulaw
    match4(b, o, 0x55, 0x4c, 0x41, 0x57) || // ULAW
    match4(b, o, 0x61, 0x6c, 0x61, 0x77) || // alaw
    match4(b, o, 0x41, 0x4c, 0x41, 0x57) || // ALAW
    match4(b, o, 0x6c, 0x70, 0x63, 0x6d) // lpcm
  );
}

function estimateAiff(b: Uint8Array, maxSamples: number, targetSampleRate: number): { ok: true; samples: number } | { ok: false; reason: string } {
  const isAifc = match4(b, 8, 0x41, 0x49, 0x46, 0x43);
  let foundComm = false;
  let channels = 0;
  let numFrames = 0;
  let sampleRate = 0;
  let ssndBytes = 0;
  let pos = 12;
  let chunks = 0;
  while (pos + 8 <= b.length && chunks < 2048) {
    chunks++;
    const size = u32be(b, pos + 4);
    const dataPos = pos + 8;
    if (match4(b, pos, 0x43, 0x4f, 0x4d, 0x4d)) {
      if (foundComm) return { ok: false, reason: "duplicate AIFF COMM chunk" };
      const minComm = isAifc ? 22 : 18;
      if (size < minComm || dataPos + minComm > b.length) return { ok: false, reason: "truncated AIFF COMM chunk" };
      if (isAifc && !isUncompressedAifcCodec(b, dataPos + 18)) {
        return { ok: false, reason: "unsupported compressed AIFC audio format" };
      }
      foundComm = true;
      channels = u16be(b, dataPos);
      numFrames = u32be(b, dataPos + 2);
      sampleRate = decodeExtended80(b, dataPos + 8);
    } else if (match4(b, pos, 0x53, 0x53, 0x4e, 0x44)) {
      if (size === 0) {
        // Streaming AIFF/AIFC with zero-length SSND reads through EOF.
        ssndBytes += _MathMax(0, b.length - dataPos);
        break;
      }
      ssndBytes += size;
    }
    const step = size + (size & 1);
    const next = dataPos + step;
    if (next <= pos || next > b.length) break;
    pos = next;
  }
  if (chunks >= 2048 && pos + 8 <= b.length) {
    return { ok: false, reason: "AIFF container exceeds maximum chunk count" };
  }
  if (!foundComm || channels < 1 || channels > 32 || !_isFinite(sampleRate) || sampleRate < 1000 || sampleRate > 384000) {
    return { ok: false, reason: "invalid AIFF audio header" };
  }
  const scale = resampleScale(sampleRate, targetSampleRate);
  const rawSamples = _MathMax(channels * numFrames, ssndBytes);
  const samples = _MathCeil(rawSamples * scale);
  if (!_isFinite(samples) || samples > maxSamples) {
    return { ok: false, reason: `decoded AIFF exceeds maximum audio sample budget (${maxSamples} samples)` };
  }
  return { ok: true, samples };
}

function flacCrc8(b: Uint8Array, start: number, end: number): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc ^= b[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

const FLAC_SAMPLE_RATES = [0, 88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000];

/**
 * Scan raw bytes `[start, end)` for CRC-8-validated FLAC frame headers and return the
 * cumulative resampled PCM sample count (failing closed once `maxSamples` is exceeded).
 * Shared across raw FLAC (`estimateFlac`), Ogg-FLAC (`estimateOgg`), and MP4-FLAC (`estimateMp4`)
 * so forged container `STREAMINFO` sampleRate/channel counts cannot hide low-rate/8-channel frames.
 */
function scanFlacFrameSamples(
  b: Uint8Array,
  start: number,
  end: number,
  streamSampleRate: number,
  maxSamples: number,
  targetSampleRate: number,
): { ok: true; samples: number } | { ok: false; reason: string } {
  const lim = _MathMin(end, b.length);
  let frameSamples = 0;
  for (let p = start; p + 6 < lim; p++) {
    if (b[p] !== 0xff || (b[p + 1] & 0xfe) !== 0xf8) continue;
    const bsCode = b[p + 2] >> 4;
    const srCode = b[p + 2] & 0x0f;
    const chCode = b[p + 3] >> 4;
    const ssCode = (b[p + 3] >> 1) & 0x07;
    // RFC 9639 (FLAC 1.4.0+): ssCode === 7 is valid 32-bit PCM; only ssCode === 3 is reserved.
    if (bsCode === 0 || srCode === 15 || chCode > 10 || ssCode === 3 || (b[p + 3] & 0x01) !== 0) continue;

    // Decode UTF-8-like coded frame/sample number length (1..7 bytes).
    const firstNum = b[p + 4];
    let utfLen = 1;
    if ((firstNum & 0x80) === 0) utfLen = 1;
    else if ((firstNum & 0xe0) === 0xc0) utfLen = 2;
    else if ((firstNum & 0xf0) === 0xe0) utfLen = 3;
    else if ((firstNum & 0xf8) === 0xf0) utfLen = 4;
    else if ((firstNum & 0xfc) === 0xf8) utfLen = 5;
    else if ((firstNum & 0xfe) === 0xfc) utfLen = 6;
    else if (firstNum === 0xfe) utfLen = 7;
    else continue;

    let hdrEnd = p + 4 + utfLen;
    if (hdrEnd >= lim) continue;
    let validUtf = true;
    for (let k = 1; k < utfLen; k++) {
      if ((b[p + 4 + k] & 0xc0) !== 0x80) {
        validUtf = false;
        break;
      }
    }
    if (!validUtf) continue;

    let blockSize = 0;
    if (bsCode === 1) blockSize = 192;
    else if (bsCode >= 2 && bsCode <= 5) blockSize = 576 << (bsCode - 2);
    else if (bsCode === 6) {
      if (hdrEnd + 1 >= lim) continue;
      blockSize = b[hdrEnd] + 1;
      hdrEnd += 1;
    } else if (bsCode === 7) {
      if (hdrEnd + 2 >= lim) continue;
      blockSize = u16be(b, hdrEnd) + 1;
      hdrEnd += 2;
    } else {
      blockSize = 256 << (bsCode - 8);
    }

    let frameSr = streamSampleRate;
    if (srCode >= 1 && srCode <= 11) frameSr = FLAC_SAMPLE_RATES[srCode];
    else if (srCode === 12) {
      if (hdrEnd + 1 >= lim) continue;
      frameSr = b[hdrEnd] * 1000;
      hdrEnd += 1;
    } else if (srCode === 13) {
      if (hdrEnd + 2 >= lim) continue;
      frameSr = u16be(b, hdrEnd);
      hdrEnd += 2;
    } else if (srCode === 14) {
      if (hdrEnd + 2 >= lim) continue;
      frameSr = u16be(b, hdrEnd) * 10;
      hdrEnd += 2;
    }
    if (srCode >= 12 && frameSr === 0) continue;
    if (hdrEnd >= lim) continue;
    if (flacCrc8(b, p, hdrEnd) !== b[hdrEnd]) continue;

    const effFrameSr = frameSr || streamSampleRate;
    if (!_isFinite(effFrameSr) || effFrameSr < 1000 || effFrameSr > 384000) {
      return {
        ok: false,
        reason: `decoded FLAC frames exceed maximum audio sample budget (${maxSamples} samples): unsupported frame sample rate (${effFrameSr} Hz)`,
      };
    }
    const frameChannels = chCode <= 7 ? chCode + 1 : 2;
    const scale = resampleScale(effFrameSr, targetSampleRate);
    frameSamples += _MathCeil(blockSize * frameChannels * scale);
    if (!_isFinite(frameSamples) || frameSamples > maxSamples) {
      return { ok: false, reason: `decoded FLAC frames exceed maximum audio sample budget (${maxSamples} samples)` };
    }
  }
  return { ok: true, samples: frameSamples };
}

function estimateFlac(b: Uint8Array, maxSamples: number, targetSampleRate: number): { ok: true; samples: number } | { ok: false; reason: string } {
  if (b.length < 42) return { ok: false, reason: "truncated FLAC header" };
  const firstType = b[4] & 0x7f;
  const firstLen = (b[5] << 16) | (b[6] << 8) | b[7];
  if (firstType !== 0 || firstLen < 34 || 8 + firstLen > b.length) {
    return { ok: false, reason: "missing FLAC STREAMINFO block" };
  }
  const si = 8;
  const streamSampleRate = (b[si + 10] << 12) | (b[si + 11] << 4) | (b[si + 12] >> 4);
  const streamChannels = ((b[si + 12] >> 1) & 0x07) + 1;
  const totalSamples = (b[si + 13] & 0x0f) * 4294967296 + u32be(b, si + 14);
  if (streamSampleRate < 1000 || streamSampleRate > 384000 || streamChannels < 1 || streamChannels > 8) {
    return { ok: false, reason: "invalid FLAC STREAMINFO parameters" };
  }
  const streamScale = resampleScale(streamSampleRate, targetSampleRate);
  const declaredSamples = _MathCeil(totalSamples * streamChannels * streamScale);
  if (!_isFinite(declaredSamples) || declaredSamples > maxSamples) {
    return { ok: false, reason: `decoded FLAC exceeds maximum audio sample budget (${maxSamples} samples)` };
  }

  // Advance past all metadata blocks to find where FLAC audio frames start.
  let pos = 4;
  let blocks = 0;
  let isLast = false;
  while (!isLast && pos + 4 <= b.length && blocks < 256) {
    blocks++;
    isLast = (b[pos] & 0x80) !== 0;
    const len = (b[pos + 1] << 16) | (b[pos + 2] << 8) | b[pos + 3];
    const next = pos + 4 + len;
    if (next <= pos || next > b.length) return { ok: false, reason: "truncated FLAC metadata block" };
    pos = next;
  }
  if (!isLast) return { ok: false, reason: "unterminated FLAC metadata" };

  // Scan audio payload for CRC-8-validated FLAC frame headers so forged/zero STREAMINFO totalSamples
  // cannot hide thousands of compressed silence frames.
  const scanned = scanFlacFrameSamples(b, pos, b.length, streamSampleRate, maxSamples, targetSampleRate);
  if (!scanned.ok) return scanned;
  return { ok: true, samples: _MathMax(declaredSamples, scanned.samples) };
}

function opusPacketSamples(b: Uint8Array, offset: number, length: number): number {
  if (length < 1 || offset >= b.length) return 0;
  const toc = b[offset];
  const cfg = toc >> 3;
  let frameSamples: number;
  if (cfg < 12) {
    const idx = cfg & 3;
    frameSamples = idx === 0 ? 480 : idx === 1 ? 960 : idx === 2 ? 1920 : 2880;
  } else if (cfg < 16) {
    frameSamples = (cfg & 1) === 0 ? 480 : 960;
  } else {
    const idx = cfg & 3;
    frameSamples = idx === 0 ? 120 : idx === 1 ? 240 : idx === 2 ? 480 : 960;
  }
  const code = toc & 3;
  if (code === 0) return frameSamples;
  if (code === 1 || code === 2) return frameSamples * 2;
  if (length < 2 || offset + 1 >= b.length) return frameSamples;
  const frameCount = b[offset + 1] & 0x3f;
  return frameSamples * _MathMax(1, frameCount);
}

function estimateOgg(b: Uint8Array, maxSamples: number, targetSampleRate: number): { ok: true; samples: number } | { ok: false; reason: string } {
  type StreamState = {
    codec: "vorbis" | "opus" | "flac";
    channels: number;
    sampleRate: number;
    blocksize1: number;
    packetsSeen: number;
    audioPacketSamples: number;
    flacFrameSamples: number;
    flacTail: Uint8Array | null;
    maxGranule: number;
    declaredSamples: number;
    continuedPacket: boolean;
  };
  const streams = new _Map<number, StreamState>();
  let completedSamples = 0;
  let pos = 0;
  let pages = 0;

  const finalizeStream = (st: StreamState): number => {
    const scale = resampleScale(st.sampleRate, targetSampleRate);
    let packetSamples = st.audioPacketSamples;
    if (st.continuedPacket) {
      const headerPackets = st.codec === "vorbis" ? 3 : st.codec === "opus" ? 2 : 1;
      if (st.packetsSeen >= headerPackets) {
        packetSamples += st.codec === "vorbis" ? st.blocksize1 / 2 : st.codec === "opus" ? 5760 : st.blocksize1;
      }
    }
    const fromGranule = _MathCeil(st.maxGranule * st.channels * scale);
    const fromPackets = _MathCeil(packetSamples * st.channels * scale);
    const fromDeclared = _MathCeil(st.declaredSamples * st.channels * scale);
    return _MathMax(fromGranule, fromPackets, fromDeclared, st.flacFrameSamples);
  };

  const lastNonZeroPos = findLastNonZeroIndex(b);
  while (pos < b.length && pages < 200_000) {
    if (pages > 0 && pos > lastNonZeroPos) break;
    if (pos + 27 > b.length || !match4(b, pos, 0x4f, 0x67, 0x67, 0x53) || b[pos + 4] !== 0) {
      return { ok: false, reason: "invalid Ogg page framing" };
    }
    pages++;
    const headerType = b[pos + 5];
    const granLo = u32le(b, pos + 6);
    const granHi = u32le(b, pos + 10);
    const serial = u32le(b, pos + 14);
    const segCount = b[pos + 26];
    const segTableStart = pos + 27;
    if (segTableStart + segCount > b.length) return { ok: false, reason: "truncated Ogg segment table" };

    let payloadLen = 0;
    for (let i = 0; i < segCount; i++) payloadLen += b[segTableStart + i];
    const payloadStart = segTableStart + segCount;
    const nextPos = payloadStart + payloadLen;
    if (nextPos > b.length) return { ok: false, reason: "truncated Ogg page payload" };

    const isBos = (headerType & 0x02) !== 0;
    const isCont = (headerType & 0x01) !== 0;
    let st = _ReflectApply(_MapGet, streams, [serial]) as StreamState | undefined;
    let bosPktLen = 0;
    if (isBos) {
      if (st) {
        completedSamples += finalizeStream(st);
        if (!_isFinite(completedSamples) || completedSamples > maxSamples) {
          return { ok: false, reason: `decoded Ogg exceeds maximum audio sample budget (${maxSamples} samples)` };
        }
      }
      // First packet starts at payloadStart.
      let pktLen = 0;
      for (let i = 0; i < segCount; i++) {
        const s = b[segTableStart + i];
        pktLen += s;
        if (s < 255) break;
      }
      bosPktLen = pktLen;
      if (
        pktLen >= 30 &&
        b[payloadStart] === 1 &&
        match4(b, payloadStart + 1, 0x76, 0x6f, 0x72, 0x62) && // vorb
        b[payloadStart + 5] === 0x69 &&
        b[payloadStart + 6] === 0x73
      ) {
        const ch = b[payloadStart + 11];
        const sr = u32le(b, payloadStart + 12);
        const bs1Exp = b[payloadStart + 28] >> 4;
        const bs1 = bs1Exp >= 6 && bs1Exp <= 13 ? 1 << bs1Exp : 0;
        if (ch < 1 || ch > 32 || sr < 1000 || sr > 384000 || bs1 === 0) {
          return { ok: false, reason: "invalid Ogg Vorbis identification header" };
        }
        st = { codec: "vorbis", channels: ch, sampleRate: sr, blocksize1: bs1, packetsSeen: 0, audioPacketSamples: 0, flacFrameSamples: 0, flacTail: null, maxGranule: 0, declaredSamples: 0, continuedPacket: false };
      } else if (
        pktLen >= 19 &&
        match4(b, payloadStart, 0x4f, 0x70, 0x75, 0x73) && // Opus
        match4(b, payloadStart + 4, 0x48, 0x65, 0x61, 0x64) // Head
      ) {
        const ch = b[payloadStart + 9];
        if (ch < 1 || ch > 32) return { ok: false, reason: "invalid Ogg Opus header" };
        st = { codec: "opus", channels: ch, sampleRate: 48000, blocksize1: 5760, packetsSeen: 0, audioPacketSamples: 0, flacFrameSamples: 0, flacTail: null, maxGranule: 0, declaredSamples: 0, continuedPacket: false };
      } else if (
        pktLen >= 51 &&
        b[payloadStart] === 0x7f &&
        match4(b, payloadStart + 1, 0x46, 0x4c, 0x41, 0x43) && // FLAC
        match4(b, payloadStart + 9, 0x66, 0x4c, 0x61, 0x43) // fLaC
      ) {
        const si = payloadStart + 17;
        const sr = (b[si + 10] << 12) | (b[si + 11] << 4) | (b[si + 12] >> 4);
        const ch = ((b[si + 12] >> 1) & 0x07) + 1;
        const total = (b[si + 13] & 0x0f) * 4294967296 + u32be(b, si + 14);
        if (ch < 1 || ch > 8 || sr < 1000 || sr > 384000) return { ok: false, reason: "invalid Ogg FLAC header" };
        st = { codec: "flac", channels: ch, sampleRate: sr, blocksize1: 65536, packetsSeen: 0, audioPacketSamples: 0, flacFrameSamples: 0, flacTail: null, maxGranule: 0, declaredSamples: total, continuedPacket: false };
      } else {
        return { ok: false, reason: "unsupported Ogg codec" };
      }
      _ReflectApply(_MapSet, streams, [serial, st]);
    }
    if (!st) return { ok: false, reason: "Ogg page without beginning-of-stream header" };

    if (!(granLo === 0xffffffff && granHi === 0xffffffff)) {
      if ((granHi & 0x80000000) !== 0) return { ok: false, reason: "invalid negative Ogg granule position" };
      const gran = granHi * 4294967296 + granLo;
      if (gran > st.maxGranule) st.maxGranule = gran;
    }

    // Walk packet segments in this page to upper-bound audio packets even if granule is forged.
    let pktOffset = payloadStart;
    let curPktLen = 0;
    let curPktStart = payloadStart;
    // RFC 3533 §6 & FFmpeg oggdec.c (`ogg_packet`): treat the first packet on this page as a
    // continuation when EITHER header_type bit 0 (0x01) is set OR the prior non-empty page ended
    // with an unfinished 255-byte lacing segment (`st.continuedPacket`). Preserving
    // `st.continuedPacket` across empty (segCount === 0) pages prevents a tail page with
    // `headerType=0x00` and `seg=[0]`/`seg=[1]` from under-billing a 120ms (5760-sample) Opus packet.
    let curIsCont = isCont || st.continuedPacket;
    for (let i = 0; i < segCount; i++) {
      const seg = b[segTableStart + i];
      curPktLen += seg;
      pktOffset += seg;
      if (seg < 255) {
        const pktIdx = st.packetsSeen++;
        if (st.codec === "vorbis" && pktIdx >= 3) {
          // Vorbis I spec section 4.3.7: overlap-add advances by (n_prev + n_curr)/4 <= blocksize1/2 per packet.
          st.audioPacketSamples += st.blocksize1 / 2;
        } else if (st.codec === "opus" && pktIdx >= 2) {
          st.audioPacketSamples += curIsCont ? 5760 : opusPacketSamples(b, curPktStart, curPktLen);
        } else if (st.codec === "flac" && pktIdx >= 1) {
          // Xiph Ogg FLAC v1.0 allows 0 extra metadata packets after BOS, so audio frames may begin at packet 1.
          st.audioPacketSamples += st.blocksize1;
        }
        curPktStart = pktOffset;
        curPktLen = 0;
        curIsCont = false;
      }
    }
    if (segCount > 0) {
      st.continuedPacket = b[segTableStart + segCount - 1] === 255;
    }

    // For Ogg-FLAC streams, inspect actual CRC-8-validated FLAC frame headers in audio payloads
    // (carrying up to 16 bytes across arbitrary page boundaries, including 1-byte pages and
    // trailing packets on BOS pages) so forged STREAMINFO sampleRate/channel counts cannot hide
    // low-rate or 8-channel compressed silence frames.
    const flacScanStart = isBos ? payloadStart + bosPktLen : payloadStart;
    const flacScanLen = nextPos - flacScanStart;
    if (st.codec === "flac" && flacScanLen > 0) {
      const remBudget = _MathMax(0, maxSamples - completedSamples - st.flacFrameSamples);
      if (st.flacTail && st.flacTail.length > 0) {
        const takeHead = _MathMin(16, flacScanLen);
        const bridge = new _Uint8Array(st.flacTail.length + takeHead);
        for (let bi = 0; bi < st.flacTail.length; bi++) bridge[bi] = st.flacTail[bi];
        for (let bi = 0; bi < takeHead; bi++) bridge[st.flacTail.length + bi] = b[flacScanStart + bi];
        const tailOnlyScan = scanFlacFrameSamples(
          bridge,
          0,
          st.flacTail.length,
          st.sampleRate,
          _MathMax(0, maxSamples - completedSamples),
          targetSampleRate,
        );
        if (!tailOnlyScan.ok) return tailOnlyScan;
        const bridgeBudget = remBudget + tailOnlyScan.samples;
        const bridgeScan = scanFlacFrameSamples(
          bridge,
          0,
          bridge.length,
          st.sampleRate,
          bridgeBudget,
          targetSampleRate,
        );
        if (!bridgeScan.ok) return bridgeScan;
        const headOnlyScan = scanFlacFrameSamples(
          bridge,
          st.flacTail.length,
          bridge.length,
          st.sampleRate,
          remBudget,
          targetSampleRate,
        );
        if (!headOnlyScan.ok) return headOnlyScan;
        st.flacFrameSamples += _MathMax(0, bridgeScan.samples - tailOnlyScan.samples - headOnlyScan.samples);
      }
      const remAfterBridge = _MathMax(0, maxSamples - completedSamples - st.flacFrameSamples);
      const pageScan = scanFlacFrameSamples(
        b,
        flacScanStart,
        nextPos,
        st.sampleRate,
        remAfterBridge,
        targetSampleRate,
      );
      if (!pageScan.ok) return pageScan;
      st.flacFrameSamples += pageScan.samples;
      const prevTailLen = st.flacTail ? st.flacTail.length : 0;
      const combinedTailLen = _MathMin(16, prevTailLen + flacScanLen);
      const nextTail = new _Uint8Array(combinedTailLen);
      const keepFromPrev = _MathMax(0, combinedTailLen - flacScanLen);
      const prevStart = prevTailLen - keepFromPrev;
      for (let ti = 0; ti < keepFromPrev; ti++) nextTail[ti] = st.flacTail![prevStart + ti];
      const pageTailLen = combinedTailLen - keepFromPrev;
      for (let ti = 0; ti < pageTailLen; ti++) nextTail[keepFromPrev + ti] = b[nextPos - pageTailLen + ti];
      st.flacTail = nextTail;
    }

    const curTotal = completedSamples + finalizeStream(st);
    if (!_isFinite(curTotal) || curTotal > maxSamples) {
      return { ok: false, reason: `decoded Ogg exceeds maximum audio sample budget (${maxSamples} samples)` };
    }
    pos = nextPos;
  }
  if (pages >= 200_000 && pos < b.length && !isAllZeroFrom(b, pos)) {
    return { ok: false, reason: "Ogg container exceeds maximum page count" };
  }

  let total = completedSamples;
  const entries = _ReflectApply(_MapEntries, streams, []) as IterableIterator<[number, StreamState]>;
  let count = 0;
  for (;;) {
    const step = _ReflectApply(_MapIterNext, entries, []) as IteratorResult<[number, StreamState]>;
    if (step.done) break;
    const st = step.value[1];
    count++;
    total += finalizeStream(st);
    if (!_isFinite(total) || total > maxSamples) {
      return { ok: false, reason: `decoded Ogg exceeds maximum audio sample budget (${maxSamples} samples)` };
    }
  }
  if (count === 0) return { ok: false, reason: "empty Ogg container" };
  return { ok: true, samples: total };
}

const MP3_BITRATES_V1_L1 = [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 0];
const MP3_BITRATES_V1_L2 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 0];
const MP3_BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MP3_BITRATES_V2_L1 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256, 0];
const MP3_BITRATES_V2_L23 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const MP3_SR_V1 = [44100, 48000, 32000];
const MP3_SR_V2 = [22050, 24000, 16000];
const MP3_SR_V25 = [11025, 12000, 8000];

function parseMpegFrameHeader(
  b: Uint8Array,
  pos: number,
): { frameSize: number; samplesPerFrame: number; channels: number; sampleRate: number; headerKey: number } | null {
  if (pos + 4 > b.length) return null;
  if (b[pos] !== 0xff || (b[pos + 1] & 0xe0) !== 0xe0) return null;
  const ver = (b[pos + 1] >> 3) & 0x03;
  const layer = (b[pos + 1] >> 1) & 0x03;
  const brIdx = (b[pos + 2] >> 4) & 0x0f;
  const srIdx = (b[pos + 2] >> 2) & 0x03;
  const pad = (b[pos + 2] >> 1) & 0x01;
  const chMode = (b[pos + 3] >> 6) & 0x03;
  if (ver === 1 || layer === 0 || brIdx === 0 || brIdx === 15 || srIdx === 3) return null;
  const isV1 = ver === 3;
  const sr = isV1 ? MP3_SR_V1[srIdx] : ver === 2 ? MP3_SR_V2[srIdx] : MP3_SR_V25[srIdx];
  const kbps = isV1
    ? layer === 3
      ? MP3_BITRATES_V1_L1[brIdx]
      : layer === 2
        ? MP3_BITRATES_V1_L2[brIdx]
        : MP3_BITRATES_V1_L3[brIdx]
    : layer === 3
      ? MP3_BITRATES_V2_L1[brIdx]
      : MP3_BITRATES_V2_L23[brIdx];
  if (!kbps || !sr) return null;
  const samplesPerFrame = layer === 3 ? 384 : layer === 2 || isV1 ? 1152 : 576;
  const frameSize =
    layer === 3
      ? (_MathFloor((12 * kbps * 1000) / sr) + pad) * 4
      : _MathFloor(((samplesPerFrame / 8) * kbps * 1000) / sr) + pad;
  if (frameSize < 4) return null;
  // Matches FFmpeg mp3_read_probe consistency mask 0xFFFE0C00 (sync + version + layer + sample rate).
  const headerKey = (((b[pos] << 24) | (b[pos + 1] << 16) | (b[pos + 2] << 8) | b[pos + 3]) & 0xfffe0c00) >>> 0;
  return { frameSize, samplesPerFrame, channels: chMode === 3 ? 1 : 2, sampleRate: sr, headerKey };
}

const ADTS_SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

function skipLeadingId3v2Checked(b: Uint8Array): { ok: true; pos: number } | { ok: false; reason: string } {
  let pos = 0;
  let id3Skips = 0;
  while (pos + 3 <= b.length && b[pos] === 0x49 && b[pos + 1] === 0x44 && b[pos + 2] === 0x33) {
    if (id3Skips >= 64) {
      return { ok: false, reason: "excessive stacked ID3v2 headers" };
    }
    if (pos + 10 > b.length) {
      return { ok: false, reason: "truncated ID3v2 header" };
    }
    const major = b[pos + 3];
    const minor = b[pos + 4];
    if (major < 2 || major > 4 || minor === 0xff) {
      return { ok: false, reason: "invalid ID3v2 version header" };
    }
    const flags = b[pos + 5];
    // Only ID3v2.4 defines the 10-byte footer flag (0x10). FFmpeg's probe skips +10 for
    // flags & 0x10 regardless of version while id3v2_read_internal only skips the footer on v2.4,
    // creating a 10-byte probe-vs-demux differential on v2.2/v2.3 headers with bit 0x10 set.
    if (major !== 4 && (flags & 0x10) !== 0) {
      return { ok: false, reason: "invalid ID3v2 footer flag for version" };
    }
    const allowedFlags = major === 2 ? 0xc0 : major === 3 ? 0xe0 : 0xf0;
    if ((flags & ~allowedFlags) !== 0) {
      return { ok: false, reason: "invalid ID3v2 reserved header flags" };
    }
    if (
      (b[pos + 6] & 0x80) !== 0 ||
      (b[pos + 7] & 0x80) !== 0 ||
      (b[pos + 8] & 0x80) !== 0 ||
      (b[pos + 9] & 0x80) !== 0
    ) {
      return { ok: false, reason: "malformed ID3v2 syncsafe size" };
    }
    id3Skips++;
    const size =
      ((b[pos + 6] & 0x7f) << 21) |
      ((b[pos + 7] & 0x7f) << 14) |
      ((b[pos + 8] & 0x7f) << 7) |
      (b[pos + 9] & 0x7f);
    const next = pos + 10 + size + (major === 4 && (flags & 0x10) !== 0 ? 10 : 0);
    if (next <= pos || next > b.length) {
      return { ok: false, reason: "truncated ID3v2 header" };
    }
    pos = next;
  }
  while (pos < b.length && b[pos] === 0) pos++;
  return { ok: true, pos };
}

function hasEmbeddedContainerSignature(b: Uint8Array, pos: number): boolean {
  return (
    match4(b, pos, 0x66, 0x4c, 0x61, 0x43) || // fLaC
    match4(b, pos, 0x4f, 0x67, 0x67, 0x53) || // OggS
    match4(b, pos, 0x52, 0x49, 0x46, 0x46) || // RIFF
    match4(b, pos, 0x52, 0x46, 0x36, 0x34) || // RF64
    match4(b, pos, 0x46, 0x4f, 0x52, 0x4d) || // FORM
    match4(b, pos, 0x1a, 0x45, 0xdf, 0xa3) || // EBML/WebM/Matroska
    match4(b, pos, 0x63, 0x61, 0x66, 0x66) // caff
  );
}

// Maximum channels an in-band AAC Program Config Element (ID_PCE) can declare in FFmpeg
// (16 CPEs + 16 SCEs + 3 LFEs = 51; Chromium AudioBuffer caps at 32).
const MAX_AAC_PCE_CHANNELS = 51;

/**
 * Inspect an AAC `raw_data_block` payload `[start, end)` from bit 0 for disallowed in-band
 * `ID_PCE` (`id_syn_ele === 5`) syntactic elements that dynamically hijack channel count
 * (up to 32–51 channels) even when `esds` or ADTS declares `channel_configuration != 0`.
 * Walks leading `ID_DSE` (`4`), `ID_FIL` (`6`), zero-spectral-data `ID_SCE` (`0`) / `ID_CPE` (`1`),
 * and byte-aligned concatenated blocks after `ID_END` (`7`) with zero false positives on normal AAC.
 */
function inspectAacInBandPce(b: Uint8Array, start: number, end: number): "pce" | "clean" | "opaque" {
  const byteLen = end - start;
  if (byteLen <= 0) return "clean";
  const bitLen = byteLen * 8;
  let bitPos = 0;

  const readBits = (n: number): number => {
    if (n <= 0) return 0;
    if (bitPos + n > bitLen) return -1;
    let val = 0;
    for (let i = 0; i < n; i++) {
      const byteIdx = start + (bitPos >> 3);
      const bitIdx = 7 - (bitPos & 7);
      val = (val << 1) | ((b[byteIdx] >> bitIdx) & 1);
      bitPos++;
    }
    return val;
  };

  // Skip an `ics_info()` + zero-spectral `section_data()` / flags when an ICS carries no
  // non-zero Huffman bands (covers silent `ID_SCE`/`ID_CPE` preambles before an in-band `ID_PCE`).
  const trySkipZeroSpectralIcs = (
    sharedIcs: { windowSequence: number; maxSfb: number; numWindowGroups: number } | null,
  ): boolean => {
    // global_gain (8 bits)
    if (readBits(8) < 0) return false;
    let windowSequence = 0;
    let maxSfb = 0;
    let numWindowGroups = 1;
    if (sharedIcs) {
      windowSequence = sharedIcs.windowSequence;
      maxSfb = sharedIcs.maxSfb;
      numWindowGroups = sharedIcs.numWindowGroups;
    } else {
      const ics = parseIcsInfo();
      if (!ics) return false;
      windowSequence = ics.windowSequence;
      maxSfb = ics.maxSfb;
      numWindowGroups = ics.numWindowGroups;
    }
    // section_data(): only skip when every band uses ZERO_HCB (0), which has 0 scale_factor & spectral bits.
    if (maxSfb > 0) {
      const sectBits = windowSequence === 2 ? 3 : 5;
      const sectEsc = (1 << sectBits) - 1;
      for (let g = 0; g < numWindowGroups; g++) {
        let k = 0;
        while (k < maxSfb) {
          const cb = readBits(4);
          if (cb !== 0) return false;
          let sectLen = 0;
          for (;;) {
            const incr = readBits(sectBits);
            if (incr < 0) return false;
            sectLen += incr;
            if (incr < sectEsc) break;
            if (sectLen > maxSfb) return false;
          }
          if (sectLen <= 0 || k + sectLen > maxSfb) return false;
          k += sectLen;
        }
      }
    }
    // pulse_data_present, tns_data_present, gain_control_data_present: stop on non-empty tools,
    // while cleanly skipping trivial `tns_data_present === 1` with `n_filt === 0` across all windows
    // so an attacker cannot insert a 5-byte dummy ICS to hide a trailing `ID_PCE`.
    const pulse = readBits(1);
    const tns = readBits(1);
    if (pulse !== 0 || tns < 0) return false;
    if (tns === 1) {
      const numWindows = windowSequence === 2 ? 8 : 1;
      const nFiltBits = windowSequence === 2 ? 1 : 2;
      for (let w = 0; w < numWindows; w++) {
        const nFilt = readBits(nFiltBits);
        if (nFilt !== 0) return false;
      }
    }
    const gain = readBits(1);
    if (gain !== 0) return false;
    return true;
  };

  const parseIcsInfo = (): { windowSequence: number; maxSfb: number; numWindowGroups: number } | null => {
    const reserved = readBits(1);
    const windowSequence = readBits(2);
    const windowShape = readBits(1);
    if (reserved < 0 || windowSequence < 0 || windowShape < 0) return null;
    if (windowSequence === 2) {
      const maxSfb = readBits(4);
      const grouping = readBits(7);
      if (maxSfb < 0 || grouping < 0) return null;
      let numWindowGroups = 1;
      for (let i = 0; i < 7; i++) {
        if (((grouping >> (6 - i)) & 1) === 0) numWindowGroups++;
      }
      return { windowSequence, maxSfb, numWindowGroups };
    }
    const maxSfb = readBits(6);
    const predictor = readBits(1);
    if (maxSfb < 0 || predictor !== 0) return null;
    return { windowSequence, maxSfb, numWindowGroups: 1 };
  };

  const maxSteps = _MathMin(4096, byteLen + 64);
  for (let step = 0; step < maxSteps && bitPos + 3 <= bitLen; step++) {
    const elemId = readBits(3);
    if (elemId < 0) return "clean";
    if (elemId === 5) {
      // ID_PCE: Program Config Element — can override declared channel layout up to 51 channels.
      return "pce";
    }
    if (elemId === 7) {
      // ID_END: byte-align and inspect any concatenated subsequent raw_data_block in the same packet.
      bitPos = (bitPos + 7) & ~7;
      continue;
    }
    if (elemId === 4) {
      // ID_DSE: 4-bit tag, 1-bit byte_align_flag, 8-bit count (+ 8-bit esc if 255), payload bytes.
      const tag = readBits(4);
      const alignFlag = readBits(1);
      let cnt = readBits(8);
      if (tag < 0 || alignFlag < 0 || cnt < 0) return "opaque";
      if (cnt === 255) {
        const esc = readBits(8);
        if (esc < 0) return "opaque";
        cnt += esc;
      }
      if (alignFlag === 1) bitPos = (bitPos + 7) & ~7;
      bitPos += cnt * 8;
      if (bitPos > bitLen) return "opaque";
      continue;
    }
    if (elemId === 6) {
      // ID_FIL: 4-bit count (+ 8-bit esc - 1 if 15), payload bytes.
      let cnt = readBits(4);
      if (cnt < 0) return "opaque";
      if (cnt === 15) {
        const esc = readBits(8);
        if (esc < 0) return "opaque";
        cnt += esc - 1;
      }
      bitPos += cnt * 8;
      if (bitPos > bitLen) return "opaque";
      continue;
    }
    if (elemId === 0) {
      // ID_SCE: 4-bit tag + single ICS
      if (readBits(4) < 0) return "opaque";
      if (!trySkipZeroSpectralIcs(null)) return byteLen >= 10 ? "opaque" : "clean";
      continue;
    }
    if (elemId === 1) {
      // ID_CPE: 4-bit tag + 1-bit common_window + two ICS streams
      const tag = readBits(4);
      const commonWindow = readBits(1);
      if (tag < 0 || commonWindow < 0) return "opaque";
      if (commonWindow === 1) {
        const sharedIcs = parseIcsInfo();
        if (!sharedIcs) return byteLen >= 10 ? "opaque" : "clean";
        const msMask = readBits(2);
        if (msMask < 0 || msMask === 3) return byteLen >= 10 ? "opaque" : "clean";
        if (msMask === 1) {
          const maskBits = sharedIcs.numWindowGroups * sharedIcs.maxSfb;
          bitPos += maskBits;
          if (bitPos > bitLen) return byteLen >= 10 ? "opaque" : "clean";
        }
        if (!trySkipZeroSpectralIcs(sharedIcs) || !trySkipZeroSpectralIcs(sharedIcs)) {
          return byteLen >= 10 ? "opaque" : "clean";
        }
      } else {
        if (!trySkipZeroSpectralIcs(null) || !trySkipZeroSpectralIcs(null)) {
          return byteLen >= 10 ? "opaque" : "clean";
        }
      }
      continue;
    }
    // ID_CCE (2) or ID_LFE (3): stop walking this block.
    return byteLen >= 10 ? "opaque" : "clean";
  }
  return bitPos + 3 <= bitLen ? "opaque" : "clean";
}

function parseAdtsFrameHeader(
  b: Uint8Array,
  pos: number,
): { frameSize: number; headerSize: number; blocks: number; samplesPerFrame: number; channels: number; sampleRate: number; pce: boolean; headerKey: number } | null {
  if (pos + 7 > b.length) return null;
  // ADTS syncword 0xFFF with MPEG layer == 00 (bits 1..2 of byte 1 are 0).
  if (b[pos] !== 0xff || (b[pos + 1] & 0xf6) !== 0xf0) return null;
  const protectionAbsent = b[pos + 1] & 0x01;
  const headerSize = protectionAbsent ? 7 : 9;
  const srIdx = (b[pos + 2] >> 2) & 0x0f;
  if (srIdx >= ADTS_SAMPLE_RATES.length) return null;
  const sampleRate = ADTS_SAMPLE_RATES[srIdx];
  const chCfg = ((b[pos + 2] & 0x01) << 2) | ((b[pos + 3] >> 6) & 0x03);
  const channels = chCfg === 0 ? 0 : chCfg === 7 ? 8 : chCfg;
  const frameSize = ((b[pos + 3] & 0x03) << 11) | (b[pos + 4] << 3) | ((b[pos + 5] >> 5) & 0x07);
  if (frameSize < headerSize || pos + frameSize > b.length) return null;
  const blocks = (b[pos + 6] & 0x03) + 1;
  // Low sample rates (<= 24 kHz) may carry HE-AAC SBR (2048 output samples/block); upper-bound conservatively.
  const blockSamples = sampleRate <= 24000 ? 2048 : 1024;
  // FFmpeg's AAC decoder iteratively consumes every concatenated `raw_data_block` packed inside a
  // single ADTS frame (minimum valid silent block = 4 bytes) regardless of `number_of_raw_data_blocks_in_frame`.
  const payloadBytes = frameSize - headerSize;
  const effectiveBlocks = _MathMax(blocks, _MathFloor(payloadBytes / 4));
  // Consistency key: MPEG-2/4 ID + layer + profile + sample_rate_index + channel_configuration.
  const headerKey = (((b[pos + 1] & 0x0e) << 16) | ((b[pos + 2] & 0xfd) << 8) | (b[pos + 3] & 0xc0)) >>> 0;
  return { frameSize, headerSize, blocks, samplesPerFrame: effectiveBlocks * blockSamples, channels, sampleRate, pce: chCfg === 0, headerKey };
}

const POLYGLOT_PROBE_LIMIT_BYTES = 262_144;
const POLYGLOT_CHAIN_MIN_FRAMES = 4;

function hasTailAudioSyncOrContainer(b: Uint8Array, start: number, end: number): boolean {
  for (let p = start; p < end; p++) {
    if (hasEmbeddedContainerSignature(b, p)) return true;
    if (b[p] === 0xff) {
      if (p + 7 <= end && (b[p + 1] & 0xf6) === 0xf0 && parseAdtsFrameHeader(b, p) !== null) return true;
      if (p + 4 <= end && (b[p + 1] & 0xe0) === 0xe0 && parseMpegFrameHeader(b, p) !== null) return true;
    }
  }
  return false;
}

function isTrailingAudioTagOrZero(b: Uint8Array, pos: number, lastNonZeroPos?: number): boolean {
  if (pos >= b.length) return true;
  if (lastNonZeroPos !== undefined ? pos > lastNonZeroPos : isAllZeroFrom(b, pos)) return true;
  const rem = b.length - pos;
  if (pos + 3 <= b.length && b[pos] === 0x54 && b[pos + 1] === 0x41 && b[pos + 2] === 0x47 && rem <= 256) {
    return !hasTailAudioSyncOrContainer(b, pos + 3, b.length);
  }
  if (
    pos + 8 <= b.length &&
    match4(b, pos, 0x41, 0x50, 0x45, 0x54) &&
    match4(b, pos + 4, 0x41, 0x47, 0x45, 0x58) &&
    rem <= 1024
  ) {
    return !hasTailAudioSyncOrContainer(b, pos + 8, b.length);
  }
  return false;
}

function hasEmbeddedAdtsChain(b: Uint8Array, startPos: number, excludeHeaderKey = -1): boolean {
  const limit = _MathMin(b.length, startPos + POLYGLOT_PROBE_LIMIT_BYTES);
  for (let p = startPos + 1; p + 7 <= limit; p++) {
    if (b[p] !== 0xff || (b[p + 1] & 0xf6) !== 0xf0) continue;
    const first = parseAdtsFrameHeader(b, p);
    if (!first) continue;
    if (excludeHeaderKey >= 0 && first.headerKey === excludeHeaderKey) continue;
    let cur = p + first.frameSize;
    let chained = 1;
    while (chained < POLYGLOT_CHAIN_MIN_FRAMES && cur + 7 <= b.length) {
      const next = parseAdtsFrameHeader(b, cur);
      if (!next || next.headerKey !== first.headerKey) break;
      chained++;
      cur += next.frameSize;
    }
    if (chained >= POLYGLOT_CHAIN_MIN_FRAMES) return true;
  }
  return false;
}

function hasEmbeddedMpegChain(b: Uint8Array, startPos: number, excludeHeaderKey = -1): boolean {
  const limit = _MathMin(b.length, startPos + POLYGLOT_PROBE_LIMIT_BYTES);
  for (let p = startPos + 1; p + 4 <= limit; p++) {
    if (b[p] !== 0xff || (b[p + 1] & 0xe0) !== 0xe0) continue;
    const first = parseMpegFrameHeader(b, p);
    if (!first) continue;
    if (excludeHeaderKey >= 0 && first.headerKey === excludeHeaderKey) continue;
    let cur = p + first.frameSize;
    let chained = 1;
    while (chained < POLYGLOT_CHAIN_MIN_FRAMES && cur + 4 <= b.length) {
      const next = parseMpegFrameHeader(b, cur);
      if (!next || next.headerKey !== first.headerKey) break;
      chained++;
      cur += next.frameSize;
    }
    if (chained >= POLYGLOT_CHAIN_MIN_FRAMES) return true;
  }
  return false;
}

function estimateAdtsAac(b: Uint8Array, maxSamples: number, targetSampleRate: number): { ok: true; samples: number } | { ok: false; reason: string } {
  const id3 = skipLeadingId3v2Checked(b);
  if (!id3.ok) return id3;
  const startPos = id3.pos;
  let pos = startPos;
  const lastNonZeroPos = findLastNonZeroIndex(b);
  let totalSamples = 0;
  let totalOpaqueFrameSamples = 0;
  let hasOpaqueAdtsFrame = false;
  let frames = 0;
  let totalSkipped = 0;
  let expectedHeaderKey = -1;
  while (pos + 7 <= b.length) {
    const hdr = parseAdtsFrameHeader(b, pos);
    if (hdr) {
      if (hdr.pce) {
        // PCE-defined channel_configuration 0 hides the true channel count inside the payload;
        // reject fail-closed whenever it terminates the stream or chains to another ADTS header.
        const nextPos = pos + hdr.frameSize;
        if (frames > 0 || nextPos === b.length || (nextPos + 7 <= b.length && parseAdtsFrameHeader(b, nextPos) !== null)) {
          return { ok: false, reason: "ADTS PCE channel_configuration 0 is unsupported" };
        }
        // Otherwise treat isolated bytes as non-ADTS so an ID3-prefixed MP3 can fall back cleanly.
      } else {
        const nextPos = pos + hdr.frameSize;
        const nextHdr = nextPos + 7 <= b.length ? parseAdtsFrameHeader(b, nextPos) : null;
        if (nextHdr !== null && !nextHdr.pce && nextHdr.headerKey !== hdr.headerKey) {
          return { ok: false, reason: "inconsistent ADTS AAC stream parameters" };
        }
        const chainsToNext = nextHdr !== null && !nextHdr.pce && nextHdr.headerKey === hdr.headerKey;
        const endsCleanly = !chainsToNext && isTrailingAudioTagOrZero(b, nextPos, lastNonZeroPos);
        if (chainsToNext || endsCleanly) {
          if (expectedHeaderKey < 0) {
            expectedHeaderKey = hdr.headerKey;
          } else if (hdr.headerKey !== expectedHeaderKey) {
            return { ok: false, reason: "inconsistent ADTS AAC stream parameters" };
          }
          frames++;
          const pStart = pos + hdr.headerSize;
          const pceStatus = inspectAacInBandPce(b, pStart, nextPos);
          if (pceStatus === "pce") {
            return { ok: false, reason: "ADTS AAC frame contains disallowed in-band PCE element" };
          }
          if (pceStatus === "opaque") hasOpaqueAdtsFrame = true;
          // Reject embedded ADTS frames packed inside an outer ADTS frame payload (e.g., 8 kHz 6ch
          // ADTS inside a 48 kHz 1ch ADTS frame) which cause FFmpeg's AAC decoder to override metadata.
          if (hdr.frameSize - hdr.headerSize >= 11) {
            for (let ep = pStart; ep + 7 <= nextPos; ep++) {
              if (b[ep] !== 0xff || (b[ep + 1] & 0xf6) !== 0xf0) continue;
              const inner = parseAdtsFrameHeader(b, ep);
              if (!inner || inner.frameSize < 11) continue;
              const innerEnd = ep + inner.frameSize;
              if (innerEnd > nextPos) continue;
              if (inner.pce || inner.headerKey !== hdr.headerKey) {
                if (
                  ep === pStart ||
                  innerEnd === nextPos ||
                  (innerEnd + 7 <= nextPos && parseAdtsFrameHeader(b, innerEnd)?.headerKey === inner.headerKey)
                ) {
                  return { ok: false, reason: "embedded ADTS header inside ADTS frame payload" };
                }
              }
            }
          }
          const scale = resampleScale(hdr.sampleRate, targetSampleRate);
          // Multi-block ADTS frames (`number_of_raw_data_blocks_in_frame > 0`) or any stream
          // containing an opaque frame (which may hide an in-band ID_PCE reconfiguring subsequent
          // concatenated 4-byte raw_data_blocks to up to 51 channels) must bill the full multi-block
          // `hdr.samplesPerFrame` at `MAX_AAC_PCE_CHANNELS` regardless of frame size (`<= 768 B/ch`).
          const effectiveChannels =
            hdr.blocks > 1 || hasOpaqueAdtsFrame
              ? _MathMax(MAX_AAC_PCE_CHANNELS, hdr.channels)
              : hdr.channels;
          totalSamples += _MathCeil(hdr.samplesPerFrame * effectiveChannels * scale);
          totalOpaqueFrameSamples += _MathCeil(hdr.samplesPerFrame * _MathMax(MAX_AAC_PCE_CHANNELS, hdr.channels) * scale);
          const worstSamples = hasOpaqueAdtsFrame ? _MathMax(totalSamples, totalOpaqueFrameSamples) : totalSamples;
          if (!_isFinite(worstSamples) || worstSamples > maxSamples) {
            return { ok: false, reason: `decoded AAC audio exceeds maximum audio sample budget (${maxSamples} samples)` };
          }
          pos = nextPos;
          continue;
        }
        if (expectedHeaderKey >= 0 && hdr.headerKey !== expectedHeaderKey) {
          return { ok: false, reason: "inconsistent ADTS AAC stream parameters" };
        }
      }
    }
    if (frames > 0 && isTrailingAudioTagOrZero(b, pos, lastNonZeroPos)) break;
    if (hasEmbeddedContainerSignature(b, pos)) {
      return { ok: false, reason: "embedded non-AAC audio container detected" };
    }
    if (++totalSkipped > 256) return { ok: false, reason: "invalid ADTS AAC framing" };
    pos++;
  }
  if (frames === 0) return { ok: false, reason: "no valid ADTS AAC frames found" };
  if (hasEmbeddedMpegChain(b, startPos) || hasEmbeddedAdtsChain(b, startPos, expectedHeaderKey)) {
    return { ok: false, reason: "ambiguous ADTS/MPEG audio polyglot detected" };
  }
  // Raw FLAC syncwords (`0xFF 0xF8`/`0xFF 0xF9`) also match the ADTS sync mask (`0xFF 0xF0`),
  // so FFmpeg/Chromium can probe a headerless raw FLAC stream as FLAC instead of single-frame ADTS.
  // Bound against CRC-8-validated FLAC frames across the payload (with a conservative 8 kHz floor).
  const flacScan = scanFlacFrameSamples(b, startPos, b.length, 8000, maxSamples, targetSampleRate);
  if (!flacScan.ok) return flacScan;
  const finalSamples = hasOpaqueAdtsFrame ? _MathMax(totalSamples, totalOpaqueFrameSamples) : totalSamples;
  return { ok: true, samples: _MathMax(finalSamples, flacScan.samples) };
}

function estimateMp3(
  b: Uint8Array,
  maxSamples: number,
  targetSampleRate: number,
  maxTotalSkipped = 1024,
  maxConsecutiveSkipped = 256,
  allowLeadingId3 = true,
): { ok: true; samples: number } | { ok: false; reason: string } {
  let startPos = 0;
  if (allowLeadingId3) {
    const id3 = skipLeadingId3v2Checked(b);
    if (!id3.ok) return id3;
    startPos = id3.pos;
  }
  let pos = startPos;

  const lastNonZeroPos = findLastNonZeroIndex(b);
  let totalSamples = 0;
  let frames = 0;
  let skippedNonFrame = 0;
  let totalSkipped = 0;
  let expectedHeaderKey = -1;
  while (pos + 4 <= b.length) {
    const hdr = parseMpegFrameHeader(b, pos);
    if (hdr) {
      const nextPos = pos + hdr.frameSize;
      const nextHdr = nextPos + 4 <= b.length ? parseMpegFrameHeader(b, nextPos) : null;
      if (nextHdr !== null && nextHdr.headerKey !== hdr.headerKey) {
        return { ok: false, reason: "inconsistent MPEG audio stream parameters" };
      }
      const chainsToNext = nextHdr !== null && nextHdr.headerKey === hdr.headerKey;
      const endsCleanly = !chainsToNext && isTrailingAudioTagOrZero(b, nextPos, lastNonZeroPos);
      if (chainsToNext || endsCleanly) {
        if (expectedHeaderKey < 0) {
          expectedHeaderKey = hdr.headerKey;
        } else if (hdr.headerKey !== expectedHeaderKey) {
          return { ok: false, reason: "inconsistent MPEG audio stream parameters" };
        }
        frames++;
        skippedNonFrame = 0;
        const scale = resampleScale(hdr.sampleRate, targetSampleRate);
        totalSamples += _MathCeil(hdr.samplesPerFrame * hdr.channels * scale);
        if (!_isFinite(totalSamples) || totalSamples > maxSamples) {
          return { ok: false, reason: `decoded MPEG audio exceeds maximum audio sample budget (${maxSamples} samples)` };
        }
        pos = nextPos;
        continue;
      }
      if (expectedHeaderKey >= 0 && hdr.headerKey !== expectedHeaderKey) {
        return { ok: false, reason: "inconsistent MPEG audio stream parameters" };
      }
    }
    if (frames > 0 && isTrailingAudioTagOrZero(b, pos, lastNonZeroPos)) break;
    // Reject embedded non-MPEG container headers (e.g. FLAC/Ogg/WAV/WebM smuggled after ID3v2 or between frames).
    if (hasEmbeddedContainerSignature(b, pos)) {
      return { ok: false, reason: "embedded non-MPEG audio container detected" };
    }
    const maxRun = frames === 0 ? _MathMin(maxTotalSkipped, _MathMax(maxConsecutiveSkipped, 512)) : maxConsecutiveSkipped;
    if (++skippedNonFrame > maxRun || ++totalSkipped > maxTotalSkipped) {
      return { ok: false, reason: "invalid MPEG audio framing" };
    }
    pos++;
  }
  if (frames === 0) return { ok: false, reason: "no valid MPEG audio frames found" };
  if (hasEmbeddedAdtsChain(b, startPos) || hasEmbeddedMpegChain(b, startPos, expectedHeaderKey)) {
    return { ok: false, reason: "ambiguous MPEG/ADTS audio polyglot detected" };
  }
  const flacScan = scanFlacFrameSamples(b, startPos, b.length, 8000, maxSamples, targetSampleRate);
  if (!flacScan.ok) return flacScan;
  return { ok: true, samples: _MathMax(totalSamples, flacScan.samples) };
}

function parseEsdsAudioConfig(
  b: Uint8Array,
  start: number,
  end: number,
): { ok: true; channels?: number; sampleRate?: number; maxSamplesPerPacket?: number; isStreamParsedMp3?: boolean } | { ok: false } {
  // esds FullBox payload starts with 4-byte version/flags followed by ISO 14496-1 descriptors.
  let p = start + 4;
  if (p >= end) return { ok: false };

  const readLen = (pos: number, lim: number): { len: number; next: number } | null => {
    let len = 0;
    let cur = pos;
    for (let i = 0; i < 4 && cur < lim; i++) {
      const byte = b[cur++];
      len = (len << 7) | (byte & 0x7f);
      if ((byte & 0x80) === 0) return { len, next: cur };
    }
    return null;
  };

  let objectTypeIndication = 0;
  let parsedChannels: number | undefined;
  let parsedSr: number | undefined;
  let parsedSamplesPerPacket: number | undefined;
  let parsedStreamParsedMp3 = false;
  let seenEsDescr = 0;
  let seenDecConfig = 0;
  let seenDecSpecific = 0;

  const parseAsc = (ascStart: number, ascEnd: number): boolean => {
    const bitLen = (ascEnd - ascStart) * 8;
    if (bitLen < 16) return false;
    let bitPos = 0;
    const readBits = (n: number): number => {
      if (bitPos + n > bitLen) return -1;
      let val = 0;
      for (let i = 0; i < n; i++) {
        const byteIdx = ascStart + (bitPos >> 3);
        const bitIdx = 7 - (bitPos & 7);
        val = (val << 1) | ((b[byteIdx] >> bitIdx) & 1);
        bitPos++;
      }
      return val;
    };
    let aot = readBits(5);
    if (aot < 0) return false;
    if (aot === 31) {
      const ext = readBits(6);
      if (ext < 0) return false;
      aot = 32 + ext;
    }
    if (aot === 32 || aot === 33 || aot === 34) {
      // MPEG-4 AudioSpecificConfig AOT 32/33/34 selects MPEG-1/2 Layer 1/2/3 (`AVSTREAM_PARSE_FULL`
      // in FFmpeg's mov demuxer), so treat it identically to OTI 0x69/0x6b stream-parsed MP3.
      parsedStreamParsedMp3 = true;
      parsedSamplesPerPacket = _MathMax(parsedSamplesPerPacket ?? 0, 2304);
      parsedSr = parsedSr !== undefined ? _MathMin(parsedSr, 8000) : 8000;
      parsedChannels = _MathMax(parsedChannels ?? 0, 2);
      return true;
    }
    if (aot !== 1 && aot !== 2 && aot !== 3 && aot !== 4 && aot !== 5 && aot !== 29) {
      // Fail closed on non-AAC MPEG-4 AudioObjectTypes (e.g. ALS 36, SLS 37, ER/CELP/HVXC).
      return false;
    }
    const srIdx = readBits(4);
    if (srIdx < 0) return false;
    let sr = 0;
    if (srIdx === 15) {
      const explicitSr = readBits(24);
      if (explicitSr < 1000 || explicitSr > 384000) return false;
      sr = explicitSr;
    } else if (srIdx < ADTS_SAMPLE_RATES.length) {
      sr = ADTS_SAMPLE_RATES[srIdx];
    } else {
      return false;
    }
    const chCfg = readBits(4);
    if (chCfg < 0) return false;
    if (chCfg === 0 || chCfg > 7) {
      // channelConfiguration 0 uses in-stream PCE (hiding true channel count) and >7 is unsupported/ambiguous.
      return false;
    }
    // ISO/IEC 14496-3 Table 1.15: explicit hierarchical SBR (AOT 5) / PS (AOT 29) wraps an inner
    // extensionSamplingFrequencyIndex (+ optional 24-bit rate) and core audioObjectType. FFmpeg
    // overwrites the active codec with that inner audioObjectType, so validate it through the same
    // allowlist and stream-parsed MP3 routing before proceeding to GASpecificConfig.
    if (aot === 5 || aot === 29) {
      const extSrIdx = readBits(4);
      if (extSrIdx < 0) return false;
      let extSr = 0;
      if (extSrIdx === 15) {
        const explicitExtSr = readBits(24);
        if (explicitExtSr < 1000 || explicitExtSr > 384000) return false;
        extSr = explicitExtSr;
      } else if (extSrIdx < ADTS_SAMPLE_RATES.length) {
        extSr = ADTS_SAMPLE_RATES[extSrIdx];
      } else {
        return false;
      }
      let coreAot = readBits(5);
      if (coreAot < 0) return false;
      if (coreAot === 31) {
        const ext = readBits(6);
        if (ext < 0) return false;
        coreAot = 32 + ext;
      }
      if (coreAot === 32 || coreAot === 33 || coreAot === 34) {
        parsedStreamParsedMp3 = true;
        parsedSamplesPerPacket = _MathMax(parsedSamplesPerPacket ?? 0, 2304);
        parsedSr = parsedSr !== undefined ? _MathMin(parsedSr, 8000) : 8000;
        parsedChannels = _MathMax(parsedChannels ?? 0, 2);
        return true;
      }
      if (coreAot !== 1 && coreAot !== 2 && coreAot !== 3 && coreAot !== 4) {
        // Fail closed on non-AAC wrapped core AudioObjectTypes (e.g. ALS 36, SLS 37, nested 5/29, ER/CELP).
        return false;
      }
      // Keep the smaller of core/extension sample rates so resampling to targetSampleRate never undercounts.
      sr = _MathMin(sr, extSr);
    }
    let effCh = aot === 29 && chCfg === 1 ? 2 : chCfg === 7 ? 8 : chCfg;
    // HE-AAC SBR/PS (AOT 5/29) or low base rate (<= 24 kHz, may carry implicit/explicit SBR) can output 2048 samples/frame.
    let effSpp = aot === 5 || aot === 29 || sr <= 24000 ? 2048 : 1024;
    // Parse ISO/IEC 14496-3 GASpecificConfig (frameLengthFlag, dependsOnCoreCoder [+14b delay], extensionFlag)
    // followed by any backward-compatible explicit SBR/PS sync extensions (0x2b7 / 0x548).
    if (bitPos + 3 <= bitLen) {
      readBits(1); // frameLengthFlag (keep conservative >= 1024 spp)
      const dependsOnCoreCoder = readBits(1);
      if (dependsOnCoreCoder === 1) {
        if (readBits(14) < 0) return false;
      }
      const extensionFlag = readBits(1);
      if (extensionFlag !== 0) {
        // Fail closed on ER/scalable/unknown GA extensions.
        return false;
      }
    }
    if (aot !== 5 && aot !== 29 && bitLen - bitPos >= 11) {
      const syncExt = readBits(11);
      if (syncExt === 0x2b7) {
        let extAot = readBits(5);
        if (extAot < 0) return false;
        if (extAot === 31) {
          const ext = readBits(6);
          if (ext < 0) return false;
          extAot = 32 + ext;
        }
        if (extAot !== 5) {
          // Fail closed on AOT_ER_BSAC (22, extensionChannelConfiguration) and any non-SBR extension.
          return false;
        }
        const sbrPresent = readBits(1);
        if (sbrPresent < 0) return false;
        if (sbrPresent === 1) {
          const extSrIdx = readBits(4);
          if (extSrIdx < 0) return false;
          let extSr = 0;
          if (extSrIdx === 15) {
            const explicitExtSr = readBits(24);
            if (explicitExtSr < 1000 || explicitExtSr > 384000) return false;
            extSr = explicitExtSr;
          } else if (extSrIdx < ADTS_SAMPLE_RATES.length) {
            extSr = ADTS_SAMPLE_RATES[extSrIdx];
          } else {
            return false;
          }
          // Keep the smaller of core/extension sample rates so resampling to targetSampleRate never undercounts.
          sr = _MathMin(sr, extSr);
          effSpp = 2048;
          if (bitLen - bitPos >= 12) {
            const psSync = readBits(11);
            if (psSync === 0x548) {
              const psPresent = readBits(1);
              if (psPresent < 0) return false;
              if (psPresent === 1 && effCh === 1) effCh = 2;
            } else if (psSync !== 0) {
              return false;
            }
          }
        }
      } else if (syncExt !== 0) {
        // Fail closed on unknown sync extensions / non-zero trailing payload.
        return false;
      }
    }
    // Fail closed if any non-zero trailing bits remain unparsed after GASpecificConfig / sync extensions.
    for (let bp = bitPos; bp < bitLen; bp++) {
      if (((b[ascStart + (bp >> 3)] >> (7 - (bp & 7))) & 1) !== 0) {
        return false;
      }
    }
    parsedChannels = _MathMax(parsedChannels ?? 0, effCh);
    parsedSr = parsedSr !== undefined ? _MathMin(parsedSr, sr) : sr;
    parsedSamplesPerPacket = _MathMax(parsedSamplesPerPacket ?? 0, effSpp);
    return true;
  };

  const scanDescriptors = (from: number, lim: number, depth: number): boolean => {
    if (depth > 4) return false;
    let cur = from;
    while (cur < lim && b[cur] === 0) cur++;
    while (cur + 2 <= lim) {
      const tag = b[cur++];
      const sz = readLen(cur, lim);
      if (!sz) return false;
      const bodyStart = sz.next;
      const bodyEnd = _MathMin(lim, bodyStart + sz.len);
      if (tag === 0x03 /* ES_DescrTag */) {
        if (++seenEsDescr > 1) return false;
        if (bodyStart + 3 > bodyEnd) return false;
        let off = bodyStart + 2;
        const flags = b[off++];
        if ((flags & 0x80) !== 0) off += 2;
        if ((flags & 0x40) !== 0) {
          if (off >= bodyEnd) return false;
          off += 1 + b[off];
        }
        if ((flags & 0x20) !== 0) off += 2;
        if (off > bodyEnd) return false;
        if (off < bodyEnd && !scanDescriptors(off, bodyEnd, depth + 1)) return false;
      } else if (tag === 0x04 /* DecoderConfigDescrTag */) {
        if (++seenDecConfig > 1) return false;
        if (bodyStart + 13 > bodyEnd) return false;
        objectTypeIndication = b[bodyStart];
        if (objectTypeIndication === 0x69 || objectTypeIndication === 0x6b) {
          // MPEG-1/2 Audio (MP3-in-MP4): MPEG-2.5 frames can decode down to 8 kHz stereo and
          // FFmpeg's mov demuxer stream-parses multi-frame stsz entries (`AVSTREAM_PARSE_FULL`).
          parsedStreamParsedMp3 = true;
          parsedSamplesPerPacket = _MathMax(parsedSamplesPerPacket ?? 0, 2304);
          parsedSr = parsedSr !== undefined ? _MathMin(parsedSr, 8000) : 8000;
          parsedChannels = _MathMax(parsedChannels ?? 0, 2);
        } else if (
          objectTypeIndication !== 0x40 &&
          objectTypeIndication !== 0x66 &&
          objectTypeIndication !== 0x67 &&
          objectTypeIndication !== 0x68
        ) {
          // Fail closed on unparsed ESDS codecs (e.g. Vorbis 0xdd, Opus-in-esds 0xad, etc.)
          // whose real channel count, frame size, and sample rate are hidden inside codec headers.
          return false;
        }
        if (!scanDescriptors(bodyStart + 13, bodyEnd, depth + 1)) return false;
      } else if (tag === 0x05 /* DecSpecificInfoTag */) {
        if (++seenDecSpecific > 1) return false;
        if (objectTypeIndication === 0x40 || objectTypeIndication === 0x66 || objectTypeIndication === 0x67 || objectTypeIndication === 0x68) {
          if (!parseAsc(bodyStart, bodyEnd)) return false;
        } else if (objectTypeIndication === 0) {
          return false;
        }
      }
      cur = bodyEnd;
      while (cur < lim && b[cur] === 0) cur++;
    }
    return true;
  };

  if (!scanDescriptors(p, end, 0) || seenDecConfig !== 1) return { ok: false };
  // AAC OTIs (0x40/0x66/0x67/0x68) without DecSpecificInfoTag (0x05) leave FFmpeg without
  // extradata (`AVSTREAM_PARSE_FULL` + in-band ADTS probing); require an explicit validated ASC.
  if (!parsedStreamParsedMp3 && seenDecSpecific !== 1) return { ok: false };
  return {
    ok: true,
    channels: parsedChannels,
    sampleRate: parsedSr,
    maxSamplesPerPacket: parsedSamplesPerPacket,
    isStreamParsedMp3: parsedStreamParsedMp3 || undefined,
  };
}

// ATSC A/52 Table 5.18: AC-3 frame sizes in 16-bit words for [48 kHz, 44.1 kHz, 32 kHz].
const AC3_FRAME_WORDS: ReadonlyArray<readonly [number, number, number]> = [
  [64, 69, 96], [64, 70, 96], [80, 87, 120], [80, 88, 120],
  [96, 104, 144], [96, 105, 144], [112, 121, 168], [112, 122, 168],
  [128, 139, 192], [128, 140, 192], [160, 174, 240], [160, 175, 240],
  [192, 208, 288], [192, 209, 288], [224, 243, 336], [224, 244, 336],
  [256, 278, 384], [256, 279, 384], [320, 348, 480], [320, 349, 480],
  [384, 417, 576], [384, 418, 576], [448, 487, 672], [448, 488, 672],
  [512, 557, 768], [512, 558, 768], [640, 696, 960], [640, 697, 960],
  [768, 835, 1152], [768, 836, 1152], [896, 975, 1344], [896, 976, 1344],
  [1024, 1114, 1536], [1024, 1115, 1536], [1152, 1253, 1728], [1152, 1254, 1728],
  [1280, 1393, 1920], [1280, 1394, 1920],
];
const AC3_SAMPLE_RATES = [48000, 44100, 32000] as const;
const EAC3_REDUCED_SAMPLE_RATES = [24000, 22050, 16000] as const;
const EAC3_BLOCK_SAMPLES = [256, 512, 768, 1536] as const;
const AC3_ACMOD_CHANNELS = [2, 1, 2, 3, 3, 4, 4, 5] as const;

function parseAc3FrameHeader(
  b: Uint8Array,
  pos: number,
  end: number,
): { frameSize: number; sampleRate: number; channels: number; samplesPerFrame: number } | null {
  if (pos + 7 > end || b[pos] !== 0x0b || b[pos + 1] !== 0x77) return null;
  const bsid = (b[pos + 5] >> 3) & 0x1f;
  if (bsid <= 10) {
    // Standard AC-3
    const fscod = (b[pos + 4] >> 6) & 0x03;
    const frmsizecod = b[pos + 4] & 0x3f;
    if (fscod >= 3 || frmsizecod >= AC3_FRAME_WORDS.length) return null;
    const frameSize = AC3_FRAME_WORDS[frmsizecod][fscod] * 2;
    if (frameSize < 128 || pos + frameSize > end) return null;
    const acmod = (b[pos + 6] >> 5) & 0x07;
    // Conservatively include LFE (+1, capped at 6) without parsing variable-length mix levels.
    const channels = _MathMin(6, AC3_ACMOD_CHANNELS[acmod] + 1);
    // ATSC A/52 Annex D / FFmpeg low-sample-rate AC-3 halves (bsid 9) or quarters (bsid 10) fscod rate.
    const srShift = bsid > 8 ? bsid - 8 : 0;
    return { frameSize, sampleRate: AC3_SAMPLE_RATES[fscod] >> srShift, channels, samplesPerFrame: 1536 };
  }
  if (bsid <= 16) {
    // Enhanced AC-3 (E-AC-3)
    const strmtyp = (b[pos + 2] >> 6) & 0x03;
    // ATSC A/52 Annex E & FFmpeg `ff_ac3_parse_header`: strmtyp === 3 (EAC3_FRAME_TYPE_RESERVED) is invalid.
    if (strmtyp === 3) return null;
    const frmsiz = ((b[pos + 2] & 0x07) << 8) | b[pos + 3];
    const frameSize = (frmsiz + 1) * 2;
    if (frameSize < 8 || pos + frameSize > end) return null;
    const fscod = (b[pos + 4] >> 6) & 0x03;
    const fscod2OrBlocks = (b[pos + 4] >> 4) & 0x03;
    let sampleRate: number;
    let samplesPerFrame: number;
    if (fscod === 3) {
      if (fscod2OrBlocks >= 3) return null;
      sampleRate = EAC3_REDUCED_SAMPLE_RATES[fscod2OrBlocks];
      samplesPerFrame = 1536;
    } else {
      sampleRate = AC3_SAMPLE_RATES[fscod];
      samplesPerFrame = EAC3_BLOCK_SAMPLES[fscod2OrBlocks];
    }
    const acmod = (b[pos + 4] >> 1) & 0x07;
    const lfeon = b[pos + 4] & 0x01;
    const channels = AC3_ACMOD_CHANNELS[acmod] + lfeon;
    return { frameSize, sampleRate, channels, samplesPerFrame };
  }
  return null;
}

function scanMp3FramesInRanges(
  b: Uint8Array,
  ranges: ReadonlyArray<readonly [number, number]>,
  maxSamples: number,
  targetSampleRate: number,
): { ok: true; samples: number; parsedBytes: number; maxChannels: number } | { ok: false; reason: string } {
  let samples = 0;
  let parsedBytes = 0;
  let maxChannels = 0;
  for (let r = 0; r < ranges.length; r++) {
    const rStart = ranges[r][0];
    const rEnd = ranges[r][1];
    let pos = rStart;
    while (pos + 4 <= rEnd) {
      const hdr = parseMpegFrameHeader(b, pos);
      if (hdr && pos + hdr.frameSize <= rEnd) {
        const nextPos = pos + hdr.frameSize;
        const chained =
          nextPos === rEnd ||
          (() => {
            const next = nextPos + 4 <= rEnd ? parseMpegFrameHeader(b, nextPos) : null;
            return Boolean(next && next.sampleRate === hdr.sampleRate);
          })();
        if (chained) {
          samples += _MathCeil(hdr.samplesPerFrame * hdr.channels * resampleScale(hdr.sampleRate, targetSampleRate));
          parsedBytes += hdr.frameSize;
          if (hdr.channels > maxChannels) maxChannels = hdr.channels;
          if (!_isFinite(samples) || samples > maxSamples) {
            return { ok: false, reason: `decoded MP4 audio exceeds maximum audio sample budget (${maxSamples} samples)` };
          }
          pos = nextPos;
          continue;
        }
      }
      pos++;
    }
  }
  return { ok: true, samples, parsedBytes, maxChannels };
}

function scanAc3FramesInRanges(
  b: Uint8Array,
  ranges: ReadonlyArray<readonly [number, number]>,
  maxSamples: number,
  targetSampleRate: number,
): { ok: true; samples: number; parsedBytes: number; maxChannels: number } | { ok: false; reason: string } {
  let samples = 0;
  let parsedBytes = 0;
  let maxChannels = 0;
  for (let r = 0; r < ranges.length; r++) {
    const rStart = ranges[r][0];
    const rEnd = ranges[r][1];
    let pos = rStart;
    while (pos + 7 <= rEnd) {
      const hdr = parseAc3FrameHeader(b, pos, rEnd);
      if (hdr) {
        const nextPos = pos + hdr.frameSize;
        const chained =
          nextPos === rEnd ||
          (() => {
            const next = nextPos + 7 <= rEnd ? parseAc3FrameHeader(b, nextPos, rEnd) : null;
            return Boolean(next && next.sampleRate === hdr.sampleRate);
          })();
        if (chained) {
          samples += _MathCeil(hdr.samplesPerFrame * hdr.channels * resampleScale(hdr.sampleRate, targetSampleRate));
          parsedBytes += hdr.frameSize;
          if (hdr.channels > maxChannels) maxChannels = hdr.channels;
          if (!_isFinite(samples) || samples > maxSamples) {
            return { ok: false, reason: `decoded MP4 audio exceeds maximum audio sample budget (${maxSamples} samples)` };
          }
          pos = nextPos;
          continue;
        }
      }
      pos++;
    }
  }
  return { ok: true, samples, parsedBytes, maxChannels };
}

function estimateMp4(b: Uint8Array, maxSamples: number, targetSampleRate: number): { ok: true; samples: number } | { ok: false; reason: string } {
  let isIsobmff = false;
  let hasMvhd = false;
  let mvhdTimescale = 0;
  let mvhdDuration = 0;
  let boxCount = 0;
  let metadataBoxCount = 0;
  const MAX_MP4_STRUCTURAL_BOXES = 4096;
  const MAX_MP4_METADATA_BOXES = 16384;
  const chargeMp4Box = (inMetadata: boolean): boolean =>
    inMetadata ? ++metadataBoxCount <= MAX_MP4_METADATA_BOXES : ++boxCount <= MAX_MP4_STRUCTURAL_BOXES;

  type TrackInfo = {
    isAudio: boolean;
    hasHdlr: boolean;
    isVideoHdlr: boolean;
    isExplicitNonAudio: boolean;
    hasAudioIndicators: boolean;
    visualAudioSmuggle: boolean;
    videoAudioFourcc: boolean;
    uninspectedStsdOverflow: boolean;
    hasUnsafeNonAudioEntry: boolean;
    hasMdhd: boolean;
    mdhdTimescale: number;
    mdhdDuration: number;
    sttsTicks: number;
    sttsPackets: number;
    stszPackets: number;
    stszBytes: number;
    stszMaxSampleBytes: number;
    stszFixedSize: number;
    maxStszFixedSize: number;
    hasFixedOrEmptyStsz: boolean;
    stszEntryCount: number;
    stszEntrySizes: Uint32Array | null;
    stszCountBoxes: number;
    chunkOffsets: number[] | null;
    stscRuns: Array<{ firstChunk: number; samplesPerChunk: number }> | null;
    maxStscSamplesPerChunk: number;
    chunkTableInvalid: boolean;
    elstTicks: number;
    elstTotalEntries: number;
    elstNonEmptyEntries: number;
    channels: number;
    effectiveSampleRate: number;
    hasEntryWithoutSampleRate: boolean;
    maxSamplesPerPacket: number;
    flacDeclaredSamples: number;
    isFlac: boolean;
    isPcm: boolean;
    isAac: boolean;
    isBareMp4a: boolean;
    isStreamParsedMp3: boolean;
    isStreamParsedAc3: boolean;
    hasNonStreamParsedCodec: boolean;
    pcmBytesPerSample: number;
    stsdOverflow: boolean;
    stsdInvalid: boolean;
    stsdFramingInvalid: boolean;
    stsdBeforeHdlr: boolean;
    videoShortStsdEntry: boolean;
    hasUnknownFourcc: boolean;
  };
  const tracks: TrackInfo[] = [];

    const resolveTrackChunkRanges = (
      curTrack: TrackInfo,
      maxMappedBytes: number = b.length,
      targetSampleCount: number = curTrack.stszEntryCount,
      targetTotalBytes: number = curTrack.stszBytes,
    ): Array<readonly [number, number]> | null => {
      if (
        curTrack.chunkTableInvalid ||
        curTrack.stszCountBoxes !== 1 ||
        !curTrack.chunkOffsets ||
        !curTrack.stscRuns ||
        curTrack.chunkOffsets.length === 0 ||
        curTrack.stscRuns.length === 0 ||
        targetSampleCount <= 0
      ) {
        return null;
      }
      const offsets = curTrack.chunkOffsets;
      const runs = curTrack.stscRuns;
      if (runs[0].firstChunk !== 1) return null;
      for (let i = 0; i < runs.length; i++) {
        if (runs[i].samplesPerChunk <= 0) return null;
        if (i > 0 && runs[i].firstChunk <= runs[i - 1].firstChunk) return null;
      }
      const sizes = curTrack.stszEntrySizes;
      const fixed = curTrack.stszFixedSize;
      if (fixed <= 0 && (!sizes || sizes.length < targetSampleCount)) return null;

      const ranges: Array<readonly [number, number]> = [];
      let runIdx = 0;
      let sampleIdx = 0;
      let mappedBytes = 0;
      for (let chunkIdx = 0; chunkIdx < offsets.length && sampleIdx < targetSampleCount; chunkIdx++) {
        const chunkNum = chunkIdx + 1;
        while (runIdx + 1 < runs.length && chunkNum >= runs[runIdx + 1].firstChunk) runIdx++;
        const n = _MathMin(runs[runIdx].samplesPerChunk, targetSampleCount - sampleIdx);
        let chunkBytes = 0;
        if (fixed > 0) {
          chunkBytes = n * fixed;
        } else {
          for (let k = 0; k < n; k++) chunkBytes += sizes![sampleIdx + k];
        }
        sampleIdx += n;
        const cStart = offsets[chunkIdx];
        const cEnd = cStart + chunkBytes;
        if (!_isFinite(cStart) || !_isFinite(cEnd) || cStart < 0 || cEnd < cStart || cEnd > b.length) {
          return null;
        }
        if (chunkBytes > 0) {
          mappedBytes += chunkBytes;
          if (mappedBytes > maxMappedBytes) return null;
          pushArr(ranges, [cStart, cEnd]);
        }
      }
      if (sampleIdx !== targetSampleCount || mappedBytes !== targetTotalBytes) return null;
      return ranges;
    };

  const readF64Be = (offset: number): number => {
    if (offset + 8 > b.length) return 0;
    try {
      const dv = new _DataView(b.buffer, b.byteOffset + offset, 8);
      return _ReflectApply(_dvGetFloat64, dv, [0, false]) as number;
    } catch {
      return 0;
    }
  };

  const isPcmFourcc = (o: number): number => {
    if (match4(b, o, 0x72, 0x61, 0x77, 0x20) || match4(b, o, 0x61, 0x6c, 0x61, 0x77) || match4(b, o, 0x75, 0x6c, 0x61, 0x77)) return 1; // raw / alaw / ulaw
    if (match4(b, o, 0x74, 0x77, 0x6f, 0x73) || match4(b, o, 0x73, 0x6f, 0x77, 0x74)) return 2; // twos / sowt
    if (match4(b, o, 0x69, 0x6e, 0x32, 0x34)) return 3; // in24
    if (
      match4(b, o, 0x69, 0x6e, 0x33, 0x32) ||
      match4(b, o, 0x66, 0x6c, 0x33, 0x32) ||
      match4(b, o, 0x66, 0x70, 0x63, 0x6d) // fpcm (ISO/IEC 23003-5 float PCM)
    ) return 4; // in32 / fl32 / fpcm
    if (match4(b, o, 0x66, 0x6c, 0x36, 0x34)) return 8; // fl64
    if (
      match4(b, o, 0x6c, 0x70, 0x63, 0x6d) || // lpcm (conservative 1 byte/sample floor)
      match4(b, o, 0x69, 0x70, 0x63, 0x6d) // ipcm (ISO/IEC 23003-5 integer PCM, conservative 1 byte/sample floor)
    ) return 1;
    return 0;
  };

  const isSafeNonAudioFourcc = (o: number): boolean =>
    match4(b, o, 0x74, 0x78, 0x33, 0x67) || // tx3g
    match4(b, o, 0x74, 0x65, 0x78, 0x74) || // text
    match4(b, o, 0x77, 0x76, 0x74, 0x74) || // wvtt
    match4(b, o, 0x73, 0x74, 0x70, 0x70) || // stpp
    match4(b, o, 0x63, 0x36, 0x30, 0x38) || // c608
    match4(b, o, 0x63, 0x37, 0x30, 0x38) || // c708
    match4(b, o, 0x74, 0x6d, 0x63, 0x64) || // tmcd
    match4(b, o, 0x6d, 0x65, 0x62, 0x78) || // mebx
    match4(b, o, 0x6d, 0x65, 0x74, 0x74) || // mett
    match4(b, o, 0x6d, 0x65, 0x74, 0x78) || // metx
    match4(b, o, 0x75, 0x72, 0x69, 0x6d) || // urim
    match4(b, o, 0x72, 0x74, 0x70, 0x20) || // rtp 
    match4(b, o, 0x73, 0x64, 0x70, 0x20); // sdp 

  const isVideoEsdsOti = (oti: number): boolean =>
    oti === 0x20 || // MPEG-4 Visual
    oti === 0x21 || // H.264 / AVC
    oti === 0x23 || // HEVC / H.265
    (oti >= 0x60 && oti <= 0x65) || // MPEG-2 Video
    oti === 0x6a || // MPEG-1 Video
    oti === 0x6c || // JPEG
    oti === 0x6d || // PNG
    oti === 0x6e || // JPEG 2000
    oti === 0xa3 || // VC-1
    oti === 0xa4 || // Dirac
    oti === 0xb1; // VP9

  // Inspect an `esds` box inside a VisualSampleEntry (+86) to distinguish legitimate video
  // descriptors (e.g. mp4v OTI=0x20) from audio-smuggling descriptors (e.g. OTI=0x6b MP3 / 0x40 AAC)
  // that FFmpeg's mov demuxer promotes to AVMEDIA_TYPE_AUDIO even on hdlr="vide" tracks.
  const isPureVideoEsds = (bodyStart: number, bodyEnd: number): boolean => {
    // ISO/IEC 14496-12 `esds` is always a FullBox with a mandatory 4-byte version+flags header
    // that FFmpeg's `ff_mov_read_esds()` skips unconditionally. Fail closed on non-zero version/flags
    // so crafted bytes 0..3 cannot create a 4-byte parser offset differential hiding an audio OTI.
    if (bodyStart + 4 >= bodyEnd) return false;
    if (b[bodyStart] !== 0 || b[bodyStart + 1] !== 0 || b[bodyStart + 2] !== 0 || b[bodyStart + 3] !== 0) {
      return false;
    }
    const p = bodyStart + 4;
    let foundDecConfig = false;
    let validVideoOti = false;
    const readLenLocal = (off: number, lim: number): { len: number; next: number } | null => {
      let len = 0;
      let count = 0;
      while (off < lim && count < 4) {
        const byte = b[off++];
        len = (len << 7) | (byte & 0x7f);
        count++;
        if ((byte & 0x80) === 0) return { len, next: off };
      }
      return null;
    };
    const scan = (from: number, lim: number, depth: number): boolean => {
      if (depth > 4) return false;
      let cur = from;
      while (cur < lim && b[cur] === 0) cur++;
      while (cur + 2 <= lim) {
        const tag = b[cur++];
        const sz = readLenLocal(cur, lim);
        if (!sz) return false;
        const dStart = sz.next;
        if (dStart + sz.len > lim) return false;
        const dEnd = dStart + sz.len;
        if (tag === 0x03) {
          if (dStart + 3 > dEnd) return false;
          let off = dStart + 2;
          const flags = b[off++];
          if ((flags & 0x80) !== 0) off += 2;
          if ((flags & 0x40) !== 0) {
            if (off >= dEnd) return false;
            off += 1 + b[off];
          }
          if ((flags & 0x20) !== 0) off += 2;
          if (off > dEnd) return false;
          if (off < dEnd && !scan(off, dEnd, depth + 1)) return false;
        } else if (tag === 0x04) {
          if (foundDecConfig || dStart + 13 > dEnd) return false;
          foundDecConfig = true;
          const oti = b[dStart];
          if (!isVideoEsdsOti(oti)) return false;
          validVideoOti = true;
          if (!scan(dStart + 13, dEnd, depth + 1)) return false;
        }
        cur = dEnd;
        while (cur < lim && b[cur] === 0) cur++;
      }
      return cur === lim;
    };
    return scan(p, bodyEnd, 0) && validVideoOti;
  };

  const walkBoxes = (start: number, end: number, depth: number, track: TrackInfo | null, inMetadata = false): boolean => {
    if (depth > 16) return false;
    // Container fourccs dispatched recursively by FFmpeg's `mov_read_default` regardless of parent
    // context. Recursing uniformly across `walkBoxes`, `scanStsdChildren`, and VisualSampleEntry `+86`
    // prevents wrapping `esds`, `elst`, `dOps`, `dfLa`, `alac`, `cmov`, `moof`, or `mvex` inside
    // alternate containers (`sinf`, `schi`, `dinf`, `udta`, `tref`, `gmhd`, `rinf`, `ilst`, `rmra`,
    // `rmda`, `strk`, `wave`, `iprp`, `ipco`, `meta`) to evade pre-decode sample accounting.
    const isMp4StructuralContainerFourcc = (off: number): boolean =>
      match4(b, off, 0x6d, 0x6f, 0x6f, 0x76) || // moov
      match4(b, off, 0x6d, 0x64, 0x69, 0x61) || // mdia
      match4(b, off, 0x6d, 0x69, 0x6e, 0x66) || // minf
      match4(b, off, 0x73, 0x74, 0x62, 0x6c) || // stbl
      match4(b, off, 0x65, 0x64, 0x74, 0x73) || // edts
      match4(b, off, 0x64, 0x69, 0x6e, 0x66) || // dinf
      match4(b, off, 0x74, 0x72, 0x65, 0x66) || // tref
      match4(b, off, 0x73, 0x69, 0x6e, 0x66) || // sinf
      match4(b, off, 0x73, 0x63, 0x68, 0x69) || // schi
      match4(b, off, 0x72, 0x69, 0x6e, 0x66) || // rinf
      match4(b, off, 0x77, 0x61, 0x76, 0x65); // wave
    // Metadata/auxiliary containers use a separate bounded counter so well-formed MP4s with >4096
    // benign metadata items (e.g. `udta`/`ilst`/`meta`) do not exhaust the structural box limit.
    const isMp4MetadataContainerFourcc = (off: number): boolean =>
      match4(b, off, 0x75, 0x64, 0x74, 0x61) || // udta
      match4(b, off, 0x67, 0x6d, 0x68, 0x64) || // gmhd
      match4(b, off, 0x69, 0x6c, 0x73, 0x74) || // ilst
      match4(b, off, 0x72, 0x6d, 0x72, 0x61) || // rmra
      match4(b, off, 0x72, 0x6d, 0x64, 0x61) || // rmda
      match4(b, off, 0x73, 0x74, 0x72, 0x6b) || // strk
      match4(b, off, 0x69, 0x70, 0x72, 0x70) || // iprp
      match4(b, off, 0x69, 0x70, 0x63, 0x6f); // ipco
    const isMp4ContainerFourcc = (off: number): boolean =>
      isMp4StructuralContainerFourcc(off) || isMp4MetadataContainerFourcc(off);
    const isMetaFourcc = (off: number): boolean => match4(b, off, 0x6d, 0x65, 0x74, 0x61); // meta
    const metaChildStart = (bodyStart: number, bodyEnd: number): number => {
      // Match FFmpeg `mov_read_meta`: scan forward in 4-byte steps for `hdlr` and rewind 4 bytes
      // to its box size header (failing closed if `hdlr` appears at offset 0 and would rewind
      // into the enclosing `meta` header). Falls back to FullBox `+4` when no `hdlr` is present.
      for (let p = bodyStart; p + 4 <= bodyEnd; p += 4) {
        if (match4(b, p, 0x68, 0x64, 0x6c, 0x72)) {
          if (p < bodyStart + 4) return -1;
          return p - 4;
        }
      }
      return bodyStart + 4;
    };
    const isRejectedDynamicMp4Fourcc = (off: number): boolean =>
      match4(b, off, 0x6d, 0x6f, 0x6f, 0x66) || // moof
      match4(b, off, 0x6d, 0x76, 0x65, 0x78) || // mvex
      match4(b, off, 0x74, 0x72, 0x61, 0x66) || // traf (Track Fragment Box; mov_read_traf recurses via mov_read_default)
      match4(b, off, 0x63, 0x6d, 0x6f, 0x76) || // cmov
      match4(b, off, 0x77, 0x66, 0x65, 0x78); // wfex (WAVEFORMATEX can hijack codec/rate/channels or promote vide tracks)
    // Codec configuration / sample-rate boxes that belong strictly inside `stsd` sample entries;
    // FFmpeg's `mov_read_default` dispatches them at any level (`stbl`/`minf`/`mdia`/`trak`/`moov`).
    const isStsdOnlyCodecConfigFourcc = (off: number): boolean =>
      match4(b, off, 0x65, 0x73, 0x64, 0x73) || // esds
      match4(b, off, 0x64, 0x4f, 0x70, 0x73) || // dOps
      match4(b, off, 0x64, 0x66, 0x4c, 0x61) || // dfLa
      match4(b, off, 0x61, 0x6c, 0x61, 0x63) || // alac
      match4(b, off, 0x64, 0x61, 0x63, 0x33) || // dac3
      match4(b, off, 0x64, 0x65, 0x63, 0x33) || // dec3
      match4(b, off, 0x67, 0x6c, 0x62, 0x6c) || // glbl
      match4(b, off, 0x70, 0x63, 0x6d, 0x43) || // pcmC
      match4(b, off, 0x73, 0x72, 0x61, 0x74) || // srat
      match4(b, off, 0x63, 0x68, 0x61, 0x6e) || // chan
      match4(b, off, 0x63, 0x68, 0x6e, 0x6c); // chnl
    // Track/movie-level boxes that FFmpeg's `mov_read_default` dispatches even when smuggled inside
    // an `AudioSampleEntry` or `VisualSampleEntry` (+36/+52/+72/+86). None belong inside `stsd`.
    const isForbiddenStsdNestedBoxFourcc = (off: number): boolean =>
      match4(b, off, 0x65, 0x6c, 0x73, 0x74) || // elst
      match4(b, off, 0x73, 0x6d, 0x68, 0x64) || // smhd
      match4(b, off, 0x73, 0x74, 0x73, 0x64) || // stsd
      match4(b, off, 0x73, 0x74, 0x74, 0x73) || // stts
      match4(b, off, 0x73, 0x74, 0x73, 0x7a) || // stsz
      match4(b, off, 0x73, 0x74, 0x7a, 0x32) || // stz2
      match4(b, off, 0x73, 0x74, 0x73, 0x63) || // stsc
      match4(b, off, 0x73, 0x74, 0x63, 0x6f) || // stco
      match4(b, off, 0x63, 0x6f, 0x36, 0x34) || // co64
      match4(b, off, 0x6d, 0x64, 0x68, 0x64) || // mdhd
      match4(b, off, 0x6d, 0x76, 0x68, 0x64); // mvhd
    // Reject `hdlr` smuggled inside `stsd` sample entries (FFmpeg's `mov_read_hdlr` can flip a
    // `vide` track's `codec_type` to `AVMEDIA_TYPE_AUDIO` mid-`stsd`). Only permit benign
    // metadata handlers (`mdir`/`mdta`) inside `meta` containers.
    const isDisallowedStsdHdlr = (fourccOff: number, hBodyStart: number, hBodyEnd: number, inMeta: boolean): boolean => {
      if (!match4(b, fourccOff, 0x68, 0x64, 0x6c, 0x72)) return false;
      if (!inMeta || hBodyStart + 12 > hBodyEnd) return true;
      return (
        !match4(b, hBodyStart + 8, 0x6d, 0x64, 0x69, 0x72) && // mdir
        !match4(b, hBodyStart + 8, 0x6d, 0x64, 0x74, 0x61) // mdta
      );
    };

    let pos = start;
    while (pos + 8 <= end) {
      if (!chargeMp4Box(inMetadata)) return false;
      let size = u32be(b, pos);
      let hdrLen = 8;
      if (size === 1) {
        if (pos + 16 > end) return false;
        size = u64be(b, pos + 8);
        hdrLen = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < hdrLen || pos + size > end) return false;
      const bodyStart = pos + hdrLen;
      const bodyEnd = pos + size;

      // Reject fragmented (moof/mvex/traf), compressed-moov (cmov), wfex, and out-of-stsd codec
      // config / srat boxes fail-closed so FFmpeg's mov_read_default cannot mutate codec/rate outside stsd.
      if (isRejectedDynamicMp4Fourcc(pos + 4) || isStsdOnlyCodecConfigFourcc(pos + 4)) {
        return false;
      }
      // Track ISOBMFF vs QuickTime (`qt  `) major brand matching FFmpeg's `mov_read_ftyp` (`c->isom = 1`).
      if (match4(b, pos + 4, 0x66, 0x74, 0x79, 0x70) && bodyStart + 4 <= bodyEnd) {
        if (!match4(b, bodyStart, 0x71, 0x74, 0x20, 0x20)) isIsobmff = true;
      } else if (isMp4ContainerFourcc(pos + 4)) {
        const childInMetadata = inMetadata || isMp4MetadataContainerFourcc(pos + 4);
        if (!walkBoxes(bodyStart, bodyEnd, depth + 1, track, childInMetadata)) return false;
      } else if (isMetaFourcc(pos + 4)) {
        const mStart = metaChildStart(bodyStart, bodyEnd);
        if (mStart < 0) return false;
        if (mStart <= bodyEnd && !walkBoxes(mStart, bodyEnd, depth + 1, track, true)) return false;
      } else if (match4(b, pos + 4, 0x74, 0x72, 0x61, 0x6b)) {
        const curTrack: TrackInfo = {
          isAudio: false,
          hasHdlr: false,
          isVideoHdlr: false,
          isExplicitNonAudio: false,
          hasAudioIndicators: false,
          visualAudioSmuggle: false,
          videoAudioFourcc: false,
          uninspectedStsdOverflow: false,
          hasUnsafeNonAudioEntry: false,
          hasMdhd: false,
          mdhdTimescale: 0,
          mdhdDuration: 0,
          sttsTicks: 0,
          sttsPackets: 0,
          stszPackets: 0,
          stszBytes: 0,
          stszMaxSampleBytes: 0,
          stszFixedSize: 0,
          maxStszFixedSize: 0,
          hasFixedOrEmptyStsz: false,
          stszEntryCount: 0,
          stszEntrySizes: null,
          stszCountBoxes: 0,
          chunkOffsets: null,
          stscRuns: null,
          maxStscSamplesPerChunk: 0,
          chunkTableInvalid: false,
          elstTicks: 0,
          elstTotalEntries: 0,
          elstNonEmptyEntries: 0,
          channels: 2,
          effectiveSampleRate: 0,
          hasEntryWithoutSampleRate: false,
          maxSamplesPerPacket: 0,
          flacDeclaredSamples: 0,
          isFlac: false,
          isPcm: false,
          isAac: false,
          isBareMp4a: false,
          isStreamParsedMp3: false,
          isStreamParsedAc3: false,
          hasNonStreamParsedCodec: false,
          pcmBytesPerSample: 0,
          stsdOverflow: false,
          stsdInvalid: false,
          stsdFramingInvalid: false,
          stsdBeforeHdlr: false,
          videoShortStsdEntry: false,
          hasUnknownFourcc: false,
        };
        if (!walkBoxes(bodyStart, bodyEnd, depth + 1, curTrack)) return false;
        const hasTrackSamples =
          curTrack.stszPackets > 0 ||
          curTrack.sttsPackets > 0 ||
          (curTrack.chunkOffsets !== null && curTrack.chunkOffsets.length > 0) ||
          curTrack.elstNonEmptyEntries > 0;
        if (
          curTrack.isAudio ||
          curTrack.visualAudioSmuggle ||
          (curTrack.isVideoHdlr &&
            hasTrackSamples &&
            (curTrack.videoAudioFourcc ||
              curTrack.uninspectedStsdOverflow ||
              curTrack.stsdFramingInvalid ||
              curTrack.stsdBeforeHdlr ||
              curTrack.videoShortStsdEntry)) ||
          (!curTrack.isVideoHdlr &&
            (curTrack.hasAudioIndicators ||
              curTrack.hasUnsafeNonAudioEntry ||
              !curTrack.isExplicitNonAudio ||
              curTrack.stsdInvalid ||
              curTrack.stsdOverflow))
        ) {
          pushArr(tracks, curTrack);
        }
      } else if (
        inMetadata &&
        (isForbiddenStsdNestedBoxFourcc(pos + 4) ||
          isDisallowedStsdHdlr(pos + 4, bodyStart, bodyEnd, true))
      ) {
        // Reject structural movie/track/sample-table boxes (mvhd/mdhd/smhd/stsd/stts/stsz/stz2/stsc/stco/co64/elst)
        // and non-metadata hdlr boxes smuggled inside auxiliary/metadata containers (gmhd/ipco/strk/rmra/rmda/udta/meta)
        // where FFmpeg ignores them or dispatches them differently.
        return false;
      } else if (match4(b, pos + 4, 0x6d, 0x76, 0x68, 0x64) && bodyStart + 20 <= bodyEnd) {
        if (hasMvhd) return false;
        hasMvhd = true;
        const ver = b[bodyStart];
        if (ver === 0 && bodyStart + 20 <= bodyEnd) {
          mvhdTimescale = u32be(b, bodyStart + 12);
          mvhdDuration = u32be(b, bodyStart + 16);
        } else if (ver === 1 && bodyStart + 32 <= bodyEnd) {
          mvhdTimescale = u32be(b, bodyStart + 20);
          mvhdDuration = u64be(b, bodyStart + 24);
        }
      } else if (track && match4(b, pos + 4, 0x6d, 0x64, 0x68, 0x64) && bodyStart + 20 <= bodyEnd) {
        if (track.hasMdhd) return false;
        track.hasMdhd = true;
        const ver = b[bodyStart];
        if (ver === 0 && bodyStart + 20 <= bodyEnd) {
          track.mdhdTimescale = u32be(b, bodyStart + 12);
          track.mdhdDuration = u32be(b, bodyStart + 16);
        } else if (ver === 1 && bodyStart + 32 <= bodyEnd) {
          track.mdhdTimescale = u32be(b, bodyStart + 20);
          track.mdhdDuration = u64be(b, bodyStart + 24);
        }
      } else if (track && match4(b, pos + 4, 0x73, 0x6d, 0x68, 0x64)) {
        // Sound Media Header Box (smhd) indicates an audio track even if hdlr is absent or set to "vide".
        track.hasAudioIndicators = true;
        track.visualAudioSmuggle = true;
      } else if (track && match4(b, pos + 4, 0x68, 0x64, 0x6c, 0x72) && bodyStart + 12 <= bodyEnd) {
        if (inMetadata) {
          // Benign metadata handler (`mdir`/`mdta`) inside `meta`/`udta` does not define the track handler.
          pos = bodyEnd;
          continue;
        }
        if (track.hasHdlr) return false;
        track.hasHdlr = true;
        if (match4(b, bodyStart + 8, 0x73, 0x6f, 0x75, 0x6e)) {
          track.isAudio = true; // "soun"
        } else if (match4(b, bodyStart + 8, 0x76, 0x69, 0x64, 0x65)) {
          track.isVideoHdlr = true; // "vide"
          track.isExplicitNonAudio = true;
        } else if (
          match4(b, bodyStart + 8, 0x74, 0x65, 0x78, 0x74) || // "text"
          match4(b, bodyStart + 8, 0x73, 0x62, 0x74, 0x6c) || // "sbtl"
          match4(b, bodyStart + 8, 0x73, 0x75, 0x62, 0x74) || // "subt"
          match4(b, bodyStart + 8, 0x68, 0x69, 0x6e, 0x74) || // "hint"
          match4(b, bodyStart + 8, 0x6d, 0x65, 0x74, 0x61) || // "meta"
          match4(b, bodyStart + 8, 0x74, 0x6d, 0x63, 0x64) || // "tmcd"
          match4(b, bodyStart + 8, 0x63, 0x6c, 0x63, 0x70) || // "clcp"
          match4(b, bodyStart + 8, 0x6d, 0x64, 0x69, 0x72) || // "mdir"
          match4(b, bodyStart + 8, 0x6f, 0x64, 0x73, 0x6d) || // "odsm"
          match4(b, bodyStart + 8, 0x73, 0x64, 0x73, 0x6d) // "sdsm"
        ) {
          track.isExplicitNonAudio = true;
        }
      } else if (track && match4(b, pos + 4, 0x73, 0x74, 0x73, 0x64)) {
        if (!track.hasHdlr) {
          // FFmpeg reads `mdia` boxes in file order: `minf`/`stsd` before `hdlr="vide"` lets
          // `ff_mov_read_stsd_entries` promote `codec_type` from UNKNOWN to AUDIO before `hdlr` runs.
          track.stsdBeforeHdlr = true;
        }
        if (bodyStart + 8 > bodyEnd) {
          track.stsdInvalid = true;
          track.stsdFramingInvalid = true;
        } else {
          const stsdVer = b[bodyStart];
          if (stsdVer > 1) {
            track.stsdInvalid = true;
            track.stsdFramingInvalid = true;
          }
          const MAX_STSD_ENTRIES = 256;
          const rawCount = u32be(b, bodyStart + 4);
          if (rawCount === 0) {
            track.stsdInvalid = true;
            track.stsdFramingInvalid = true;
          } else if (rawCount > MAX_STSD_ENTRIES) {
            track.stsdOverflow = true;
          }
          const count = _MathMin(rawCount, MAX_STSD_ENTRIES);
          let entryPos = bodyStart + 8;
          for (let i = 0; i < count; i++) {
            if (entryPos + 8 > bodyEnd) {
              track.stsdInvalid = true;
              track.stsdFramingInvalid = true;
              break;
            }
            let entrySize = u32be(b, entryPos);
            if (entrySize === 0) {
              let allZero = true;
              for (let z = entryPos; z < bodyEnd; z++) {
                if (b[z] !== 0) {
                  allZero = false;
                  break;
                }
              }
              track.stsdInvalid = true;
              track.stsdFramingInvalid = true;
              if (allZero) break;
              entrySize = bodyEnd - entryPos;
            } else if (entrySize === 1) {
              track.stsdInvalid = true;
              track.stsdFramingInvalid = true;
              if (entryPos + 16 > bodyEnd) break;
              const extSize = u64be(b, entryPos + 8);
              if (extSize < 16) break;
              entrySize = _MathMin(extSize, bodyEnd - entryPos);
            } else if (entrySize < 8) {
              track.stsdInvalid = true;
              track.stsdFramingInvalid = true;
              break;
            } else if (entryPos + entrySize > bodyEnd) {
              // Match FFmpeg `ff_mov_read_stsd_entries`: clamp oversized entry sizes to remaining
              // `stsd` bytes while flagging `stsdFramingInvalid` so malformed `vide` entries fail
              // closed and still undergo fourcc / `+86` visual child inspection.
              track.stsdInvalid = true;
              track.stsdFramingInvalid = true;
              entrySize = bodyEnd - entryPos;
            }
            const entryEnd = entryPos + entrySize;
            const isSafeNonAudio = isSafeNonAudioFourcc(entryPos + 4);
            const pcmBps = isSafeNonAudio ? 0 : isPcmFourcc(entryPos + 4);
            const isRawFourcc = !isSafeNonAudio && match4(b, entryPos + 4, 0x72, 0x61, 0x77, 0x20); // "raw " (also valid video fourcc)
            const isMp4a = !isSafeNonAudio && match4(b, entryPos + 4, 0x6d, 0x70, 0x34, 0x61); // mp4a
            const isOpus = !isSafeNonAudio && match4(b, entryPos + 4, 0x4f, 0x70, 0x75, 0x73); // Opus
            const isFlac = !isSafeNonAudio && match4(b, entryPos + 4, 0x66, 0x4c, 0x61, 0x43); // fLaC
            const isAlac = !isSafeNonAudio && match4(b, entryPos + 4, 0x61, 0x6c, 0x61, 0x63); // alac
            const isAc3 =
              !isSafeNonAudio &&
              (match4(b, entryPos + 4, 0x61, 0x63, 0x2d, 0x33) || match4(b, entryPos + 4, 0x65, 0x63, 0x2d, 0x33));
            const isMp3 = !isSafeNonAudio && match4(b, entryPos + 4, 0x2e, 0x6d, 0x70, 0x33); // .mp3
            // Additional FFmpeg movaudio/wav audio-only fourccs (e.g. `ms\0\x55` MP3, `ms\0\x50` MP2,
            // `ms\0\x01`/`NONE` PCM, `ms\0\x06`/`ms\0\x07` alaw/ulaw, `ms\0\x11`/`ima4` ADPCM, `mp3 `,
            // AMR, QDesign, MACE, DTS, MLP, Vorbis, Speex) that FFmpeg promotes to AVMEDIA_TYPE_AUDIO
            // even on tracks without `hdlr="soun"` or with `hdlr="vide"`.
            const isExtraAudioFourcc =
              !isSafeNonAudio &&
              ((b[entryPos + 4] === 0x6d && b[entryPos + 5] === 0x73 && b[entryPos + 6] === 0x00) || // ms\0*
                (b[entryPos + 4] === 0x54 && b[entryPos + 5] === 0x53 && b[entryPos + 6] === 0x00) || // TS\0*
                match4(b, entryPos + 4, 0x4e, 0x4f, 0x4e, 0x45) || // NONE
                match4(b, entryPos + 4, 0x69, 0x6d, 0x61, 0x34) || // ima4
                match4(b, entryPos + 4, 0x6d, 0x70, 0x33, 0x20) || // "mp3 "
                match4(b, entryPos + 4, 0x2e, 0x6d, 0x70, 0x31) || // ".mp1"
                match4(b, entryPos + 4, 0x2e, 0x6d, 0x70, 0x32) || // ".mp2"
                match4(b, entryPos + 4, 0x73, 0x61, 0x6d, 0x72) || // samr
                match4(b, entryPos + 4, 0x73, 0x61, 0x77, 0x62) || // sawb
                match4(b, entryPos + 4, 0x51, 0x44, 0x4d, 0x32) || // QDM2
                match4(b, entryPos + 4, 0x51, 0x44, 0x4d, 0x43) || // QDMC
                match4(b, entryPos + 4, 0x4d, 0x41, 0x43, 0x33) || // MAC3
                match4(b, entryPos + 4, 0x4d, 0x41, 0x43, 0x36) || // MAC6
                match4(b, entryPos + 4, 0x61, 0x67, 0x73, 0x6d) || // agsm
                match4(b, entryPos + 4, 0x76, 0x64, 0x76, 0x61) || // vdva
                match4(b, entryPos + 4, 0x64, 0x76, 0x63, 0x61) || // dvca
                match4(b, entryPos + 4, 0x64, 0x74, 0x73, 0x63) || // dtsc
                match4(b, entryPos + 4, 0x64, 0x74, 0x73, 0x65) || // dtse
                match4(b, entryPos + 4, 0x64, 0x74, 0x73, 0x68) || // dtsh
                match4(b, entryPos + 4, 0x64, 0x74, 0x73, 0x6c) || // dtsl
                match4(b, entryPos + 4, 0x6d, 0x6c, 0x70, 0x61) || // mlpa
                match4(b, entryPos + 4, 0x76, 0x6f, 0x72, 0x62) || // vorb
                match4(b, entryPos + 4, 0x73, 0x70, 0x65, 0x78) || // spex
                match4(b, entryPos + 4, 0x73, 0x70, 0x78, 0x20)); // "spx "
            const isAudioExclusiveFourcc =
              (pcmBps > 0 && !isRawFourcc) || isMp4a || isOpus || isFlac || isAlac || isAc3 || isMp3 || isExtraAudioFourcc;
            if (pcmBps > 0 || isAudioExclusiveFourcc) {
              track.hasAudioIndicators = true;
            }
            if (isAudioExclusiveFourcc) {
              track.videoAudioFourcc = true;
            }
            if (!isSafeNonAudio && entrySize < 86) {
              // Every ISO BMFF VisualSampleEntry is >= 86 bytes; shorter entries on `vide` tracks
              // cannot be valid video entries and would bypass +86 visual child inspection.
              track.videoShortStsdEntry = true;
            }
            // Inspect VisualSampleEntry child boxes at offset +86 recursively BEFORE
            // isSafeNonAudioFourcc skipping (FFmpeg dispatches VisualSampleEntry on hdlr="vide"
            // regardless of fourcc, so tx3g/mebx/tmcd on a vide track still parses +86 child boxes)
            // and BEFORE AudioSampleEntry qtVer/ch/sr checks (whose offsets overlap VisualSampleEntry
            // width/height). Skip on known audio-exclusive fourccs whose AudioSampleEntry layout
            // places child boxes before +86, and skip isSafeNonAudio entries on explicit non-video tracks.
            if (!isAudioExclusiveFourcc && (!isSafeNonAudio || track.isVideoHdlr || !track.hasHdlr) && entryPos + 86 <= entryEnd) {
              let visualAudioSmuggle = false;
              const scanVisualChildren = (vFrom: number, vLim: number, vDepth: number, vInMetadata = false): void => {
                if (visualAudioSmuggle) return;
                if (vDepth > 8) {
                  visualAudioSmuggle = true;
                  return;
                }
                let vPos = vFrom;
                while (vPos + 8 <= vLim) {
                  if (!chargeMp4Box(vInMetadata)) {
                    visualAudioSmuggle = true;
                    return;
                  }
                  let vSize = u32be(b, vPos);
                  let vHdrLen = 8;
                  if (vSize === 1) {
                    if (vPos + 16 > vLim) {
                      visualAudioSmuggle = true;
                      return;
                    }
                    vSize = u64be(b, vPos + 8);
                    vHdrLen = 16;
                  } else if (vSize === 0) {
                    let allZero = true;
                    for (let z = vPos; z < vLim; z++) {
                      if (b[z] !== 0) {
                        allZero = false;
                        break;
                      }
                    }
                    if (allZero) break;
                    // ISO BMFF / FFmpeg mov_read_default: size === 0 extends to the end of vLim.
                    vSize = vLim - vPos;
                  }
                  if (vSize < vHdrLen) break;
                  // Match FFmpeg `mov_read_default`: clamp oversized child boxes to the enclosing
                  // sample-entry limit instead of breaking early so smuggled audio `esds`/containers
                  // inside a `VisualSampleEntry` cannot evade inspection.
                  if (vPos + vSize > vLim) vSize = vLim - vPos;
                  const vBodyStart = vPos + vHdrLen;
                  const vBodyEnd = vPos + vSize;
                  if (match4(b, vPos + 4, 0x65, 0x73, 0x64, 0x73)) {
                    if (!isPureVideoEsds(vBodyStart, vBodyEnd)) {
                      visualAudioSmuggle = true;
                      return;
                    }
                  } else if (
                    isRejectedDynamicMp4Fourcc(vPos + 4) ||
                    isForbiddenStsdNestedBoxFourcc(vPos + 4) ||
                    isDisallowedStsdHdlr(vPos + 4, vBodyStart, vBodyEnd, vInMetadata) ||
                    match4(b, vPos + 4, 0x64, 0x4f, 0x70, 0x73) || // dOps
                    match4(b, vPos + 4, 0x64, 0x66, 0x4c, 0x61) || // dfLa
                    match4(b, vPos + 4, 0x61, 0x6c, 0x61, 0x63) || // alac
                    match4(b, vPos + 4, 0x77, 0x61, 0x76, 0x65) || // wave
                    match4(b, vPos + 4, 0x64, 0x61, 0x63, 0x33) || // dac3
                    match4(b, vPos + 4, 0x64, 0x65, 0x63, 0x33) || // dec3
                    match4(b, vPos + 4, 0x67, 0x6c, 0x62, 0x6c) || // glbl
                    match4(b, vPos + 4, 0x70, 0x63, 0x6d, 0x43) || // pcmC
                    match4(b, vPos + 4, 0x73, 0x72, 0x61, 0x74) || // srat
                    match4(b, vPos + 4, 0x63, 0x68, 0x61, 0x6e) || // chan
                    match4(b, vPos + 4, 0x63, 0x68, 0x6e, 0x6c) // chnl
                  ) {
                    visualAudioSmuggle = true;
                    return;
                  } else if (isMp4ContainerFourcc(vPos + 4) || match4(b, vPos + 4, 0x74, 0x72, 0x61, 0x6b)) {
                    scanVisualChildren(vBodyStart, vBodyEnd, vDepth + 1, vInMetadata || isMp4MetadataContainerFourcc(vPos + 4));
                    if (visualAudioSmuggle) return;
                  } else if (isMetaFourcc(vPos + 4)) {
                    const mStart = metaChildStart(vBodyStart, vBodyEnd);
                    if (mStart < 0) {
                      visualAudioSmuggle = true;
                      return;
                    }
                    if (mStart <= vBodyEnd) {
                      scanVisualChildren(mStart, vBodyEnd, vDepth + 1, true);
                      if (visualAudioSmuggle) return;
                    }
                  }
                  vPos = vBodyEnd;
                }
              };
              scanVisualChildren(entryPos + 86, entryEnd, 0);
              if (visualAudioSmuggle) {
                track.hasAudioIndicators = true;
                track.visualAudioSmuggle = true;
                track.stsdInvalid = true;
                break;
              }
            }
            if (isSafeNonAudio) {
              // Legitimate subtitle/metadata/timecode/hint entry (e.g. tx3g/mebx/tmcd):
              // skip audio sample-entry offset checks, but keep hasUnknownFourcc for `soun` tracks.
              track.hasUnknownFourcc = true;
              entryPos = entryEnd;
              continue;
            }
            if (entrySize < 36 || entryPos + 36 > bodyEnd) {
              track.stsdInvalid = true;
              entryPos = entryEnd;
              continue;
            }
            track.hasUnsafeNonAudioEntry = true;
            const isMp4v = match4(b, entryPos + 4, 0x6d, 0x70, 0x34, 0x76); // mp4v
            const qtVer = u16be(b, entryPos + 16);
            let ch = u16be(b, entryPos + 24);
            let sr = u16be(b, entryPos + 32);
            let childStart = entryPos + 36;
            let qtPcmSpp = 1;
            let qtBitsPerChannel = 0;
            let qtBytesPerPacket = 0;
            if (qtVer === 1) {
              if (stsdVer === 1) {
                // ISO/IEC 14496-12 §12.2.3 AudioSampleEntryV1 (ISOBMFF `stsd` version 1):
                // FFmpeg `mov_parse_stsd_audio` reads child boxes directly at `entryPos + 36`
                // with no 16-byte QuickTime V1 extension when `c->isom` is set.
                // Fail closed when `stsdVer === 1` is combined with QuickTime (`qt  `) or missing `ftyp`.
                if (!isIsobmff) {
                  track.stsdInvalid = true;
                  track.stsdFramingInvalid = true;
                  entryPos = entryEnd;
                  continue;
                }
                childStart = entryPos + 36;
              } else {
                if (entryPos + 52 > entryEnd) {
                  track.stsdInvalid = true;
                  entryPos = entryEnd;
                  continue;
                }
                const v1Spp = u32be(b, entryPos + 36);
                const v1Bpp = u32be(b, entryPos + 40);
                const v1Bpf = u32be(b, entryPos + 44);
                if (v1Spp > 1) qtPcmSpp = v1Spp;
                const effChV1 = ch >= 1 && ch <= 32 ? ch : 1;
                qtBytesPerPacket = _MathMax(v1Bpf, v1Bpp * effChV1);
                childStart = entryPos + 52;
              }
            } else if (qtVer === 2) {
              if (stsdVer === 1) {
                // FFmpeg skips the 36-byte QuickTime V2 header when `c->isom && stsdVer >= 1`,
                // reading child boxes at +36 instead of +72; reject this non-standard combination fail-closed.
                track.stsdInvalid = true;
                track.stsdFramingInvalid = true;
                entryPos = entryEnd;
                continue;
              }
              if (entryPos + 72 > entryEnd) {
                track.stsdInvalid = true;
                entryPos = entryEnd;
                continue;
              }
              // QuickTime SoundSampleDescriptionV2: +36..39 is sizeOfStructOnly,
              // +40..47 is float64 audioSampleRate, +48..51 is uint32 numAudioChannels.
              const fSr = readF64Be(entryPos + 40);
              if (fSr !== 0 && (!_isFinite(fSr) || fSr < 1000 || fSr > 384000)) {
                track.stsdInvalid = true;
                entryPos = entryEnd;
                continue;
              }
              sr = fSr;
              ch = u32be(b, entryPos + 48);
              qtBitsPerChannel = u32be(b, entryPos + 56);
              qtBytesPerPacket = u32be(b, entryPos + 64);
              const v2FramesPerPkt = u32be(b, entryPos + 68);
              if (v2FramesPerPkt > 1) qtPcmSpp = v2FramesPerPkt;
              childStart = entryPos + 72;
            } else if (qtVer > 2) {
              track.stsdInvalid = true;
              entryPos = entryEnd;
              continue;
            }
            if (ch > 32) {
              track.stsdInvalid = true;
              entryPos = entryEnd;
              continue;
            }
            if (ch >= 1) track.channels = _MathMax(track.channels, ch);
            if (sr > 0) {
              if (sr < 1000 || sr > 384000) {
                track.stsdInvalid = true;
                entryPos = entryEnd;
                continue;
              }
            }

            let entryCodecSampleRate = 0;
            let codecHasExplicitCh = false;
            let layoutHasExplicitCh = false;
            let entryHasEsds = false;
            let entryIsStreamParsedMp3 = false;
            let entryHasAlacConfig = false;
            const scanStsdChildren = (from: number, lim: number, cDepth: number, cInMetadata = false): boolean => {
              if (cDepth > 8) return false;
              let cPos = from;
              while (cPos + 8 <= lim) {
                if (!chargeMp4Box(cInMetadata)) return false;
                let cSize = u32be(b, cPos);
                let cHdrLen = 8;
                if (cSize === 1) {
                  if (cPos + 16 > lim) return false;
                  cSize = u64be(b, cPos + 8);
                  cHdrLen = 16;
                } else if (cSize === 0) {
                  let allZero = true;
                  for (let z = cPos; z < lim; z++) {
                    if (b[z] !== 0) {
                      allZero = false;
                      break;
                    }
                  }
                  if (allZero) break;
                  return false;
                }
                if (cSize < cHdrLen || cPos + cSize > lim) return false;
                const cBodyStart = cPos + cHdrLen;
                const cBodyEnd = cPos + cSize;
                if (
                  isRejectedDynamicMp4Fourcc(cPos + 4) ||
                  isForbiddenStsdNestedBoxFourcc(cPos + 4) ||
                  isDisallowedStsdHdlr(cPos + 4, cBodyStart, cBodyEnd, cInMetadata) ||
                  match4(b, cPos + 4, 0x67, 0x6c, 0x62, 0x6c) || // glbl
                  match4(b, cPos + 4, 0x70, 0x63, 0x6d, 0x43) // pcmC
                ) {
                  return false;
                } else if (match4(b, cPos + 4, 0x73, 0x72, 0x61, 0x74)) {
                  // SamplingRateBox (srat, ISO 14496-12 §12.2.3.2): 4B version/flags + u32be sampling_rate.
                  // Only valid as a direct non-metadata child of AudioSampleEntry.
                  if (cInMetadata || cDepth > 0) return false;
                  if (cBodyStart + 8 > cBodyEnd) return false;
                  const srat = u32be(b, cBodyStart + 4);
                  if (srat < 1000 || srat > 384000) return false;
                  track.hasAudioIndicators = true;
                  entryCodecSampleRate = entryCodecSampleRate > 0 ? _MathMin(entryCodecSampleRate, srat) : srat;
                } else if (match4(b, cPos + 4, 0x63, 0x68, 0x61, 0x6e)) {
                  // QuickTime Channel Layout Box (`chan`): 4B FullBox + u32be tag + u32be bitmap + u32be numDescriptions.
                  if (cInMetadata) return false;
                  if (cBodyStart + 16 > cBodyEnd) return false;
                  const layoutTag = u32be(b, cBodyStart + 4);
                  const bitmap = u32be(b, cBodyStart + 8);
                  const numDesc = u32be(b, cBodyStart + 12);
                  let chanCh = 0;
                  if (layoutTag === 0) {
                    if (numDesc < 1 || numDesc > 32 || cBodyStart + 16 + numDesc * 20 > cBodyEnd) return false;
                    chanCh = numDesc;
                  } else if (layoutTag === 0x00010000) {
                    let bits = bitmap >>> 0;
                    while (bits !== 0) {
                      chanCh += bits & 1;
                      bits >>>= 1;
                    }
                    if (chanCh < 1 || chanCh > 32) return false;
                  } else {
                    chanCh = layoutTag & 0xffff;
                    if (chanCh > 32) return false;
                    if (chanCh === 0 && (numDesc !== 0 || bitmap !== 0)) return false;
                  }
                  if (chanCh >= 1) {
                    track.hasAudioIndicators = true;
                    track.channels = _MathMax(track.channels, chanCh);
                    layoutHasExplicitCh = true;
                  }
                } else if (match4(b, cPos + 4, 0x63, 0x68, 0x6e, 0x6c)) {
                  // ISO/IEC 14496-12 ChannelLayout Box (`chnl`): 4B FullBox (version 0) + u8 stream_structure.
                  if (cInMetadata) return false;
                  if (cBodyStart + 5 > cBodyEnd || b[cBodyStart] !== 0) return false;
                  const streamStruct = b[cBodyStart + 4];
                  if ((streamStruct & ~3) !== 0) return false;
                  let chnlPos = cBodyStart + 5;
                  let chnlCh = 0;
                  if ((streamStruct & 1) !== 0) {
                    if (chnlPos >= cBodyEnd) return false;
                    const definedLayout = b[chnlPos++];
                    if (definedLayout === 0) {
                      if (ch < 1 || ch > 32 || chnlPos + ch > cBodyEnd) return false;
                      chnlCh = ch;
                      chnlPos += ch;
                    } else {
                      if (chnlPos + 8 > cBodyEnd) return false;
                      chnlPos += 8;
                      // ISO/IEC 23091-3 Table 4 CICP channel layout counts (omitted channels not subtracted).
                      let mapped = 0;
                      switch (definedLayout) {
                        case 1: mapped = 1; break;
                        case 2: mapped = 2; break;
                        case 3: case 9: mapped = 3; break;
                        case 4: case 10: mapped = 4; break;
                        case 5: mapped = 5; break;
                        case 6: mapped = 6; break;
                        case 11: mapped = 7; break;
                        case 7: case 12: case 14: mapped = 8; break;
                        case 16: mapped = 10; break;
                        case 15: case 17: case 19: mapped = 12; break;
                        case 18: case 20: mapped = 14; break;
                        case 13: mapped = 24; break;
                      }
                      if (!mapped) return false;
                      chnlCh = mapped;
                    }
                  }
                  if ((streamStruct & 2) !== 0) {
                    if (chnlPos >= cBodyEnd) return false;
                    chnlCh += b[chnlPos++];
                  }
                  if (chnlCh > 32) return false;
                  if (chnlCh >= 1) {
                    track.hasAudioIndicators = true;
                    track.channels = _MathMax(track.channels, chnlCh);
                    layoutHasExplicitCh = true;
                  }
                } else if (match4(b, cPos + 4, 0x65, 0x73, 0x64, 0x73)) {
                  // Reject metadata-nested or foreign `esds` (only valid on mp4a/.mp3/mp4v) fail-closed.
                  if (cInMetadata || !(isMp4a || isMp3 || isMp4v)) return false;
                  if (!isMp4v) track.hasAudioIndicators = true;
                  // Reject duplicate `esds` boxes inside the same sample entry fail-closed so a
                  // decoy AAC `esds` cannot mask a second MP3/non-AAC `esds` (e.g. inside `sinf`).
                  if (entryHasEsds) return false;
                  entryHasEsds = true;
                  const esds = parseEsdsAudioConfig(b, cBodyStart, cBodyEnd);
                  if (!esds.ok) return false;
                  if (esds.isStreamParsedMp3) {
                    track.isStreamParsedMp3 = true;
                    entryIsStreamParsedMp3 = true;
                  }
                  if (esds.channels !== undefined) {
                    track.channels = _MathMax(track.channels, esds.channels);
                    codecHasExplicitCh = true;
                  }
                  if (esds.sampleRate !== undefined) {
                    entryCodecSampleRate = entryCodecSampleRate > 0 ? _MathMin(entryCodecSampleRate, esds.sampleRate) : esds.sampleRate;
                  }
                  if (esds.maxSamplesPerPacket !== undefined) {
                    track.maxSamplesPerPacket = _MathMax(track.maxSamplesPerPacket, esds.maxSamplesPerPacket);
                  }
                } else if (match4(b, cPos + 4, 0x64, 0x4f, 0x70, 0x73)) {
                  // Reject metadata-nested or foreign `dOps` (only valid on Opus) fail-closed.
                  if (cInMetadata || !isOpus) return false;
                  track.hasAudioIndicators = true;
                  // OpusSpecificBox (dOps): version (1B), OutputChannelCount (1B), PreSkip (2B), InputSampleRate (4B), ...
                  if (cBodyStart + 11 > cBodyEnd) return false;
                  const opCh = b[cBodyStart + 1];
                  if (opCh < 1 || opCh > 32) return false;
                  track.channels = _MathMax(track.channels, opCh);
                  codecHasExplicitCh = true;
                  entryCodecSampleRate = entryCodecSampleRate > 0 ? _MathMin(entryCodecSampleRate, 48000) : 48000;
                  track.maxSamplesPerPacket = _MathMax(track.maxSamplesPerPacket, 5760);
                } else if (match4(b, cPos + 4, 0x64, 0x66, 0x4c, 0x61)) {
                  // Reject metadata-nested or foreign `dfLa` (only valid on fLaC) fail-closed.
                  if (cInMetadata || !isFlac) return false;
                  track.hasAudioIndicators = true;
                  track.isFlac = true;
                  // FLACSpecificBox (dfLa): 4B FullBox header + 4B metadata header + 34B STREAMINFO.
                  if (cBodyStart + 42 > cBodyEnd) return false;
                  const si = cBodyStart + 8;
                  const maxBlock = u16be(b, si + 2);
                  const flSr = (b[si + 10] << 12) | (b[si + 11] << 4) | (b[si + 12] >> 4);
                  const flCh = ((b[si + 12] >> 1) & 0x07) + 1;
                  const flTotal = (b[si + 13] & 0x0f) * 4294967296 + u32be(b, si + 14);
                  if (flCh < 1 || flCh > 8 || flSr < 1000 || flSr > 384000) return false;
                  track.channels = _MathMax(track.channels, flCh);
                  codecHasExplicitCh = true;
                  entryCodecSampleRate = entryCodecSampleRate > 0 ? _MathMin(entryCodecSampleRate, flSr) : flSr;
                  track.maxSamplesPerPacket = _MathMax(track.maxSamplesPerPacket, maxBlock >= 16 ? maxBlock : 65536);
                  track.flacDeclaredSamples = _MathMax(track.flacDeclaredSamples, flTotal);
                } else if (match4(b, cPos + 4, 0x61, 0x6c, 0x61, 0x63)) {
                  // Reject metadata-nested or foreign `alac` config box (only valid on alac) fail-closed.
                  if (cInMetadata || !isAlac) return false;
                  track.hasAudioIndicators = true;
                  entryHasAlacConfig = true;
                  // ALACSpecificConfig (24B): u32be frameLength, u8 compatibleVersion, u8 bitDepth,
                  // u8 pb, u8 mb, u8 kb, u8 numChannels, u16be maxRun, u32be maxFrameBytes,
                  // u32be avgBitRate, u32be sampleRate.
                  // In MP4 this is a FullBox (4B version/flags + 24B config = 28B+ body).
                  // In QuickTime MOV (`wave` -> `alac`) it may be raw 24B or wrapped in a nested 12B `alac` header.
                  const bodyLen = cBodyEnd - cBodyStart;
                  let cfgOff = -1;
                  if (bodyLen >= 36 && match4(b, cBodyStart + 4, 0x61, 0x6c, 0x61, 0x63)) {
                    cfgOff = cBodyStart + 12;
                  } else if (bodyLen >= 28 && u32be(b, cBodyStart) === 0) {
                    cfgOff = cBodyStart + 4;
                  } else if (bodyLen === 24) {
                    cfgOff = cBodyStart;
                  } else {
                    return false;
                  }
                  if (cfgOff + 24 > cBodyEnd) return false;
                  const alacFrameLen = u32be(b, cfgOff);
                  const alacCh = b[cfgOff + 9];
                  const alacSr = u32be(b, cfgOff + 20);
                  if (alacFrameLen < 1 || alacCh < 1 || alacCh > 8 || alacSr < 1000 || alacSr > 384000) return false;
                  track.channels = _MathMax(track.channels, alacCh);
                  codecHasExplicitCh = true;
                  entryCodecSampleRate = entryCodecSampleRate > 0 ? _MathMin(entryCodecSampleRate, alacSr) : alacSr;
                  track.maxSamplesPerPacket = _MathMax(track.maxSamplesPerPacket, alacFrameLen);
                } else if (match4(b, cPos + 4, 0x77, 0x61, 0x76, 0x65)) {
                  track.hasAudioIndicators = true;
                  // QuickTime `wave` (siDecompressionParam) container wraps `esds` inside MOV v1/v2 audio entries.
                  if (!scanStsdChildren(cBodyStart, cBodyEnd, cDepth + 1, cInMetadata)) return false;
                } else if (isMp4ContainerFourcc(cPos + 4) || match4(b, cPos + 4, 0x74, 0x72, 0x61, 0x6b)) {
                  if (!scanStsdChildren(cBodyStart, cBodyEnd, cDepth + 1, cInMetadata || isMp4MetadataContainerFourcc(cPos + 4))) return false;
                } else if (isMetaFourcc(cPos + 4)) {
                  const mStart = metaChildStart(cBodyStart, cBodyEnd);
                  if (mStart < 0) return false;
                  if (mStart <= cBodyEnd && !scanStsdChildren(mStart, cBodyEnd, cDepth + 1, true)) return false;
                }
                cPos = cBodyEnd;
              }
              return true;
            };
            if (!scanStsdChildren(childStart, entryEnd, 0)) {
              track.stsdInvalid = true;
              entryPos = entryEnd;
              continue;
            }

            if (pcmBps > 0) {
              if (ch === 0 && !layoutHasExplicitCh) {
                track.stsdInvalid = true;
                entryPos = entryEnd;
                continue;
              }
              track.isPcm = true;
              track.hasNonStreamParsedCodec = true;
              const isLpcm = match4(b, entryPos + 4, 0x6c, 0x70, 0x63, 0x6d); // lpcm
              let effBps = pcmBps;
              if (isLpcm && qtVer === 2 && qtBitsPerChannel > 0) {
                if (qtBitsPerChannel > 64) {
                  track.stsdInvalid = true;
                  entryPos = entryEnd;
                  continue;
                }
                effBps = _MathMin(8, _MathMax(1, _MathFloor(qtBitsPerChannel / 8)));
              }
              track.pcmBytesPerSample =
                track.pcmBytesPerSample > 0 ? _MathMin(track.pcmBytesPerSample, effBps) : effBps;
              let effSpp = qtPcmSpp;
              if ((qtVer === 1 || qtVer === 2) && qtBytesPerPacket > 0) {
                const effCh = ch >= 1 && ch <= 32 ? ch : _MathMax(1, track.channels);
                effSpp = _MathMax(effSpp, _MathCeil(qtBytesPerPacket / _MathMax(1, effCh * effBps)));
              }
              track.maxSamplesPerPacket = _MathMax(track.maxSamplesPerPacket, effSpp);
            } else if (isMp4a) {
              if (!entryHasEsds) {
                track.isStreamParsedMp3 = true;
                track.isBareMp4a = true;
              } else if (!entryIsStreamParsedMp3) {
                track.hasNonStreamParsedCodec = true;
                track.isAac = true;
              }
              track.maxSamplesPerPacket = _MathMax(track.maxSamplesPerPacket, 1024);
              if (!codecHasExplicitCh) {
                track.channels = _MathMax(track.channels, 8);
                track.maxSamplesPerPacket = _MathMax(track.maxSamplesPerPacket, 2048);
                entryCodecSampleRate = entryCodecSampleRate > 0 ? _MathMin(entryCodecSampleRate, 8000) : 8000;
              }
            } else if (isOpus) {
              track.hasNonStreamParsedCodec = true;
              track.maxSamplesPerPacket = _MathMax(track.maxSamplesPerPacket, 5760);
              entryCodecSampleRate = entryCodecSampleRate > 0 ? _MathMin(entryCodecSampleRate, 48000) : 48000;
              if (!codecHasExplicitCh) track.channels = _MathMax(track.channels, 8);
            } else if (isFlac) {
              track.isFlac = true;
              track.hasNonStreamParsedCodec = true;
              if (!codecHasExplicitCh) {
                track.channels = _MathMax(track.channels, 8);
                track.maxSamplesPerPacket = _MathMax(track.maxSamplesPerPacket, 65535);
                entryCodecSampleRate = entryCodecSampleRate > 0 ? _MathMin(entryCodecSampleRate, 8000) : 8000;
              }
            } else if (isAlac) {
              track.hasNonStreamParsedCodec = true;
              if (!entryHasAlacConfig) {
                track.stsdInvalid = true;
                entryPos = entryEnd;
                continue;
              }
              track.maxSamplesPerPacket = _MathMax(track.maxSamplesPerPacket, 4096);
              if (!codecHasExplicitCh) {
                track.channels = _MathMax(track.channels, 8);
                entryCodecSampleRate = entryCodecSampleRate > 0 ? _MathMin(entryCodecSampleRate, 8000) : 8000;
              }
            } else if (isAc3) {
              track.isStreamParsedAc3 = true;
              track.maxSamplesPerPacket = _MathMax(track.maxSamplesPerPacket, 1536);
              if (!codecHasExplicitCh) {
                track.channels = _MathMax(track.channels, 8);
                entryCodecSampleRate = entryCodecSampleRate > 0 ? _MathMin(entryCodecSampleRate, 8000) : 8000;
              }
            } else if (isMp3) {
              track.isStreamParsedMp3 = true;
              track.maxSamplesPerPacket = _MathMax(track.maxSamplesPerPacket, 1152);
              if (!codecHasExplicitCh) {
                // `.mp3` sample entries without `esds` (or with forged stsd sampleRate) can carry
                // MPEG-1/2/2.5 frames at down to 8 kHz stereo; bound conservatively against resampling OOM.
                track.channels = _MathMax(track.channels, 2);
                entryCodecSampleRate = entryCodecSampleRate > 0 ? _MathMin(entryCodecSampleRate, 8000) : 8000;
                track.maxSamplesPerPacket = _MathMax(track.maxSamplesPerPacket, 2304);
              }
            } else {
              track.hasUnknownFourcc = true;
              track.maxSamplesPerPacket = _MathMax(track.maxSamplesPerPacket, 4096);
              if (!codecHasExplicitCh) {
                track.channels = _MathMax(track.channels, 8);
                entryCodecSampleRate = entryCodecSampleRate > 0 ? _MathMin(entryCodecSampleRate, 8000) : 8000;
              }
            }
            // Compute each stsd entry's own effective sample rate conservatively (taking the
            // minimum when both header `sr` and codec/`srat` rates are present so a higher child
            // rate cannot raise a lower AudioSampleEntry rate) before taking the track-wide minimum.
            const entryEffectiveSr =
              sr >= 1000 && entryCodecSampleRate >= 1000
                ? _MathMin(sr, entryCodecSampleRate)
                : entryCodecSampleRate >= 1000
                  ? entryCodecSampleRate
                  : sr >= 1000
                    ? sr
                    : 0;
            if (entryEffectiveSr >= 1000) {
              track.effectiveSampleRate =
                track.effectiveSampleRate > 0 ? _MathMin(track.effectiveSampleRate, entryEffectiveSr) : entryEffectiveSr;
            } else {
              track.hasEntryWithoutSampleRate = true;
            }
            entryPos = entryEnd;
          }
          if (rawCount > MAX_STSD_ENTRIES && entryPos + 8 <= bodyEnd) {
            track.uninspectedStsdOverflow = true;
          }
        }
      } else if (track && match4(b, pos + 4, 0x73, 0x74, 0x74, 0x73) && bodyStart + 8 <= bodyEnd) {
        const count = u32be(b, bodyStart + 4);
        if (count > 250_000 || bodyStart + 8 + count * 8 > bodyEnd) return false;
        let ticks = 0;
        let packets = 0;
        for (let i = 0; i < count; i++) {
          const off = bodyStart + 8 + i * 8;
          const sc = u32be(b, off);
          const sd = u32be(b, off + 4);
          packets += sc;
          ticks += sc * sd;
        }
        track.sttsPackets += packets;
        track.sttsTicks += ticks;
      } else if (track && match4(b, pos + 4, 0x73, 0x74, 0x73, 0x7a) && bodyStart + 12 <= bodyEnd) {
        const fixedSize = u32be(b, bodyStart + 4);
        const count = u32be(b, bodyStart + 8);
        track.stszCountBoxes++;
        track.stszPackets = _MathMax(track.stszPackets, count);
        if (fixedSize > 0 || count === 0) {
          track.hasFixedOrEmptyStsz = true;
        }
        if (fixedSize > 0) {
          track.maxStszFixedSize = _MathMax(track.maxStszFixedSize, fixedSize);
          track.stszBytes = _MathMax(track.stszBytes, fixedSize * count);
          track.stszMaxSampleBytes = _MathMax(track.stszMaxSampleBytes, fixedSize);
          if (track.stszCountBoxes === 1) {
            track.stszFixedSize = fixedSize;
            track.stszEntryCount = count;
          }
        } else {
          if (count > 250_000 || bodyStart + 12 + count * 4 > bodyEnd) return false;
          const sizes = track.stszCountBoxes === 1 ? new _Uint32Array(count) : null;
          let sum = 0;
          let maxSz = 0;
          for (let i = 0; i < count; i++) {
            const sz = u32be(b, bodyStart + 12 + i * 4);
            sum += sz;
            if (sz > maxSz) maxSz = sz;
            if (sizes) sizes[i] = sz;
          }
          track.stszBytes = _MathMax(track.stszBytes, sum);
          track.stszMaxSampleBytes = _MathMax(track.stszMaxSampleBytes, maxSz);
          if (sizes) {
            track.stszEntryCount = count;
            track.stszEntrySizes = sizes;
          }
        }
      } else if (track && match4(b, pos + 4, 0x73, 0x74, 0x7a, 0x32) && bodyStart + 12 <= bodyEnd) {
        const fieldSize = b[bodyStart + 7];
        const count = u32be(b, bodyStart + 8);
        if ((fieldSize !== 4 && fieldSize !== 8 && fieldSize !== 16) || count > 250_000) return false;
        const payloadBytes = fieldSize === 4 ? _MathCeil(count / 2) : fieldSize === 8 ? count : count * 2;
        if (bodyStart + 12 + payloadBytes > bodyEnd) return false;
        track.stszCountBoxes++;
        if (count === 0) track.hasFixedOrEmptyStsz = true;
        const sizes = track.stszCountBoxes === 1 ? new _Uint32Array(count) : null;
        let sum = 0;
        let maxSz = 0;
        if (fieldSize === 4) {
          for (let i = 0; i < count; i++) {
            const byte = b[bodyStart + 12 + (i >> 1)];
            const sz = (i & 1) === 0 ? (byte >> 4) & 0x0f : byte & 0x0f;
            sum += sz;
            if (sz > maxSz) maxSz = sz;
            if (sizes) sizes[i] = sz;
          }
        } else if (fieldSize === 8) {
          for (let i = 0; i < count; i++) {
            const sz = b[bodyStart + 12 + i];
            sum += sz;
            if (sz > maxSz) maxSz = sz;
            if (sizes) sizes[i] = sz;
          }
        } else {
          for (let i = 0; i < count; i++) {
            const sz = u16be(b, bodyStart + 12 + i * 2);
            sum += sz;
            if (sz > maxSz) maxSz = sz;
            if (sizes) sizes[i] = sz;
          }
        }
        track.stszPackets = _MathMax(track.stszPackets, count);
        track.stszBytes = _MathMax(track.stszBytes, sum);
        track.stszMaxSampleBytes = _MathMax(track.stszMaxSampleBytes, maxSz);
        if (sizes) {
          track.stszEntryCount = count;
          track.stszEntrySizes = sizes;
        }
      } else if (track && match4(b, pos + 4, 0x73, 0x74, 0x73, 0x63) && bodyStart + 8 <= bodyEnd) {
        // Sample-to-Chunk Box (stsc): 4B version/flags + 4B entry_count + 12B * entry_count
        const count = u32be(b, bodyStart + 4);
        if (count > 250_000 || bodyStart + 8 + count * 12 > bodyEnd) {
          track.chunkTableInvalid = true;
        } else if (track.stscRuns !== null) {
          track.chunkTableInvalid = true;
        } else {
          const runs: Array<{ firstChunk: number; samplesPerChunk: number }> = [];
          for (let i = 0; i < count; i++) {
            const off = bodyStart + 8 + i * 12;
            const spc = u32be(b, off + 4);
            setArrElem(runs, i, { firstChunk: u32be(b, off), samplesPerChunk: spc });
            if (spc > track.maxStscSamplesPerChunk) track.maxStscSamplesPerChunk = spc;
          }
          track.stscRuns = runs;
        }
      } else if (track && match4(b, pos + 4, 0x73, 0x74, 0x63, 0x6f) && bodyStart + 8 <= bodyEnd) {
        // Chunk Offset Box (stco): 4B version/flags + 4B entry_count + 4B * entry_count
        const count = u32be(b, bodyStart + 4);
        if (count > 250_000 || bodyStart + 8 + count * 4 > bodyEnd) {
          track.chunkTableInvalid = true;
        } else if (track.chunkOffsets !== null) {
          track.chunkTableInvalid = true;
        } else {
          const offsets: number[] = [];
          for (let i = 0; i < count; i++) setArrElem(offsets, i, u32be(b, bodyStart + 8 + i * 4));
          track.chunkOffsets = offsets;
        }
      } else if (track && match4(b, pos + 4, 0x63, 0x6f, 0x36, 0x34) && bodyStart + 8 <= bodyEnd) {
        // 64-bit Chunk Offset Box (co64): 4B version/flags + 4B entry_count + 8B * entry_count
        const count = u32be(b, bodyStart + 4);
        if (count > 250_000 || bodyStart + 8 + count * 8 > bodyEnd) {
          track.chunkTableInvalid = true;
        } else if (track.chunkOffsets !== null) {
          track.chunkTableInvalid = true;
        } else {
          const offsets: number[] = [];
          for (let i = 0; i < count; i++) setArrElem(offsets, i, u64be(b, bodyStart + 8 + i * 8));
          track.chunkOffsets = offsets;
        }
      } else if (track && match4(b, pos + 4, 0x65, 0x6c, 0x73, 0x74) && bodyStart + 8 <= bodyEnd) {
        const ver = b[bodyStart];
        if (ver > 1) return false;
        const count = u32be(b, bodyStart + 4);
        const stride = ver === 1 ? 20 : 12;
        if (count > 65536 || track.elstTotalEntries + count > 65536 || bodyStart + 8 + count * stride > bodyEnd) return false;
        track.elstTotalEntries += count;
        let ticks = 0;
        for (let i = 0; i < count; i++) {
          const off = bodyStart + 8 + i * stride;
          ticks += ver === 1 ? u64be(b, off) : u32be(b, off);
          // Count every non-empty edit (media_time != -1). In FFmpeg mov_fix_index, each non-empty
          // edit entry replays at least one full audio packet/chunk regardless of how small
          // segment_duration is.
          const isEmptyEdit =
            ver === 1
              ? u32be(b, off + 8) === 0xffffffff && u32be(b, off + 12) === 0xffffffff
              : u32be(b, off + 4) === 0xffffffff;
          if (!isEmptyEdit) {
            track.elstNonEmptyEntries++;
          }
        }
        track.elstTicks += ticks;
      }
      pos = bodyEnd;
    }
    return true;
  };

  if (!walkBoxes(0, b.length, 0, null)) {
    return { ok: false, reason: `decoded MP4 audio exceeds maximum audio sample budget (${maxSamples} samples)` };
  }
  if (tracks.length === 0) return { ok: false, reason: "MP4 container has no valid audio track" };
  let nonFlacTotal = 0;
  let flacMetaTotal = 0;
  let hasFlacTrack = false;
  let minFlacSr = 0;
  let totalStreamScannedBytes = 0;
  for (let i = 0; i < tracks.length; i++) {
    const curTrack = tracks[i];
    if (curTrack.stsdOverflow) {
      return { ok: false, reason: "MP4 audio track exceeds maximum sample description entries" };
    }
    if (curTrack.stsdInvalid) {
      return { ok: false, reason: "MP4 audio track has invalid sample description box" };
    }
    if (curTrack.hasUnknownFourcc) {
      return { ok: false, reason: "MP4 audio track uses an unsupported codec entry" };
    }
    if (curTrack.elstTicks > 0 && mvhdTimescale <= 0) {
      return { ok: false, reason: "MP4 edit list missing movie timescale" };
    }
    if (
      (curTrack.effectiveSampleRate === 0 || curTrack.hasEntryWithoutSampleRate) &&
      curTrack.mdhdTimescale > 0 &&
      curTrack.mdhdTimescale < 1000
    ) {
      return { ok: false, reason: "MP4 audio track has unsupported sample rate" };
    }
    let sr = curTrack.effectiveSampleRate >= 1000 ? curTrack.effectiveSampleRate : 0;
    if ((sr === 0 || curTrack.hasEntryWithoutSampleRate) && curTrack.mdhdTimescale >= 1000) {
      sr = sr > 0 ? _MathMin(sr, curTrack.mdhdTimescale) : curTrack.mdhdTimescale;
    }
    if (sr === 0) sr = targetSampleRate;
    const scale = resampleScale(sr, targetSampleRate);
    const outRate = _MathMax(sr, targetSampleRate);
    let sec = 0;
    if (curTrack.mdhdTimescale > 0) {
      sec = _MathMax(sec, curTrack.mdhdDuration / curTrack.mdhdTimescale, curTrack.sttsTicks / curTrack.mdhdTimescale);
    }
    if (mvhdTimescale > 0) {
      sec = _MathMax(sec, curTrack.elstTicks / mvhdTimescale);
      if (sec === 0) sec = mvhdDuration / mvhdTimescale;
    }
    // In FFmpeg's `mov` demuxer (`mov_build_index`), whenever `sc->sample_sizes` is NULL
    // (uncompressed PCM tracks, or ANY compressed audio track with `stsz.sample_size > 0`,
    // `stsz.sample_count === 0`, or an omitted `stsz` box), FFmpeg iterates every chunk in
    // `stco`/`co64` and reads `stsc.samples_per_chunk * sample_size` bytes per chunk,
    // ignoring `stsz.sample_count` and `stts`. Compute `totalStscSamples` across `stsc × stco`
    // for all audio tracks so fixed-size or omitted `stsz` cannot under-bill or skip scans.
    const hasChunks = curTrack.chunkOffsets !== null && curTrack.chunkOffsets.length > 0;
    const usesChunkMode =
      curTrack.stszCountBoxes === 0 ||
      curTrack.stszFixedSize > 0 ||
      curTrack.stszEntryCount === 0 ||
      curTrack.hasFixedOrEmptyStsz;
    let totalStscSamples = 0;
    if (curTrack.isPcm || (usesChunkMode && (hasChunks || curTrack.chunkTableInvalid))) {
      if (curTrack.chunkTableInvalid) {
        return { ok: false, reason: curTrack.isPcm ? "MP4 PCM track has invalid chunk table" : "MP4 audio track has invalid chunk table" };
      }
      if (hasChunks) {
        const runs = curTrack.stscRuns;
        const chunkCount = curTrack.chunkOffsets!.length;
        if (!runs || runs.length === 0 || runs[0].firstChunk !== 1) {
          return { ok: false, reason: curTrack.isPcm ? "MP4 PCM track has invalid stsc chunk mapping" : "MP4 audio track has invalid stsc chunk mapping" };
        }
        for (let r = 0; r < runs.length; r++) {
          const fc = runs[r].firstChunk;
          if (fc < 1 || (r > 0 && fc <= runs[r - 1].firstChunk)) {
            return { ok: false, reason: curTrack.isPcm ? "MP4 PCM track has non-monotonic stsc chunk mapping" : "MP4 audio track has non-monotonic stsc chunk mapping" };
          }
          if (fc > chunkCount) break;
          if (!curTrack.isPcm && runs[r].samplesPerChunk <= 0) {
            return { ok: false, reason: "MP4 audio track has invalid stsc samples-per-chunk" };
          }
          const nextFc = r + 1 < runs.length ? _MathMin(runs[r + 1].firstChunk, chunkCount + 1) : chunkCount + 1;
          const runChunks = nextFc - fc;
          if (runChunks > 0) {
            totalStscSamples += runChunks * runs[r].samplesPerChunk;
            if (!_isFinite(totalStscSamples) || totalStscSamples > maxSamples) {
              return { ok: false, reason: `decoded MP4 audio exceeds maximum audio sample budget (${maxSamples} samples)` };
            }
          }
        }
      }
    }
    if (!curTrack.isPcm && hasChunks) {
      if (curTrack.stszCountBoxes === 0 || (curTrack.maxStszFixedSize === 0 && curTrack.stszEntryCount === 0)) {
        return { ok: false, reason: "MP4 audio track missing sample size table for chunks" };
      }
      if (curTrack.stszCountBoxes > 1 && curTrack.hasFixedOrEmptyStsz) {
        return { ok: false, reason: "MP4 audio track has ambiguous multiple sample size tables" };
      }
    }
    const effectiveStszEntryCount =
      usesChunkMode && totalStscSamples > 0
        ? _MathMax(curTrack.stszEntryCount, totalStscSamples)
        : curTrack.stszEntryCount;
    const effectiveStszPackets = _MathMax(curTrack.stszPackets, effectiveStszEntryCount);
    const effectiveFixedSize = curTrack.stszFixedSize > 0 ? curTrack.stszFixedSize : curTrack.maxStszFixedSize;
    const effectiveStszBytes =
      effectiveFixedSize > 0 && effectiveStszEntryCount > 0
        ? _MathMax(curTrack.stszBytes, effectiveStszEntryCount * effectiveFixedSize)
        : curTrack.stszBytes;
    if (!_isFinite(effectiveStszBytes)) {
      return { ok: false, reason: `decoded MP4 audio exceeds maximum audio sample budget (${maxSamples} samples)` };
    }
    const fromDuration = _MathCeil(sec * outRate * curTrack.channels);
    const packetCount = _MathMax(curTrack.sttsPackets, effectiveStszPackets);
    // With zero-delta `stts` entries (`sample_delta === 0`), all packets share `pts = 0` so each
    // non-empty `elst` edit entry can replay the entire packet list (`packetCount * elstNonEmptyEntries`).
    const effectivePackets =
      curTrack.elstNonEmptyEntries > 1
        ? _MathMax(packetCount * curTrack.elstNonEmptyEntries, curTrack.elstNonEmptyEntries)
        : packetCount;
    const spp = curTrack.maxSamplesPerPacket > 0 ? curTrack.maxSamplesPerPacket : 1024;
    const fromPackets = _MathCeil(effectivePackets * spp * curTrack.channels * scale);
    const fromFlac = _MathCeil(curTrack.flacDeclaredSamples * curTrack.channels * scale);
    const fromPcmBytes =
      curTrack.isPcm && effectiveStszBytes > 0
        ? _MathCeil((effectiveStszBytes / _MathMax(1, curTrack.pcmBytesPerSample)) * scale)
        : 0;
    const fromPcmChunks =
      curTrack.isPcm && totalStscSamples > 0
        ? _MathCeil(totalStscSamples * spp * curTrack.channels * scale)
        : 0;
    // When multiple non-empty `elst` entries exist on a PCM track, FFmpeg `mov_fix_index` can replay
    // either whole chunks or (with zero-delta `stts`) the entire PCM track per edit entry.
    const fromElstPcm =
      curTrack.isPcm && curTrack.elstNonEmptyEntries > 1
        ? _MathMax(
            _MathMax(fromPcmBytes, fromPcmChunks) * curTrack.elstNonEmptyEntries,
            _MathCeil(curTrack.elstNonEmptyEntries * _MathMax(1024, curTrack.maxStscSamplesPerChunk) * curTrack.channels * scale),
          )
        : 0;
    const canStreamScanOverride =
      (curTrack.isStreamParsedAc3 || curTrack.isStreamParsedMp3) &&
      !curTrack.hasNonStreamParsedCodec &&
      !curTrack.isBareMp4a &&
      !(curTrack.isStreamParsedAc3 && curTrack.isStreamParsedMp3);
    if (!canStreamScanOverride) {
      const preScanTrackSamples = _MathMax(
        fromDuration,
        fromPackets,
        fromFlac,
        fromPcmBytes,
        fromPcmChunks,
        fromElstPcm,
      );
      if (
        !_isFinite(preScanTrackSamples) ||
        preScanTrackSamples > maxSamples ||
        nonFlacTotal + flacMetaTotal + preScanTrackSamples > maxSamples
      ) {
        return { ok: false, reason: `decoded MP4 audio exceeds maximum audio sample budget (${maxSamples} samples)` };
      }
    }
    // Check `mp4a` AAC tracks for in-band ADTS headers (which cause FFmpeg's AAC decoder to
    // override `esds` sample_rate/channels mid-stream) and account for multi-frame concatenated
    // raw_data_block payloads packed inside a single `stsz` sample (minimum 4 bytes/block).
    const aacHasChunkTable =
      curTrack.chunkOffsets !== null || curTrack.stscRuns !== null || curTrack.chunkTableInvalid;
    let aacChunksVerified = false;
    let hasOpaqueAacSample = false;
    if (curTrack.isAac && effectiveStszBytes > 0 && aacHasChunkTable) {
      const offsets = curTrack.chunkOffsets;
      const runs = curTrack.stscRuns;
      const sizes = curTrack.stszEntrySizes;
      const fixed = curTrack.stszFixedSize;
      if (
        !curTrack.chunkTableInvalid &&
        curTrack.stszCountBoxes === 1 &&
        offsets &&
        runs &&
        offsets.length > 0 &&
        runs.length > 0 &&
        runs[0].firstChunk === 1 &&
        effectiveStszEntryCount > 0 &&
        effectiveStszEntryCount <= 250_000 &&
        (fixed > 0 || (sizes !== null && sizes.length >= effectiveStszEntryCount))
      ) {
        let runIdx = 0;
        let sampleIdx = 0;
        let scannedAacBytes = 0;
        let allSamplesChecked = true;
        for (let r = 0; r < runs.length; r++) {
          if (runs[r].samplesPerChunk <= 0 || (r > 0 && runs[r].firstChunk <= runs[r - 1].firstChunk)) {
            allSamplesChecked = false;
            break;
          }
        }
        for (let ci = 0; allSamplesChecked && ci < offsets.length && sampleIdx < effectiveStszEntryCount; ci++) {
          const chunkNum = ci + 1;
          while (runIdx + 1 < runs.length && chunkNum >= runs[runIdx + 1].firstChunk) runIdx++;
          const n = _MathMin(runs[runIdx].samplesPerChunk, effectiveStszEntryCount - sampleIdx);
          let sPos = offsets[ci];
          for (let k = 0; k < n; k++) {
            const sLen = fixed > 0 ? fixed : sizes![sampleIdx];
            sampleIdx++;
            if (!_isFinite(sPos) || sPos < 0 || sLen < 0 || sPos + sLen > b.length) {
              allSamplesChecked = false;
              break;
            }
            if (scannedAacBytes + sLen > b.length || totalStreamScannedBytes + sLen > b.length) {
              allSamplesChecked = false;
              break;
            }
            // Reject in-band AAC ID_PCE elements (which dynamically reconfigure output layout up to 32-51 channels).
            if (sLen > 0) {
              const pceStatus = inspectAacInBandPce(b, sPos, sPos + sLen);
              if (pceStatus === "pce") {
                return { ok: false, reason: "MP4 AAC track contains disallowed in-band PCE element" };
              }
              if (pceStatus === "opaque") hasOpaqueAacSample = true;
            }
            // Raw AAC `raw_data_block` starts with a 3-bit syntactic element ID (0..6; 7=ID_END),
            // never with an ADTS syncword `0xFF 0xF0..0xFF`. Reject samples starting with ADTS
            // or containing a chained/sample-aligned in-band ADTS header that overrides `esds`.
            if (sLen >= 7 && b[sPos] === 0xff && (b[sPos + 1] & 0xf6) === 0xf0 && parseAdtsFrameHeader(b, sPos) !== null) {
              return { ok: false, reason: "MP4 AAC track contains disallowed in-band ADTS framing" };
            }
            if (sLen >= 18) {
              const sEnd = sPos + sLen;
              for (let p = sPos + 1; p + 7 <= sEnd; p++) {
                if (b[p] !== 0xff || (b[p + 1] & 0xf6) !== 0xf0) continue;
                const h1 = parseAdtsFrameHeader(b, p);
                if (!h1 || h1.frameSize < 11) continue;
                const nextP = p + h1.frameSize;
                if (nextP > sEnd) continue;
                if (nextP === sEnd) {
                  return { ok: false, reason: "MP4 AAC track contains disallowed in-band ADTS framing" };
                }
                const h2 = nextP + 7 <= sEnd ? parseAdtsFrameHeader(b, nextP) : null;
                if (h2 && h2.headerKey === h1.headerKey) {
                  return { ok: false, reason: "MP4 AAC track contains disallowed in-band ADTS framing" };
                }
              }
            }
            scannedAacBytes += sLen;
            totalStreamScannedBytes += sLen;
            sPos += sLen;
          }
        }
        aacChunksVerified = allSamplesChecked && sampleIdx === effectiveStszEntryCount && scannedAacBytes === effectiveStszBytes;
      }
    }
    // Enforce byte-density multi-frame AAC bounds whenever the track carries decodable chunk
    // mappings (`stco`/`co64`/`stsc`, which FFmpeg requires to read any sample bytes) or an
    // oversized single `stsz` sample exceeding the ISO 14496-3 768 B/ch AAC bit-reservoir ceiling.
    // Whenever ANY sample is opaque (may embed an in-band ID_PCE after non-zero spectral data),
    // bill the full multi-block byte-density bound at `MAX_AAC_PCE_CHANNELS` unconditionally,
    // because subsequent `<= 768 B/ch` packets can still pack ~192 concatenated 4-byte blocks each.
    const aacOversizedSample = curTrack.stszMaxSampleBytes > 768 * _MathMax(1, curTrack.channels);
    const aacRawChannels = hasOpaqueAacSample
      ? _MathMax(MAX_AAC_PCE_CHANNELS, curTrack.channels)
      : curTrack.channels;
    const fromAacRawBytes =
      curTrack.isAac && effectiveStszBytes > 0 && (aacHasChunkTable || aacOversizedSample)
        ? _MathCeil(_MathFloor(effectiveStszBytes / 4) * spp * aacRawChannels * scale)
        : 0;
    // When any sample contains non-zero Huffman spectral data that could precede an in-band ID_PCE,
    // bound per-packet output against worst-case PCE channel expansion.
    const fromAacOpaquePackets =
      curTrack.isAac && hasOpaqueAacSample && effectiveStszEntryCount > 0
        ? _MathCeil(effectiveStszEntryCount * spp * _MathMax(MAX_AAC_PCE_CHANNELS, curTrack.channels) * scale)
        : 0;
    // When chunk sample bytes were declared but could not be exhaustively inspected for in-band
    // ADTS or ID_PCE (invalid, truncated, or aliased chunk table), bound against worst-case override.
    const fromAacUnverified =
      curTrack.isAac && effectiveStszBytes > 0 && aacHasChunkTable && !aacChunksVerified
        ? _MathCeil(_MathFloor(effectiveStszBytes / 4) * 2048 * _MathMax(MAX_AAC_PCE_CHANNELS, curTrack.channels) * resampleScale(7350, targetSampleRate))
        : 0;
    const fromAacBytes = _MathMax(fromAacRawBytes, fromAacOpaquePackets, fromAacUnverified);
    const fromElstAac =
      curTrack.elstNonEmptyEntries > 1 && fromAacBytes > 0
        ? fromAacBytes * curTrack.elstNonEmptyEntries
        : 0;
    // Stream-parsed MP4 codecs (MPEG-1/2/2.5 audio via ESDS 0x69/0x6b or `.mp3`, bare `mp4a`
    // without `esds`, and `ac-3`/`ec-3`) split a single oversized `stsz` sample into many
    // concatenated frames inside FFmpeg's `mov` demuxer (`AVSTREAM_PARSE_FULL`).
    // Use the fast worst-case byte-rate bound when it fits the budget; when it exceeds the
    // budget (such as ordinary 128+ kbps MP3 or AC-3/E-AC-3 files), resolve the track's own
    // chunk byte ranges from `stco`/`co64` + `stsc` + `stsz`/`stz2` and scan ONLY those bytes
    // so unrelated `mdat` decoys or `free`-box redirections cannot forge verification.
    const remainingBudget = _MathMax(0, maxSamples - nonFlacTotal - flacMetaTotal);
    let fromStreamBytes = 0;
    let streamScanVerified = false;
    let streamVerifiedChannels = curTrack.channels;
    if (effectiveStszBytes > 0 && (curTrack.isStreamParsedAc3 || curTrack.isStreamParsedMp3)) {
      const worstAc3 = curTrack.isStreamParsedAc3
        ? _MathCeil((effectiveStszBytes / 80) * outRate * _MathMax(8, curTrack.channels))
        : 0;
      const worstMp3 = curTrack.isStreamParsedMp3
        ? _MathCeil((effectiveStszBytes / 950) * outRate * _MathMax(2, curTrack.channels))
        : 0;
      // Bare `mp4a` (no `esds`) can also carry silent 7.35/8 kHz AAC/ADTS frames (~4 bytes/block) with ID_PCE.
      const worstBareAac = curTrack.isBareMp4a
        ? _MathCeil(_MathFloor(effectiveStszBytes / 4) * 2048 * _MathMax(MAX_AAC_PCE_CHANNELS, curTrack.channels) * resampleScale(7350, targetSampleRate))
        : 0;
      const worstFast = _MathMax(worstAc3, worstMp3, worstBareAac);
      if (worstFast <= remainingBudget && fromPackets <= remainingBudget) {
        fromStreamBytes = worstFast;
      } else {
        const exclusiveStreamCodec =
          !curTrack.hasNonStreamParsedCodec &&
          !curTrack.isBareMp4a &&
          !(curTrack.isStreamParsedAc3 && curTrack.isStreamParsedMp3);
        const trackRanges =
          !exclusiveStreamCodec || totalStreamScannedBytes + effectiveStszBytes > b.length
            ? null
            : resolveTrackChunkRanges(curTrack, b.length, effectiveStszEntryCount, effectiveStszBytes);
        if (!trackRanges) {
          fromStreamBytes = worstFast;
        } else {
          totalStreamScannedBytes += effectiveStszBytes;
          const scanned = curTrack.isStreamParsedAc3
            ? scanAc3FramesInRanges(b, trackRanges, remainingBudget, targetSampleRate)
            : scanMp3FramesInRanges(b, trackRanges, remainingBudget, targetSampleRate);
          if (!scanned.ok) return scanned;
          const unaccounted = _MathMax(0, effectiveStszBytes - scanned.parsedBytes);
          const fallbackPerByte = curTrack.isStreamParsedAc3
            ? (outRate * _MathMax(8, curTrack.channels)) / 80
            : curTrack.isBareMp4a
              ? (2048 * _MathMax(MAX_AAC_PCE_CHANNELS, curTrack.channels) * resampleScale(7350, targetSampleRate)) / 4
              : (outRate * _MathMax(2, curTrack.channels)) / 950;
          fromStreamBytes = scanned.samples + (unaccounted > 0 ? _MathCeil(unaccounted * fallbackPerByte) : 0);
          // Only trust the scanned frame sum over conservative floors when 100% of this track's
          // own chunk-table bytes were accounted for by verified codec frames.
          streamScanVerified = scanned.parsedBytes === effectiveStszBytes && unaccounted === 0;
          if (streamScanVerified && scanned.maxChannels > 0) streamVerifiedChannels = scanned.maxChannels;
        }
      }
    }
    const verifiedDuration = streamScanVerified ? _MathCeil(sec * outRate * streamVerifiedChannels) : fromDuration;
    const verifiedElstPackets =
      curTrack.elstNonEmptyEntries > 1 ? _MathCeil(curTrack.elstNonEmptyEntries * spp * streamVerifiedChannels * scale) : 0;
    const fromElstStream =
      curTrack.elstNonEmptyEntries > 1 && fromStreamBytes > 0
        ? fromStreamBytes * curTrack.elstNonEmptyEntries
        : 0;
    const trackSamples = streamScanVerified
      ? _MathMax(verifiedDuration, verifiedElstPackets, fromFlac, fromPcmBytes, fromPcmChunks, fromElstPcm, fromAacBytes, fromElstAac, fromStreamBytes, fromElstStream)
      : _MathMax(fromDuration, fromPackets, fromFlac, fromPcmBytes, fromPcmChunks, fromElstPcm, fromAacBytes, fromElstAac, fromStreamBytes, fromElstStream);
    if (!_isFinite(trackSamples) || trackSamples <= 0) {
      return { ok: false, reason: `decoded MP4 audio exceeds maximum audio sample budget (${maxSamples} samples)` };
    }
    if (curTrack.isFlac) {
      hasFlacTrack = true;
      minFlacSr = minFlacSr === 0 ? sr : _MathMin(minFlacSr, sr);
      // Do not trust `dfLa` STREAMINFO `maxBlock`/`channels`/`sampleRate` against aliased `stco`
      // chunks (many chunk offsets pointing to the same high-expansion FLAC silence frame in `mdat`)
      // or multi-entry `elst` short-segment packet replay.
      // Resolve the track's own chunk ranges: if chunks alias beyond container bytes or cannot be
      // resolved cleanly, fall back to worst-case per-packet FLAC expansion (65536 * 8ch @ 1kHz).
      let flacTrackSamples = trackSamples;
      const worstFlacFrameSamples = _MathCeil(65536 * 8 * resampleScale(1000, targetSampleRate));
      const hasChunkTable =
        curTrack.chunkOffsets !== null || curTrack.stscRuns !== null || curTrack.chunkTableInvalid;
      if (hasChunkTable) {
        const flacRanges =
          totalStreamScannedBytes + effectiveStszBytes > b.length
            ? null
            : resolveTrackChunkRanges(curTrack, b.length - totalStreamScannedBytes, effectiveStszEntryCount, effectiveStszBytes);
        if (!flacRanges) {
          const worstFlacPackets = _MathCeil(effectivePackets * worstFlacFrameSamples);
          flacTrackSamples = _MathMax(flacTrackSamples, worstFlacPackets);
        } else {
          totalStreamScannedBytes += effectiveStszBytes;
          // Scan each referenced chunk range individually so repeated `stco` offsets pointing at
          // the same compressed FLAC silence frame are billed on every reference.
          let flacRangeSamples = 0;
          let maxSingleRangeSamples = 0;
          const flacRangeBudget = _MathMax(0, maxSamples - nonFlacTotal - flacMetaTotal);
          for (let ri = 0; ri < flacRanges.length; ri++) {
            const [rStart, rEnd] = flacRanges[ri];
            const rangeScan = scanFlacFrameSamples(
              b,
              rStart,
              rEnd,
              sr || targetSampleRate,
              _MathMax(0, flacRangeBudget - flacRangeSamples),
              targetSampleRate,
            );
            if (!rangeScan.ok) return rangeScan;
            flacRangeSamples += rangeScan.samples;
            if (rangeScan.samples > maxSingleRangeSamples) maxSingleRangeSamples = rangeScan.samples;
            if (!_isFinite(flacRangeSamples) || flacRangeSamples > flacRangeBudget) {
              return { ok: false, reason: `decoded MP4 audio exceeds maximum audio sample budget (${maxSamples} samples)` };
            }
          }
          flacTrackSamples = _MathMax(flacTrackSamples, flacRangeSamples);
          if (curTrack.elstNonEmptyEntries > 1) {
            // With zero-delta `stts`, each non-empty `elst` entry can replay every chunk range in the track.
            const elstUnit = flacRangeSamples > 0 ? flacRangeSamples : worstFlacFrameSamples;
            flacTrackSamples = _MathMax(flacTrackSamples, curTrack.elstNonEmptyEntries * elstUnit);
          }
        }
      } else if (curTrack.elstNonEmptyEntries > 1) {
        flacTrackSamples = _MathMax(
          flacTrackSamples,
          curTrack.elstNonEmptyEntries * _MathMax(worstFlacFrameSamples, flacTrackSamples),
        );
      }
      flacMetaTotal += flacTrackSamples;
    } else {
      nonFlacTotal += trackSamples;
    }
    if (nonFlacTotal + flacMetaTotal > maxSamples) {
      return { ok: false, reason: `decoded MP4 audio exceeds maximum audio sample budget (${maxSamples} samples)` };
    }
  }
  let flacTotal = flacMetaTotal;
  if (hasFlacTrack) {
    // Scan the entire MP4 container once for CRC-8-validated FLAC frame headers so:
    // 1. Frames stored outside `mdat` (e.g. `free`/`skip`/unknown boxes or trailing bytes
    //    referenced by `stco`/`co64`) cannot evade per-frame sample-rate/channel checks.
    // 2. Multi-FLAC-track containers are not charged once per track for the shared payload.
    const flacBudget = _MathMax(0, maxSamples - nonFlacTotal);
    const scanned = scanFlacFrameSamples(b, 0, b.length, minFlacSr || targetSampleRate, flacBudget, targetSampleRate);
    if (!scanned.ok) return scanned;
    flacTotal = _MathMax(flacMetaTotal, scanned.samples);
  }
  const totalSamples = nonFlacTotal + flacTotal;
  if (!_isFinite(totalSamples) || totalSamples <= 0 || totalSamples > maxSamples) {
    return { ok: false, reason: `decoded MP4 audio exceeds maximum audio sample budget (${maxSamples} samples)` };
  }
  return { ok: true, samples: totalSamples };
}

/**
 * Inspect an encoded audio buffer BEFORE invoking native `decodeAudioData` and return
 * an upper bound on the resampled PCM sample count (failing closed on oversized or
 * unrecognized containers so compressed audio bombs cannot OOM Chromium's decoder).
 */
export function estimateEncodedAudioSamples(
  bytes: Uint8Array,
  maxSamples = MAX_UNTRUSTED_AUDIO_SAMPLES,
  targetSampleRate = 48000,
): { ok: true; samples: number } | { ok: false; reason: string } {
  if (bytes.length < 4) return { ok: false, reason: "empty or truncated audio buffer" };
  if (bytes.length > MAX_DECODE_INPUT_BYTES) {
    return { ok: false, reason: `encoded audio exceeds maximum input size (${MAX_DECODE_INPUT_BYTES} bytes)` };
  }
  const estimateContainerPayload = (
    payload: Uint8Array,
    afterId3: boolean,
  ): { ok: true; samples: number } | { ok: false; reason: string } => {
    if (payload.length < 4) return { ok: false, reason: "empty or truncated audio buffer" };
    if (
      (match4(b0(payload), 0, 0x52, 0x49, 0x46, 0x46) || match4(payload, 0, 0x52, 0x46, 0x36, 0x34)) &&
      match4(payload, 8, 0x57, 0x41, 0x56, 0x45)
    ) {
      return estimateWav(payload, maxSamples, targetSampleRate);
    }
    if (
      match4(payload, 0, 0x46, 0x4f, 0x52, 0x4d) &&
      (match4(payload, 8, 0x41, 0x49, 0x46, 0x46) || match4(payload, 8, 0x41, 0x49, 0x46, 0x43))
    ) {
      return estimateAiff(payload, maxSamples, targetSampleRate);
    }
    if (match4(payload, 0, 0x66, 0x4c, 0x61, 0x43)) {
      return estimateFlac(payload, maxSamples, targetSampleRate);
    }
    if (match4(payload, 0, 0x4f, 0x67, 0x67, 0x53)) {
      return estimateOgg(payload, maxSamples, targetSampleRate);
    }
    if (payload.length >= 12 && match4(payload, 4, 0x66, 0x74, 0x79, 0x70)) {
      return estimateMp4(payload, maxSamples, targetSampleRate);
    }
    if (payload[0] === 0xff && (payload[1] & 0xe0) === 0xe0) {
      const firstAdts = payload.length >= 7 ? parseAdtsFrameHeader(payload, 0) : null;
      if (firstAdts) {
        const nextPos = firstAdts.frameSize;
        const confirmedAdts =
          nextPos === payload.length ||
          (nextPos + 7 <= payload.length && parseAdtsFrameHeader(payload, nextPos) !== null);
        const aac = estimateAdtsAac(payload, maxSamples, targetSampleRate);
        // Once consecutive ADTS frames (or an exact single-frame ADTS file) confirm ADTS, fail closed
        // on any framing/PCE/budget error instead of falling back to MP3 heuristics.
        if (
          confirmedAdts ||
          aac.ok ||
          ((_ReflectApply(_StringIndexOf, aac.reason, ["framing"]) as number) < 0 &&
            (_ReflectApply(_StringIndexOf, aac.reason, ["no valid ADTS"]) as number) < 0)
        ) {
          return aac;
        }
        // Single unchained ADTS-looking prefix before MP3 frames: allow fallback ONLY if the rest
        // parses as strictly contiguous MP3 (<= 256 total non-MP3 bytes), blocking polyglot smuggling.
        return estimateMp3(payload, maxSamples, targetSampleRate, 256, 256);
      }
      return estimateMp3(payload, maxSamples, targetSampleRate, 1024, 256);
    }
    return {
      ok: false,
      reason: afterId3
        ? "unsupported or unrecognized audio container after ID3v2 header"
        : "unsupported or unrecognized audio container format",
    };
  };

  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    // FFmpeg strips leading ID3v2 tags before probing ALL container formats (FLAC, Ogg, WAV, etc.),
    // so re-dispatch on the exact post-ID3v2 payload instead of falling straight into MP3 heuristics.
    const id3 = skipLeadingId3v2Checked(bytes);
    if (!id3.ok) return id3;
    const payload = _ReflectApply(_u8Subarray, bytes, [id3.pos]) as Uint8Array;
    return estimateContainerPayload(payload, true);
  }
  return estimateContainerPayload(bytes, false);
}

function b0(bytes: Uint8Array): Uint8Array {
  return bytes;
}

export interface InstallAudioGuardOptions {
  maxSamples?: number;
  maxDecodeBytes?: number;
  maxDelaySeconds?: number;
  maxPeriodicWaveLength?: number;
  maxWaveShaperCurveLength?: number;
  maxParamCurveLength?: number;
  maxParamCurveEvents?: number;
  maxParamTimelineEvents?: number;
  maxLiveAudioContexts?: number;
  maxLiveOfflineAudioContexts?: number;
  maxHrtfSampleRates?: number;
  /** Resolve null via success callback when decodeAudioData fails with no error callback (matches @strudel/soundfonts). */
  soundfontNullOnError?: boolean;
  /** Pass pre-captured native OfflineAudioContext when caller needs to retain an internal bypass reference. */
  OfflineAudioContextCtor?: typeof OfflineAudioContext;
  /** Optional host hook invoked after a validated ConvolverNode.buffer assignment succeeds. */
  onConvolverBufferSet?: (node: ConvolverNode, value: AudioBuffer | null) => void;
  /** Optional host hook invoked when a ConvolverNode.buffer assignment throws (e.g. budget exceeded). */
  onConvolverBufferError?: (node: ConvolverNode, err: unknown) => void;
  /** AudioWorklet processor names blocked from instantiation via `new AudioWorkletNode(ctx, name, ...)`. */
  blockedWorkletProcessors?: readonly string[];
  /** Optional host hook invoked whenever a new AudioContext is constructed. */
  onAudioContextCreated?: (ctx: AudioContext, releaseSlot?: () => void) => void;
  /** Optional host hook invoked whenever a new OfflineAudioContext is constructed. `drainUntrusted` releases an unstarted context's slot and budget on epoch reset and prevents future `startRendering()`. */
  onOfflineAudioContextCreated?: (ctx: OfflineAudioContext, drainUntrusted?: () => void) => void;
  /** Disable `OfflineAudioContext.prototype.suspend()` so untrusted code cannot permanently pin live contexts and sample budgets across evaluations. */
  disableOfflineSuspend?: boolean;
  /** Optional host hook invoked whenever a new AudioWorkletNode is constructed. */
  onWorkletNodeCreated?: (name: string, node: AudioWorkletNode) => void;
  /** Optional host predicate gating untrusted AudioContext / OfflineAudioContext construction. */
  allowUntrustedContext?: () => boolean;
  /** Optional Worklet guard controller so `addModule()` marks unstarted OfflineAudioContexts as worklet-bearing and rejects drained contexts. */
  workletControl?: {
    setBeforeAddModule(fn: ((worklet: unknown) => void) | undefined): void;
  } | null;
  /**
   * Optional epoch gate for reused desktop frames (`strudel/main.ts`) so `decodeAudioData()`
   * and `OfflineAudioContext.prototype.startRendering()` cannot deliver callbacks or settle
   * Promises after `resetEpoch()` or `stop`.
   */
  asyncEpoch?: {
    getEpoch: () => number;
    isActive?: () => boolean;
  };
}

/**
 * Install non-configurable cumulative live Web Audio sample & resource guards across:
 * - `BaseAudioContext.prototype.createBuffer`, `decodeAudioData`, `createDelay`, `createPeriodicWave`, `createScriptProcessor`, `createAnalyser`, `createFeedbackDelay`, `adjustLength`
 * - `globalThis.AudioBuffer` & `AudioBuffer.prototype.constructor`
 * - `globalThis.OfflineAudioContext`, `OfflineAudioContext.prototype.constructor`, & `startRendering`
 * - `globalThis.AudioContext` / `webkitAudioContext` & `AudioContext.prototype.close`
 * - `globalThis.DelayNode`, `AudioNode.prototype.channelCount` (tracked DelayNodes)
 * - `globalThis.ConvolverNode` & `ConvolverNode.prototype.buffer`
 * - `globalThis.WaveShaperNode` & `WaveShaperNode.prototype.curve`
 * - `globalThis.AnalyserNode` & `AnalyserNode.prototype.fftSize`
 * - `AudioParam.prototype` curve & scalar timeline scheduling / cancellation
 * - `globalThis.PeriodicWave`
 */
export function installAudioAllocationGuards(opts: InstallAudioGuardOptions = {}): AudioSampleBudget {
  const maxSamples = opts.maxSamples ?? MAX_UNTRUSTED_AUDIO_SAMPLES;
  const maxDecodeBytes = opts.maxDecodeBytes ?? MAX_DECODE_INPUT_BYTES;
  const maxDelaySeconds = opts.maxDelaySeconds ?? MAX_DELAY_SECONDS;
  const maxPeriodicWaveLength = opts.maxPeriodicWaveLength ?? MAX_PERIODIC_WAVE_LENGTH;
  const maxWaveShaperCurveLength = opts.maxWaveShaperCurveLength ?? MAX_WAVESHAPER_CURVE_LENGTH;
  const maxParamCurveLength = opts.maxParamCurveLength ?? MAX_AUDIOPARAM_CURVE_LENGTH;
  const maxParamCurveEvents = opts.maxParamCurveEvents ?? MAX_AUDIOPARAM_CURVE_EVENTS;
  const maxParamTimelineEvents = opts.maxParamTimelineEvents ?? MAX_AUDIOPARAM_TIMELINE_EVENTS;
  const maxLiveAudioContexts = opts.maxLiveAudioContexts ?? MAX_LIVE_AUDIO_CONTEXTS;
  const maxLiveOfflineAudioContexts = opts.maxLiveOfflineAudioContexts ?? MAX_LIVE_OFFLINE_AUDIO_CONTEXTS;
  const maxHrtfSampleRates = opts.maxHrtfSampleRates ?? MAX_HRTF_SAMPLE_RATES;
  const hrtfSampleRates = new _Map<number, { pending: number; committed: boolean; rollback: () => void }>();
  const pannerState = new _WeakMap<object, { isHrtf: boolean; sampleRate: number }>();
  const audioNodeContextGet =
    typeof AudioNode !== "undefined" ? _ObjectGetOwnPropertyDescriptor(AudioNode.prototype, "context")?.get : undefined;
  let guardedParamSetValAtTime: ((this: AudioParam, value: number, startTime: number) => AudioParam) | undefined;
  const onConvolverBufferSet = opts.onConvolverBufferSet;
  const onConvolverBufferError = opts.onConvolverBufferError;
  const onAudioContextCreated = opts.onAudioContextCreated;
  const onOfflineAudioContextCreated = opts.onOfflineAudioContextCreated;
  const disableOfflineSuspend = _Boolean(opts.disableOfflineSuspend);
  const onWorkletNodeCreated = opts.onWorkletNodeCreated;
  const allowUntrustedContext = opts.allowUntrustedContext;
  const asyncEpoch = opts.asyncEpoch;
  type OacRecord = {
    samples: number;
    token: object;
    transferred: boolean;
    started: boolean;
    drained: boolean;
    hasWorklet: boolean;
    slotToken: object;
    slotReleased: boolean;
  };
  const oacRecords = new _WeakMap<object, OacRecord>();
  const oacWorkletToRecord = new _WeakMap<object, OacRecord>();
  const trackedAudioContexts = new _WeakSet<object>();
  if (opts.workletControl && typeof opts.workletControl.setBeforeAddModule === "function") {
    opts.workletControl.setBeforeAddModule((worklet: unknown) => {
      if (!worklet || typeof worklet !== "object") return;
      const rec = _ReflectApply(_WeakMapGet, oacWorkletToRecord, [worklet]) as OacRecord | undefined;
      if (!rec) return;
      if (rec.drained) {
        throw new _Error("OfflineAudioContext from a prior evaluation cannot load AudioWorklet modules.");
      }
      rec.hasWorklet = true;
    });
  }
  const isAsyncEpochCurrent = (ownerEpoch: number): boolean =>
    !asyncEpoch || (asyncEpoch.getEpoch() === ownerEpoch && (asyncEpoch.isActive ? asyncEpoch.isActive() : true));
  const gateEpochPromise = <T>(promise: Promise<T>, ownerEpoch: number): Promise<T> => {
    if (!asyncEpoch) return promise;
    return new _Promise<T>((resolve, reject) => {
      safePromiseThen(
        promise,
        (val: T) => {
          if (!isAsyncEpochCurrent(ownerEpoch)) return;
          resolve(val);
        },
        (err: unknown) => {
          if (!isAsyncEpochCurrent(ownerEpoch)) return;
          reject(err);
        },
      );
    });
  };
  const blockedWorkletSet = opts.blockedWorkletProcessors?.length ? new _Set<string>(opts.blockedWorkletProcessors) : null;
  const soundfontNullOnError = _Boolean(opts.soundfontNullOnError);
  const budget = createAudioSampleBudget({ maxSamples });
  const isWebIdlObject = (value: unknown): value is object =>
    value !== null && (typeof value === "object" || typeof value === "function");

  const audioCtxSampleRateGet =
    typeof BaseAudioContext !== "undefined" ? _ObjectGetOwnPropertyDescriptor(BaseAudioContext.prototype, "sampleRate")?.get : undefined;
  const audioBufChannelsGet =
    typeof AudioBuffer !== "undefined" ? _ObjectGetOwnPropertyDescriptor(AudioBuffer.prototype, "numberOfChannels")?.get : undefined;
  const audioBufLengthGet =
    typeof AudioBuffer !== "undefined" ? _ObjectGetOwnPropertyDescriptor(AudioBuffer.prototype, "length")?.get : undefined;

  if (typeof BaseAudioContext !== "undefined") {
    const proto = BaseAudioContext.prototype;
    const cbDesc = _ObjectGetOwnPropertyDescriptor(proto, "createBuffer");
    if (cbDesc && typeof cbDesc.value === "function") {
      const origCreateBuffer = cbDesc.value as (...args: unknown[]) => AudioBuffer;
      _ObjectDefineProperty(proto, "createBuffer", {
        configurable: false,
        writable: false,
        enumerable: cbDesc.enumerable ?? true,
        value(this: BaseAudioContext, numberOfChannels: unknown, length: unknown, sampleRate: unknown) {
          if (arguments.length < 3) return _ReflectApply(origCreateBuffer, this, arguments);
          const ch = _Number(numberOfChannels);
          const len = _Number(length);
          const sr = _Number(sampleRate);
          const samples = computeAudioSampleCount(ch, len);
          const rollback = budget.reserve(samples, "createBuffer");
          try {
            const buf = _ReflectApply(origCreateBuffer, this, [ch, len, sr]);
            budget.commit(buf, samples, rollback);
            return buf;
          } catch (err) {
            rollback();
            throw err;
          }
        },
      });
    }

    const decDesc = _ObjectGetOwnPropertyDescriptor(proto, "decodeAudioData");
    if (decDesc && typeof decDesc.value === "function") {
      const origDecode = decDesc.value as (
        this: BaseAudioContext,
        audioData: ArrayBuffer,
        success?: DecodeSuccessCallback | null,
        failure?: DecodeErrorCallback | null,
      ) => Promise<AudioBuffer>;
      _ObjectDefineProperty(proto, "decodeAudioData", {
        configurable: false,
        writable: false,
        enumerable: decDesc.enumerable ?? true,
        value(
          this: BaseAudioContext,
          audioData: ArrayBuffer,
          success?: DecodeSuccessCallback | null,
          failure?: DecodeErrorCallback | null,
        ): Promise<AudioBuffer> {
          if (asyncEpoch && asyncEpoch.isActive && !asyncEpoch.isActive()) {
            return new _Promise<AudioBuffer>(() => {});
          }
          const ownerEpoch = asyncEpoch ? asyncEpoch.getEpoch() : 0;
          const rejectDecode = (err: Error): Promise<AudioBuffer> => {
            if (!isAsyncEpochCurrent(ownerEpoch)) return new _Promise<AudioBuffer>(() => {});
            if (typeof failure === "function") {
              try {
                failure(err as unknown as DOMException);
              } catch {
                /* ignore callback throw */
              }
              return gateEpochPromise(_PromiseReject(err), ownerEpoch);
            }
            if (soundfontNullOnError && typeof success === "function") {
              try {
                success(null as unknown as AudioBuffer);
              } catch {
                /* ignore callback throw */
              }
              return gateEpochPromise(_PromiseResolve(null as unknown as AudioBuffer), ownerEpoch);
            }
            return gateEpochPromise(_PromiseReject(err), ownerEpoch);
          };

          let byteLength: number;
          try {
            if (!_abByteLengthGet || !audioData || typeof audioData !== "object") {
              throw new _TypeError("decodeAudioData requires an ArrayBuffer.");
            }
            byteLength = _ReflectApply(_abByteLengthGet, audioData, []) as number;
          } catch (err) {
            return rejectDecode(err instanceof Error ? err : new _TypeError("decodeAudioData requires an ArrayBuffer."));
          }
          if (byteLength > maxDecodeBytes) {
            return rejectDecode(new _RangeError(`decodeAudioData exceeds maximum encoded input size (${maxDecodeBytes} bytes).`));
          }

          let targetSr = 48000;
          if (audioCtxSampleRateGet) {
            try {
              const sr = _ReflectApply(audioCtxSampleRateGet, this, []) as number;
              if (_isFinite(sr) && sr > 0) targetSr = sr;
            } catch {
              /* ignore invalid receiver; native decode will reject */
            }
          }

          const remaining = _MathMax(0, budget.maxSamples - budget.liveSamples());
          const bytes = new _Uint8Array(audioData);
          const est = estimateEncodedAudioSamples(bytes, remaining, targetSr);
          if (!est.ok) {
            return rejectDecode(new _RangeError(`decodeAudioData rejected: ${est.reason}.`));
          }

          let rollback: () => void;
          try {
            rollback = budget.reserve(est.samples, "decodeAudioData");
          } catch (err) {
            return rejectDecode(err instanceof Error ? err : new _RangeError("decodeAudioData exceeds audio sample budget."));
          }

          let nativePromise: Promise<AudioBuffer>;
          try {
            nativePromise = _ReflectApply(origDecode, this, [audioData]);
          } catch (err) {
            rollback();
            return rejectDecode(err instanceof Error ? err : new _RangeError("decodeAudioData failed."));
          }

          const settled = safePromiseThen(
            nativePromise,
            (decoded: AudioBuffer) => {
              rollback();
              if (!isAsyncEpochCurrent(ownerEpoch)) {
                return undefined as unknown as AudioBuffer;
              }
              let actualSamples = est.samples;
              if (decoded && typeof decoded === "object" && audioBufChannelsGet && audioBufLengthGet) {
                const ch = _ReflectApply(audioBufChannelsGet, decoded, []) as number;
                const len = _ReflectApply(audioBufLengthGet, decoded, []) as number;
                actualSamples = computeAudioSampleCount(ch, len);
              }
              try {
                const actualRollback = budget.reserve(actualSamples, "decodeAudioData");
                budget.commit(decoded, actualSamples, actualRollback);
              } catch (err) {
                return rejectDecode(err instanceof Error ? err : new _RangeError("decodeAudioData exceeds audio sample budget."));
              }
              if (typeof success === "function") success(decoded);
              return decoded;
            },
            (err: unknown) => {
              rollback();
              if (!isAsyncEpochCurrent(ownerEpoch)) {
                throw err;
              }
              if (typeof failure === "function") {
                failure(err as DOMException);
                throw err;
              }
              if (soundfontNullOnError && typeof success === "function") {
                success(null as unknown as AudioBuffer);
                return null as unknown as AudioBuffer;
              }
              throw err;
            },
          ) as Promise<AudioBuffer>;
          return gateEpochPromise(settled, ownerEpoch);
        },
      });
    }
  }

  const NativeAudioBuffer = typeof AudioBuffer !== "undefined" ? AudioBuffer : undefined;
  if (NativeAudioBuffer) {
    const CappedAudioBuffer: typeof AudioBuffer = new _Proxy(NativeAudioBuffer, {
      construct(target, argArray, newTarget): AudioBuffer {
        const nt = newTarget === CappedAudioBuffer ? target : newTarget;
        const raw = argArray[0];
        if (argArray.length >= 1 && isWebIdlObject(raw)) {
          const rec = raw as Record<string, unknown>;
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          const hasCh = rec.numberOfChannels !== undefined;
          const ch = hasCh ? _Number(rec.numberOfChannels) : 1;
          const len = _Number(rec.length);
          const sr = _Number(rec.sampleRate);
          const samples = computeAudioSampleCount(ch, len);
          const rollback = budget.reserve(samples, "AudioBuffer");
          if (hasCh) clean.numberOfChannels = ch;
          clean.length = len;
          clean.sampleRate = sr;
          try {
            const buf = _ReflectConstruct(target, [clean], nt) as AudioBuffer;
            budget.commit(buf, samples, rollback);
            return buf;
          } catch (err) {
            rollback();
            throw err;
          }
        }
        return _ReflectConstruct(target, argArray, nt) as AudioBuffer;
      },
    });
    _ObjectDefineProperty(NativeAudioBuffer.prototype, "constructor", {
      value: CappedAudioBuffer,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    _ObjectDefineProperty(globalThis, "AudioBuffer", {
      value: CappedAudioBuffer,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }

  const NativeOfflineAudioContext =
    opts.OfflineAudioContextCtor ??
    (typeof OfflineAudioContext !== "undefined"
      ? OfflineAudioContext
      : typeof (globalThis as Record<string, unknown>).webkitOfflineAudioContext === "function"
        ? ((globalThis as Record<string, unknown>).webkitOfflineAudioContext as typeof OfflineAudioContext)
        : undefined);
  if (NativeOfflineAudioContext) {
    let liveOfflineContexts = 0;
    const oacRegistry = _FinalizationRegistry
      ? new _FinalizationRegistry<number>(() => {
          liveOfflineContexts = _MathMax(0, liveOfflineContexts - 1);
        })
      : null;
    const releaseOfflineSlot = (rec: OacRecord | undefined): void => {
      if (!rec || rec.slotReleased) return;
      rec.slotReleased = true;
      if (oacRegistry && _frUnregister) {
        try {
          _ReflectApply(_frUnregister, oacRegistry, [rec.slotToken]);
        } catch {
          /* ignore */
        }
      }
      liveOfflineContexts = _MathMax(0, liveOfflineContexts - 1);
    };
    const drainUntrustedOffline = (rec: OacRecord): void => {
      if (rec.drained) return;
      rec.drained = true;
      // Do NOT refund an unstarted OfflineAudioContext's slot or sample budget if it has
      // already loaded a worklet or constructed an AudioWorkletNode (spawning an uncloseable
      // AudioWorkletThread that remains live until the context is garbage-collected).
      if (!rec.started && !rec.hasWorklet) {
        releaseOfflineSlot(rec);
        if (!rec.transferred) {
          rec.transferred = true;
          budget.releaseToken(rec.token, rec.samples);
        }
      }
    };
    const registerOfflineContext = (ctx: OfflineAudioContext, samples: number, rollback: () => void): OfflineAudioContext => {
      const token = _ObjectCreate(null) as object;
      const slotToken = _ObjectCreate(null) as object;
      budget.commit(ctx, samples, rollback, token);
      if (oacRegistry && _frRegister) {
        _ReflectApply(_frRegister, oacRegistry, [ctx, 1, slotToken]);
      }
      const rec: OacRecord = {
        samples,
        token,
        transferred: false,
        started: false,
        drained: false,
        hasWorklet: false,
        slotToken,
        slotReleased: false,
      };
      _ReflectApply(_WeakMapSet, oacRecords, [ctx, rec]);
      if (_BaseAudioContextWorkletGet) {
        try {
          const w = _ReflectApply(_BaseAudioContextWorkletGet, ctx, []) as object | undefined;
          if (w && typeof w === "object") {
            _ReflectApply(_WeakMapSet, oacWorkletToRecord, [w, rec]);
            if (_NativeAudioWorkletPortGet && _MessagePortClose) {
              try {
                const awPort = _ReflectApply(_NativeAudioWorkletPortGet, w, []) as MessagePort | undefined;
                if (awPort && typeof awPort === "object") _ReflectApply(_MessagePortClose, awPort, []);
              } catch {
                /* ignore mock AudioWorklet without native port */
              }
            }
          }
        } catch {
          /* ignore mock OfflineAudioContext without native audioWorklet getter */
        }
      }
      if (onOfflineAudioContextCreated) {
        try {
          onOfflineAudioContextCreated(ctx, () => drainUntrustedOffline(rec));
        } catch {
          /* ignore host callback error */
        }
      }
      return ctx;
    };
    const srDesc = _ObjectGetOwnPropertyDescriptor(NativeOfflineAudioContext.prototype, "startRendering");
    if (srDesc && typeof srDesc.value === "function") {
      const origStartRendering = srDesc.value as (this: OfflineAudioContext) => Promise<AudioBuffer>;
      _ObjectDefineProperty(NativeOfflineAudioContext.prototype, "startRendering", {
        configurable: false,
        writable: false,
        enumerable: srDesc.enumerable ?? true,
        value(this: OfflineAudioContext) {
          if (asyncEpoch && asyncEpoch.isActive && !asyncEpoch.isActive()) {
            return new _Promise<AudioBuffer>(() => {});
          }
          const ownerEpoch = asyncEpoch ? asyncEpoch.getEpoch() : 0;
          const rec = _ReflectApply(_WeakMapGet, oacRecords, [this]) as OacRecord | undefined;
          if (rec && rec.drained) {
            return new _Promise<AudioBuffer>((_res, rej) =>
              rej(new _Error("OfflineAudioContext from a prior evaluation cannot be started.")),
            );
          }
          // Duplicate `startRendering()` calls on an already-started OfflineAudioContext reject natively
          // with `InvalidStateError`; never let a duplicate rejection release the live concurrency slot
          // while the initial render remains active or suspended.
          if (rec && rec.started) {
            return gateEpochPromise(_ReflectApply(origStartRendering, this, []) as Promise<AudioBuffer>, ownerEpoch);
          }
          if (rec) rec.started = true;
          let completeListener: ((ev: Event) => void) | null = null;
          const detachCompleteListener = (): void => {
            if (!completeListener || !_EventTargetRemoveListener) return;
            const fn = completeListener;
            completeListener = null;
            try {
              _ReflectApply(_EventTargetRemoveListener, this, ["complete", fn]);
            } catch {
              /* ignore */
            }
          };
          const transferRendered = (buf: unknown): void => {
            detachCompleteListener();
            if (rec && buf && typeof buf === "object" && !rec.transferred) {
              rec.transferred = true;
              budget.transfer(rec.token, buf, rec.samples);
            }
            releaseOfflineSlot(rec);
          };
          // Register a persistent native `complete` listener BEFORE calling `origStartRendering` so
          // even if Promise[Symbol.species] or Promise.prototype.then is poisoned, `oncomplete`
          // cannot receive an untracked `renderedBuffer` after `oac` is GC'd. Require `isTrusted`
          // (via the native `[LegacyUnforgeable]` getter) and avoid `{ once: true }` so untrusted
          // `dispatchEvent(new OfflineAudioCompletionEvent("complete", ...))` or `new Event("complete")`
          // cannot prematurely release the live slot, transfer the budget to a throwaway buffer,
          // or strip the listener before the real render finishes.
          if (rec && _EventTargetAddListener) {
            try {
              const onComplete = (ev: Event) => {
                if (!isTrustedAudioEvent(ev)) return;
                let buf: unknown;
                try {
                  buf = _OacRenderedBufferGet
                    ? _ReflectApply(_OacRenderedBufferGet, ev, [])
                    : (ev as { renderedBuffer?: unknown }).renderedBuffer;
                } catch {
                  return;
                }
                transferRendered(buf);
              };
              completeListener = onComplete;
              _ReflectApply(_EventTargetAddListener, this, ["complete", onComplete]);
            } catch {
              completeListener = null;
              /* non-EventTarget mock */
            }
          }
          const promise = _ReflectApply(origStartRendering, this, []) as Promise<AudioBuffer>;
          if (!rec) return gateEpochPromise(promise, ownerEpoch);
          const tracked = safePromiseThen(
            promise,
            (buf: AudioBuffer) => {
              transferRendered(buf);
              if (!isAsyncEpochCurrent(ownerEpoch)) {
                return undefined as unknown as AudioBuffer;
              }
              return buf;
            },
            (err: unknown) => {
              detachCompleteListener();
              releaseOfflineSlot(rec);
              throw err;
            },
          ) as Promise<AudioBuffer>;
          return gateEpochPromise(tracked, ownerEpoch);
        },
      });
    }
    if (disableOfflineSuspend) {
      const suspDesc = _ObjectGetOwnPropertyDescriptor(NativeOfflineAudioContext.prototype, "suspend");
      if (suspDesc && typeof suspDesc.value === "function" && suspDesc.configurable !== false) {
        _ObjectDefineProperty(NativeOfflineAudioContext.prototype, "suspend", {
          configurable: false,
          writable: false,
          enumerable: suspDesc.enumerable ?? true,
          value() {
            throw new _Error("OfflineAudioContext.suspend() is disabled in this sandboxed frame.");
          },
        });
      }
    }
    if (asyncEpoch) {
      for (const methodName of (disableOfflineSuspend ? (["resume", "close"] as const) : (["suspend", "resume", "close"] as const))) {
        const mDesc = _ObjectGetOwnPropertyDescriptor(NativeOfflineAudioContext.prototype, methodName);
        if (mDesc && typeof mDesc.value === "function" && mDesc.configurable !== false) {
          const origMethod = mDesc.value as (this: OfflineAudioContext, ...args: unknown[]) => Promise<void>;
          _ObjectDefineProperty(NativeOfflineAudioContext.prototype, methodName, {
            configurable: false,
            writable: false,
            enumerable: mDesc.enumerable ?? true,
            value(this: OfflineAudioContext, ...args: unknown[]) {
              if (asyncEpoch.isActive && !asyncEpoch.isActive()) {
                return new _Promise<void>(() => {});
              }
              const ownerEpoch = asyncEpoch.getEpoch();
              const p = _ReflectApply(origMethod, this, args) as Promise<void>;
              return gateEpochPromise(p, ownerEpoch);
            },
          });
        }
      }
    }

    const CappedOfflineAudioContext: typeof OfflineAudioContext = new _Proxy(NativeOfflineAudioContext, {
      construct(target, argArray, newTarget): OfflineAudioContext {
        const nt = newTarget === CappedOfflineAudioContext ? target : newTarget;
        if (allowUntrustedContext && !allowUntrustedContext()) {
          throw new _Error("OfflineAudioContext creation is disabled while no evaluation is active.");
        }
        if (liveOfflineContexts >= maxLiveOfflineAudioContexts) {
          throw new _RangeError(
            `Active OfflineAudioContext limit exceeded (maximum ${maxLiveOfflineAudioContexts} open contexts).`,
          );
        }
        if (argArray.length === 1 && isWebIdlObject(argArray[0])) {
          const rec = argArray[0] as Record<string, unknown>;
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          // Read each WebIDL dictionary member ONCE before coercion so getters cannot mutate values
          // between checks, and re-verify liveOfflineContexts AFTER coercions against re-entrant spawns.
          const rawCh = rec.numberOfChannels;
          const hasCh = rawCh !== undefined;
          const ch = hasCh ? _Number(rawCh) : 1;
          const len = _Number(rec.length);
          const sr = _Number(rec.sampleRate);
          if (allowUntrustedContext && !allowUntrustedContext()) {
            throw new _Error("OfflineAudioContext creation is disabled while no evaluation is active.");
          }
          if (liveOfflineContexts >= maxLiveOfflineAudioContexts) {
            throw new _RangeError(
              `Active OfflineAudioContext limit exceeded (maximum ${maxLiveOfflineAudioContexts} open contexts).`,
            );
          }
          const samples = computeAudioSampleCount(ch, len);
          const rollback = budget.reserve(samples, "OfflineAudioContext");
          if (hasCh) clean.numberOfChannels = ch;
          clean.length = len;
          clean.sampleRate = sr;
          liveOfflineContexts++;
          try {
            const ctx = _ReflectConstruct(target, [clean], nt) as OfflineAudioContext;
            return registerOfflineContext(ctx, samples, rollback);
          } catch (err) {
            liveOfflineContexts = _MathMax(0, liveOfflineContexts - 1);
            rollback();
            throw err;
          }
        }
        if (argArray.length >= 3) {
          const ch = _Number(argArray[0]);
          const len = _Number(argArray[1]);
          const sr = _Number(argArray[2]);
          if (allowUntrustedContext && !allowUntrustedContext()) {
            throw new _Error("OfflineAudioContext creation is disabled while no evaluation is active.");
          }
          if (liveOfflineContexts >= maxLiveOfflineAudioContexts) {
            throw new _RangeError(
              `Active OfflineAudioContext limit exceeded (maximum ${maxLiveOfflineAudioContexts} open contexts).`,
            );
          }
          const samples = computeAudioSampleCount(ch, len);
          const rollback = budget.reserve(samples, "OfflineAudioContext");
          liveOfflineContexts++;
          try {
            const ctx = _ReflectConstruct(target, [ch, len, sr], nt) as OfflineAudioContext;
            return registerOfflineContext(ctx, samples, rollback);
          } catch (err) {
            liveOfflineContexts = _MathMax(0, liveOfflineContexts - 1);
            rollback();
            throw err;
          }
        }
        return _ReflectConstruct(target, argArray, nt) as OfflineAudioContext;
      },
    });
    _ObjectDefineProperty(NativeOfflineAudioContext.prototype, "constructor", {
      value: CappedOfflineAudioContext,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    _ObjectDefineProperty(globalThis, "OfflineAudioContext", {
      value: CappedOfflineAudioContext,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    const webkitOfflineDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "webkitOfflineAudioContext");
    if (
      typeof (globalThis as Record<string, unknown>).webkitOfflineAudioContext === "function" &&
      (!webkitOfflineDesc || webkitOfflineDesc.configurable !== false)
    ) {
      _ObjectDefineProperty(globalThis, "webkitOfflineAudioContext", {
        value: CappedOfflineAudioContext,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }

  // --- Shared helpers for Web Audio node & context guards ---

  const readContextSampleRate = (ctx: unknown): number => {
    if (audioCtxSampleRateGet && ctx && typeof ctx === "object") {
      try {
        const sr = _Number(_ReflectApply(audioCtxSampleRateGet, ctx, []));
        if (_isFinite(sr) && sr > 0) return sr;
      } catch {
        /* ignore invalid receiver */
      }
    }
    return 48000;
  };

  const readAudioBufferSamples = (buf: unknown): number => {
    if (!buf || typeof buf !== "object" || !audioBufChannelsGet || !audioBufLengthGet) return 0;
    try {
      const ch = _Number(_ReflectApply(audioBufChannelsGet, buf, []));
      const len = _Number(_ReflectApply(audioBufLengthGet, buf, []));
      return computeAudioSampleCount(ch, len);
    } catch {
      return 0;
    }
  };

  const readTypedArrayLength = (value: unknown): number | null => {
    if (!value || typeof value !== "object" || !_ArrayBufferIsView(value) || !_typedArrayLenGet) return null;
    try {
      const len = _Number(_ReflectApply(_typedArrayLenGet, value, []));
      return _isFinite(len) && len >= 0 ? len : null;
    } catch {
      return null;
    }
  };

  const sanitizeAudioNodeOptions = (rec: Record<string, unknown>, clean: Record<string, unknown>): number | undefined => {
    let chCount: number | undefined;
    const rawChCount = rec.channelCount;
    if (rawChCount !== undefined) {
      // Per WebIDL, AudioNodeOptions.channelCount is `unsigned long` (ToUint32); normalize before
      // budget calculation and native forwarding so negative values cannot wrap to 32 channels.
      const raw = _Number(rawChCount);
      chCount = _isFinite(raw) ? raw >>> 0 : raw;
      clean.channelCount = chCount;
    }
    const rawChMode = rec.channelCountMode;
    if (rawChMode !== undefined) clean.channelCountMode = _String(rawChMode);
    const rawChInterp = rec.channelInterpretation;
    if (rawChInterp !== undefined) clean.channelInterpretation = _String(rawChInterp);
    return chCount;
  };

  const computeDelaySamples = (
    maxDelayTime: number,
    sampleRate: number,
    channelCount?: number,
    channelCountMode?: string,
  ): number => {
    if (!_isFinite(maxDelayTime) || maxDelayTime <= 0) return 0;
    if (channelCountMode === "max") {
      return _MathCeil(maxDelayTime * sampleRate) * 32;
    }
    const ch =
      channelCount !== undefined && _isFinite(channelCount) && channelCount > 0
        ? _MathMin(32, _MathMax(DELAY_MIN_ACCOUNTED_CHANNELS, _MathFloor(channelCount)))
        : DELAY_MIN_ACCOUNTED_CHANNELS;
    return _MathCeil(maxDelayTime * sampleRate) * ch;
  };

  const sealSafeSequence = <T extends ArrayLike<number>>(seq: T, count: number): T => {
    _ObjectDefineProperty(seq, _SymbolIterator, {
      configurable: false,
      writable: false,
      enumerable: false,
      value() {
        let idx = 0;
        const iter = _ObjectCreate(null) as { next: () => { value: number | undefined; done: boolean } };
        iter.next = () => {
          const res = _ObjectCreate(null) as { value: number | undefined; done: boolean };
          if (idx < count) {
            res.value = seq[idx++];
            res.done = false;
          } else {
            res.value = undefined;
            res.done = true;
          }
          return res;
        };
        return iter;
      },
    });
    return seq;
  };

  const sanitizeFloat32Sequence = (value: unknown, maxLen: number, label: string): unknown => {
    if (value === undefined || !_Float32Array) return value;
    const taLen = readTypedArrayLength(value);
    if (taLen !== null) {
      if (taLen > maxLen) {
        throw new _RangeError(`${label} length (${taLen}) exceeds maximum ${maxLen}.`);
      }
      const copy = new _Float32Array(taLen);
      const src = value as ArrayLike<number>;
      for (let i = 0; i < taLen; i++) copy[i] = _Number(src[i]);
      return sealSafeSequence(copy, taLen);
    }
    if (_ArrayIsArray(value)) {
      // Read `.length` once so a Proxy/getter array cannot pass the cap check on the first read
      // and return an oversized length on allocation or grow unboundedly during iteration.
      const rawLen = _Number(value.length);
      if (!_isFinite(rawLen) || rawLen < 0 || rawLen > maxLen) {
        throw new _RangeError(`${label} length (${rawLen}) exceeds maximum ${maxLen}.`);
      }
      const len = rawLen >>> 0;
      const copy = new _Float32Array(len);
      for (let i = 0; i < len; i++) copy[i] = _Number(value[i]);
      return sealSafeSequence(copy, len);
    }
    if (isWebIdlObject(value)) {
      const iterFn = (value as Record<PropertyKey, unknown>)[_SymbolIterator];
      if (typeof iterFn !== "function") {
        throw new _TypeError(`${label} must be an iterable sequence of numbers.`);
      }
      const iter = _ReflectApply(iterFn as () => Iterator<unknown>, value, []);
      const nextFn = iter && typeof iter === "object" ? (iter as Iterator<unknown>).next : undefined;
      if (typeof nextFn !== "function") {
        throw new _TypeError(`${label} iterator must provide a next() method.`);
      }
      const buf = new _Float32Array(maxLen);
      let count = 0;
      while (true) {
        const step = _ReflectApply(nextFn, iter, []) as IteratorResult<unknown>;
        if (step.done) break;
        if (count >= maxLen) {
          try {
            iter.return?.();
          } catch {
            /* ignore */
          }
          throw new _RangeError(`${label} length exceeds maximum ${maxLen}.`);
        }
        buf[count++] = _Number(step.value);
      }
      const out = new _Float32Array(count);
      for (let i = 0; i < count; i++) out[i] = buf[i];
      return sealSafeSequence(out, count);
    }
    throw new _TypeError(`${label} must be an iterable sequence of numbers.`);
  };
  const sanitizePeriodicWaveSequence = (value: unknown, label: string): unknown =>
    sanitizeFloat32Sequence(value, maxPeriodicWaveLength, label);

  const MAX_IIR_FILTER_COEFFS = 20;
  const sanitizeDoubleSequence = (value: unknown, maxLen: number, label: string): unknown => {
    if (value === undefined || !_Float64Array) return value;
    const taLen = readTypedArrayLength(value);
    if (taLen !== null) {
      if (taLen > maxLen) {
        throw new _RangeError(`${label} length (${taLen}) exceeds maximum ${maxLen}.`);
      }
      const copy = new _Float64Array(taLen);
      const src = value as ArrayLike<number>;
      for (let i = 0; i < taLen; i++) copy[i] = _Number(src[i]);
      return sealSafeSequence(copy, taLen);
    }
    if (_ArrayIsArray(value)) {
      const rawLen = _Number(value.length);
      if (!_isFinite(rawLen) || rawLen < 0 || rawLen > maxLen) {
        throw new _RangeError(`${label} length (${rawLen}) exceeds maximum ${maxLen}.`);
      }
      const len = rawLen >>> 0;
      const copy = new _Float64Array(len);
      for (let i = 0; i < len; i++) copy[i] = _Number(value[i]);
      return sealSafeSequence(copy, len);
    }
    if (isWebIdlObject(value)) {
      const iterFn = (value as Record<PropertyKey, unknown>)[_SymbolIterator];
      if (typeof iterFn !== "function") {
        throw new _TypeError(`${label} must be an iterable sequence of numbers.`);
      }
      const iter = _ReflectApply(iterFn as () => Iterator<unknown>, value, []);
      const nextFn = iter && typeof iter === "object" ? (iter as Iterator<unknown>).next : undefined;
      if (typeof nextFn !== "function") {
        throw new _TypeError(`${label} iterator must provide a next() method.`);
      }
      const buf = new _Float64Array(maxLen);
      let count = 0;
      while (true) {
        const step = _ReflectApply(nextFn, iter, []) as IteratorResult<unknown>;
        if (step.done) break;
        if (count >= maxLen) {
          try {
            iter.return?.();
          } catch {
            /* ignore */
          }
          throw new _RangeError(`${label} length exceeds maximum ${maxLen}.`);
        }
        buf[count++] = _Number(step.value);
      }
      const out = new _Float64Array(count);
      for (let i = 0; i < count; i++) out[i] = buf[i];
      return sealSafeSequence(out, count);
    }
    throw new _TypeError(`${label} must be an iterable sequence of numbers.`);
  };

  // --- DelayNode, createDelay, createFeedbackDelay, adjustLength, and AudioNode.channelCount/Mode ---

  type DelayMeta = { maxDelayTime: number; sampleRate: number; channelCount: number; channelCountMode: string };
  const delayMeta = new _WeakMap<object, DelayMeta>();
  type WorkletMeta = {
    numIn: number;
    numOut: number;
    outChTotal: number | null;
    channelCount: number;
    channelCountMode: string;
    paramCount: number;
  };
  const workletMeta = new _WeakMap<object, WorkletMeta>();
  const computeAudioWorkletSamples = (
    numIn: number,
    numOut: number,
    outChTotal: number | null,
    channelCount: number,
    channelCountMode: string,
    paramCount = 0,
  ): number => {
    const clampedCh = _isFinite(channelCount) && channelCount > 0 ? _MathMin(32, _MathFloor(channelCount)) : 2;
    const busCh = channelCountMode === "max" ? 32 : clampedCh;
    const totalChannels = _MathMax(1, numIn * busCh + (outChTotal !== null ? outChTotal : numOut * busCh));
    const clampedParams = _isFinite(paramCount) && paramCount > 0 ? _MathFloor(paramCount) : 0;
    return (
      computeAudioSampleCount(totalChannels, AUDIO_WORKLET_NODE_SAMPLES_PER_CHANNEL) +
      computeAudioSampleCount(clampedParams, AUDIO_WORKLET_NODE_SAMPLES_PER_PARAM)
    );
  };
  let origAudioNodeChannelCountSet: ((value: unknown) => void) | undefined;
  let origAudioNodeChannelCountModeSet: ((value: unknown) => void) | undefined;

  if (typeof AudioNode !== "undefined") {
    const ccDesc = _ObjectGetOwnPropertyDescriptor(AudioNode.prototype, "channelCount");
    if (ccDesc?.get && ccDesc.set && ccDesc.configurable !== false) {
      const origGet = ccDesc.get;
      const origSet = ccDesc.set;
      origAudioNodeChannelCountSet = origSet;
      _ObjectDefineProperty(AudioNode.prototype, "channelCount", {
        configurable: false,
        enumerable: ccDesc.enumerable ?? true,
        get(this: AudioNode) {
          return _ReflectApply(origGet, this, []);
        },
        set(this: AudioNode, value: unknown) {
          const meta = _ReflectApply(_WeakMapGet, delayMeta, [this]) as DelayMeta | undefined;
          const wMeta = !meta ? (_ReflectApply(_WeakMapGet, workletMeta, [this]) as WorkletMeta | undefined) : undefined;
          if (!meta && !wMeta) {
            _ReflectApply(origSet, this, [value]);
            return;
          }
          const rawCc = _Number(value);
          // Per WebIDL, AudioNode.channelCount is `unsigned long` (ToUint32).
          const cc = _isFinite(rawCc) ? rawCc >>> 0 : rawCc;
          const nextSamples = meta
            ? computeDelaySamples(meta.maxDelayTime, meta.sampleRate, cc, meta.channelCountMode)
            : computeAudioWorkletSamples(
                wMeta!.numIn,
                wMeta!.numOut,
                wMeta!.outChTotal,
                cc,
                wMeta!.channelCountMode,
                wMeta!.paramCount,
              );
          const update = budget.prepareObjectUpdate(this, nextSamples, meta ? "DelayNode" : "AudioWorkletNode");
          try {
            _ReflectApply(origSet, this, [cc]);
            if (meta) meta.channelCount = cc;
            else wMeta!.channelCount = cc;
            update.commit();
          } catch (err) {
            update.rollback();
            throw err;
          }
        },
      });
    }
    const ccmDesc = _ObjectGetOwnPropertyDescriptor(AudioNode.prototype, "channelCountMode");
    if (ccmDesc?.get && ccmDesc.set && ccmDesc.configurable !== false) {
      const origModeGet = ccmDesc.get;
      const origModeSet = ccmDesc.set;
      origAudioNodeChannelCountModeSet = origModeSet;
      _ObjectDefineProperty(AudioNode.prototype, "channelCountMode", {
        configurable: false,
        enumerable: ccmDesc.enumerable ?? true,
        get(this: AudioNode) {
          return _ReflectApply(origModeGet, this, []);
        },
        set(this: AudioNode, value: unknown) {
          const meta = _ReflectApply(_WeakMapGet, delayMeta, [this]) as DelayMeta | undefined;
          const wMeta = !meta ? (_ReflectApply(_WeakMapGet, workletMeta, [this]) as WorkletMeta | undefined) : undefined;
          if (!meta && !wMeta) {
            _ReflectApply(origModeSet, this, [value]);
            return;
          }
          const mode = _String(value);
          // Per WebIDL §3.2.15, invalid enum values are silently ignored by native setters;
          // never shrink tracked budget unless a valid enum transition actually took effect.
          if (mode !== "max" && mode !== "clamped-max" && mode !== "explicit") {
            _ReflectApply(origModeSet, this, [mode]);
            return;
          }
          const nextSamples = meta
            ? computeDelaySamples(meta.maxDelayTime, meta.sampleRate, meta.channelCount, mode)
            : computeAudioWorkletSamples(
                wMeta!.numIn,
                wMeta!.numOut,
                wMeta!.outChTotal,
                wMeta!.channelCount,
                mode,
                wMeta!.paramCount,
              );
          const update = budget.prepareObjectUpdate(this, nextSamples, meta ? "DelayNode" : "AudioWorkletNode");
          try {
            _ReflectApply(origModeSet, this, [mode]);
            const actualMode = _String(_ReflectApply(origModeGet, this, []));
            if (actualMode === mode) {
              if (meta) meta.channelCountMode = actualMode;
              else wMeta!.channelCountMode = actualMode;
              update.commit();
            } else {
              update.rollback();
            }
          } catch (err) {
            update.rollback();
            throw err;
          }
        },
      });
    }
  }

  const clampDefaultDelayChannels = (node: DelayNode): void => {
    // Web Audio DelayNode defaults to channelCountMode="max", allowing a 32-channel upstream node
    // to expand the delay line 4x beyond DELAY_MIN_ACCOUNTED_CHANNELS. Set channelCountMode before
    // channelCount (separate try blocks) so native setters that reject channelCount while mode==="max"
    // cannot skip the mode switch.
    try {
      if (origAudioNodeChannelCountModeSet) {
        _ReflectApply(origAudioNodeChannelCountModeSet, node, ["clamped-max"]);
      }
    } catch {
      /* ignore if host mock lacks native setters */
    }
    try {
      if (origAudioNodeChannelCountSet) {
        _ReflectApply(origAudioNodeChannelCountSet, node, [DELAY_MIN_ACCOUNTED_CHANNELS]);
      }
    } catch {
      /* ignore if host mock lacks native setters */
    }
  };

  if (typeof BaseAudioContext !== "undefined") {
    const proto = BaseAudioContext.prototype as BaseAudioContext & {
      createFeedbackDelay?: (...args: unknown[]) => DelayNode;
      createVowelFilter?: (...args: unknown[]) => GainNode;
      adjustLength?: (...args: unknown[]) => AudioBuffer;
    };
    const origCreateDelayFn = _ObjectGetOwnPropertyDescriptor(proto, "createDelay")?.value as
      | ((maxDelayTime?: number) => DelayNode)
      | undefined;
    const origCreateGainFn = _ObjectGetOwnPropertyDescriptor(proto, "createGain")?.value as (() => GainNode) | undefined;
    const origCreateBiquadFn = _ObjectGetOwnPropertyDescriptor(proto, "createBiquadFilter")?.value as
      | (() => BiquadFilterNode)
      | undefined;
    const audioNodeProtoForSuperdough = typeof AudioNode !== "undefined" ? AudioNode.prototype : undefined;
    const origNodeConnectFn = audioNodeProtoForSuperdough
      ? (_ObjectGetOwnPropertyDescriptor(audioNodeProtoForSuperdough, "connect")?.value as ((...args: unknown[]) => unknown) | undefined)
      : undefined;
    const origNodeDisconnectFn = audioNodeProtoForSuperdough
      ? (_ObjectGetOwnPropertyDescriptor(audioNodeProtoForSuperdough, "disconnect")?.value as ((...args: unknown[]) => unknown) | undefined)
      : undefined;
    const gainNodeProto = typeof GainNode !== "undefined" ? GainNode.prototype : undefined;
    const origGainParamGet = gainNodeProto ? _ObjectGetOwnPropertyDescriptor(gainNodeProto, "gain")?.get : undefined;
    const delayNodeProto = typeof DelayNode !== "undefined" ? DelayNode.prototype : undefined;
    const origDelayTimeParamGet = delayNodeProto ? _ObjectGetOwnPropertyDescriptor(delayNodeProto, "delayTime")?.get : undefined;
    const biquadProto = typeof BiquadFilterNode !== "undefined" ? BiquadFilterNode.prototype : undefined;
    const origBiquadTypeSet = biquadProto ? _ObjectGetOwnPropertyDescriptor(biquadProto, "type")?.set : undefined;
    const origBiquadQGet = biquadProto ? _ObjectGetOwnPropertyDescriptor(biquadProto, "Q")?.get : undefined;
    const origBiquadFreqGet = biquadProto ? _ObjectGetOwnPropertyDescriptor(biquadProto, "frequency")?.get : undefined;
    const audioParamProtoForSuperdough = typeof AudioParam !== "undefined" ? AudioParam.prototype : undefined;
    const origParamValGet = audioParamProtoForSuperdough
      ? _ObjectGetOwnPropertyDescriptor(audioParamProtoForSuperdough, "value")?.get
      : undefined;
    const origParamValSet = audioParamProtoForSuperdough
      ? _ObjectGetOwnPropertyDescriptor(audioParamProtoForSuperdough, "value")?.set
      : undefined;
    const origParamSetValAtTime = audioParamProtoForSuperdough
      ? (_ObjectGetOwnPropertyDescriptor(audioParamProtoForSuperdough, "setValueAtTime")?.value as
          | ((value: number, startTime: number) => AudioParam)
          | undefined)
      : undefined;
    const safeConnect = (src: unknown, dst: unknown): unknown => {
      if (origNodeConnectFn) {
        try {
          return _ReflectApply(origNodeConnectFn, src, [dst]);
        } catch {
          /* fall back for lightweight mock nodes in unit tests */
        }
      }
      return (src as { connect: (d: unknown) => unknown }).connect(dst);
    };
    const safeDisconnect = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      if (origNodeDisconnectFn) {
        try {
          _ReflectApply(origNodeDisconnectFn, node, []);
          return;
        } catch {
          /* fall back for lightweight mock nodes */
        }
      }
      try {
        (node as { disconnect?: () => void }).disconnect?.();
      } catch {
        /* ignore */
      }
    };
    const readParam = (node: unknown, getter: (() => unknown) | undefined, prop: string): AudioParam => {
      if (getter) {
        try {
          return _ReflectApply(getter, node, []) as AudioParam;
        } catch {
          /* fall back for lightweight mock nodes */
        }
      }
      return (node as Record<string, unknown>)[prop] as AudioParam;
    };
    const getParamVal = (param: AudioParam): number => {
      if (origParamValGet) {
        try {
          return _Number(_ReflectApply(origParamValGet, param, []));
        } catch {
          /* fall back */
        }
      }
      return _Number(param.value);
    };
    const setParamVal = (param: AudioParam, value: number): void => {
      if (origParamValSet) {
        try {
          _ReflectApply(origParamValSet, param, [value]);
          return;
        } catch {
          /* fall back */
        }
      }
      param.value = value;
    };

    const cdDesc = _ObjectGetOwnPropertyDescriptor(proto, "createDelay");
    let guardedCreateDelay: ((this: BaseAudioContext, maxDelayTime?: unknown) => DelayNode) | undefined;
    if (cdDesc && typeof cdDesc.value === "function" && cdDesc.configurable !== false) {
      const origCreateDelay = cdDesc.value as (maxDelayTime?: number) => DelayNode;
      guardedCreateDelay = function (this: BaseAudioContext, maxDelayTime?: unknown) {
        const hasArg = arguments.length >= 1 && maxDelayTime !== undefined;
        const mdt = hasArg ? _Number(maxDelayTime) : 1;
        if (!_isFinite(mdt) || mdt > maxDelaySeconds) {
          throw new _RangeError(`DelayNode maxDelayTime (${mdt}s) exceeds maximum ${maxDelaySeconds}s.`);
        }
        const sr = readContextSampleRate(this);
        const samples = computeDelaySamples(mdt, sr, DELAY_MIN_ACCOUNTED_CHANNELS, "clamped-max");
        const rollback = budget.reserve(samples, "createDelay");
        try {
          const node = _ReflectApply(origCreateDelay, this, hasArg ? [mdt] : []) as DelayNode;
          clampDefaultDelayChannels(node);
          budget.commitObject(node, samples, rollback);
          _ReflectApply(_WeakMapSet, delayMeta, [
            node,
            { maxDelayTime: mdt, sampleRate: sr, channelCount: DELAY_MIN_ACCOUNTED_CHANNELS, channelCountMode: "clamped-max" },
          ]);
          return node;
        } catch (err) {
          rollback();
          throw err;
        }
      };
      _ObjectDefineProperty(proto, "createDelay", {
        configurable: false,
        writable: false,
        enumerable: cdDesc.enumerable ?? true,
        value: guardedCreateDelay,
      });
    }

    const cfdDesc = _ObjectGetOwnPropertyDescriptor(proto, "createFeedbackDelay");
    if (cfdDesc && typeof cfdDesc.value === "function" && cfdDesc.configurable !== false) {
      // Replace Superdough's `FeedbackDelayNode extends DelayNode` factory with a plain guarded
      // `DelayNode` builder so untrusted code can neither reach an unsealed `FeedbackDelayNode.prototype`
      // nor walk `Object.getPrototypeOf(FeedbackDelayNode)` to recover the raw unwrapped `NativeDelayNode`.
      const origCreateFeedbackDelay = cfdDesc.value as (...args: unknown[]) => DelayNode;
      _ObjectDefineProperty(proto, "createFeedbackDelay", {
        configurable: false,
        writable: false,
        enumerable: cfdDesc.enumerable ?? true,
        value(this: BaseAudioContext, wet: unknown = 0.5, time: unknown = 0.25, feedback: unknown = 0.5) {
          if (guardedCreateDelay && origCreateGainFn) {
            // Coerce and validate all AudioParam inputs BEFORE reserving DelayNode budget so
            // invalid/non-finite arguments throw cleanly without leaking budget.
            const wetNum = _MathAbs(_Number(wet));
            const timeNum = _Number(time);
            const fbNum = _MathMin(_MathAbs(_Number(feedback)), 0.995);
            if (!_isFinite(wetNum) || !_isFinite(timeNum) || !_isFinite(fbNum)) {
              throw new _TypeError("createFeedbackDelay requires finite numeric wet, time, and feedback arguments.");
            }
            const delayNode = _ReflectApply(guardedCreateDelay, this, []) as DelayNode & {
              feedbackGain?: GainNode;
              feedback?: AudioParam;
              delayGain?: GainNode;
              start?: (t: number) => void;
            };
            const delayTimeParam = readParam(delayNode, origDelayTimeParamGet, "delayTime");
            setParamVal(delayTimeParam, timeNum);
            const feedbackGain = _ReflectApply(origCreateGainFn, this, []) as GainNode;
            const fbGainParam = readParam(feedbackGain, origGainParamGet, "gain");
            setParamVal(fbGainParam, fbNum);
            const delayGain = _ReflectApply(origCreateGainFn, this, []) as GainNode;
            const delayGainParam = readParam(delayGain, origGainParamGet, "gain");
            setParamVal(delayGainParam, wetNum);
            safeConnect(delayNode, feedbackGain);
            safeConnect(delayNode, delayGain);
            safeConnect(feedbackGain, delayNode);
            _ObjectDefineProperty(delayNode, "feedbackGain", { value: feedbackGain, writable: true, configurable: true, enumerable: true });
            _ObjectDefineProperty(delayNode, "feedback", { value: fbGainParam, writable: true, configurable: true, enumerable: true });
            _ObjectDefineProperty(delayNode, "delayGain", { value: delayGain, writable: true, configurable: true, enumerable: true });
            _ObjectDefineProperty(delayNode, "connect", {
              value: (target: unknown) => safeConnect(delayGain, target),
              writable: true,
              configurable: true,
              enumerable: true,
            });
            _ObjectDefineProperty(delayNode, "start", {
              value: (t: unknown) => {
                const startT = _Number(t) + getParamVal(delayTimeParam);
                const val = getParamVal(delayGainParam);
                const setAtTimeFn = guardedParamSetValAtTime ?? origParamSetValAtTime;
                if (setAtTimeFn) {
                  try {
                    _ReflectApply(setAtTimeFn, delayGainParam, [val, startT]);
                    return;
                  } catch (err) {
                    // Propagate RangeError from AudioParam timeline budget enforcement instead of falling back.
                    if (err instanceof _RangeError) throw err;
                    /* fall back for mock AudioParam */
                  }
                }
                delayGainParam.setValueAtTime(val, startT);
              },
              writable: true,
              configurable: true,
              enumerable: true,
            });
            return delayNode;
          }
          // Fallback only for stripped unit-test mocks without createDelay/createGain.
          const sr = readContextSampleRate(this);
          const samples = computeDelaySamples(1, sr, DELAY_MIN_ACCOUNTED_CHANNELS, "clamped-max");
          const rollback = budget.reserve(samples, "createFeedbackDelay");
          try {
            const node = _ReflectApply(origCreateFeedbackDelay, this, arguments) as DelayNode;
            if (node && typeof node === "object") {
              if (budget.objectSamples(node) > 0) {
                rollback();
              } else {
                clampDefaultDelayChannels(node);
                budget.commitObject(node, samples, rollback);
                _ReflectApply(_WeakMapSet, delayMeta, [
                  node,
                  { maxDelayTime: 1, sampleRate: sr, channelCount: DELAY_MIN_ACCOUNTED_CHANNELS, channelCountMode: "clamped-max" },
                ]);
              }
            } else {
              rollback();
            }
            return node;
          } catch (err) {
            rollback();
            throw err;
          }
        },
      });
    }

    const cvfDesc = _ObjectGetOwnPropertyDescriptor(proto, "createVowelFilter");
    if (cvfDesc && typeof cvfDesc.value === "function" && cvfDesc.configurable !== false) {
      // Replace Superdough's `VowelNode extends GainNode` factory with a plain `GainNode` builder
      // so untrusted code cannot obtain and tamper with an unsealed `VowelNode.prototype` to
      // intercept `.connect()`/`.disconnect()` on the live host AudioContext.
      type VowelFormantDef = { readonly freqs: readonly number[]; readonly gains: readonly number[]; readonly qs: readonly number[] };
      const VOWEL_FORMANTS: Record<string, VowelFormantDef> = _ObjectCreate(null);
      VOWEL_FORMANTS.a = { freqs: [660, 1120, 2750, 3000, 3350], gains: [1, 0.5012, 0.0708, 0.0631, 0.0126], qs: [80, 90, 120, 130, 140] };
      VOWEL_FORMANTS.e = { freqs: [440, 1800, 2700, 3000, 3300], gains: [1, 0.1995, 0.1259, 0.1, 0.1], qs: [70, 80, 100, 120, 120] };
      VOWEL_FORMANTS.i = { freqs: [270, 1850, 2900, 3350, 3590], gains: [1, 0.0631, 0.0631, 0.0158, 0.0158], qs: [40, 90, 100, 120, 120] };
      VOWEL_FORMANTS.o = { freqs: [430, 820, 2700, 3000, 3300], gains: [1, 0.3162, 0.0501, 0.0794, 0.01995], qs: [40, 80, 100, 120, 120] };
      VOWEL_FORMANTS.u = { freqs: [370, 630, 2750, 3000, 3400], gains: [1, 0.1, 0.0708, 0.0316, 0.01995], qs: [40, 60, 100, 120, 120] };
      VOWEL_FORMANTS.ae = { freqs: [650, 1515, 2400, 3000, 3350], gains: [1, 0.5, 0.1008, 0.0631, 0.0126], qs: [80, 90, 120, 130, 140] };
      VOWEL_FORMANTS.aa = { freqs: [560, 900, 2570, 3000, 3300], gains: [1, 0.5, 0.0708, 0.0631, 0.0126], qs: [80, 90, 120, 130, 140] };
      VOWEL_FORMANTS.oe = { freqs: [500, 1430, 2300, 3000, 3300], gains: [1, 0.2, 0.0708, 0.0316, 0.01995], qs: [40, 60, 100, 120, 120] };
      VOWEL_FORMANTS.ue = { freqs: [250, 1750, 2150, 3200, 3300], gains: [1, 0.1, 0.0708, 0.0316, 0.01995], qs: [40, 60, 100, 120, 120] };
      VOWEL_FORMANTS.y = { freqs: [400, 1460, 2400, 3000, 3300], gains: [1, 0.2, 0.0708, 0.0316, 0.02995], qs: [40, 60, 100, 120, 120] };
      VOWEL_FORMANTS.uh = { freqs: [600, 1250, 2100, 3100, 3500], gains: [1, 0.3, 0.0608, 0.0316, 0.01995], qs: [40, 70, 100, 120, 130] };
      VOWEL_FORMANTS.un = { freqs: [500, 1240, 2280, 3000, 3500], gains: [1, 0.1, 0.1708, 0.0216, 0.02995], qs: [40, 60, 100, 120, 120] };
      VOWEL_FORMANTS.en = { freqs: [600, 1480, 2450, 3200, 3300], gains: [1, 0.15, 0.0708, 0.0316, 0.02995], qs: [40, 60, 100, 120, 120] };
      VOWEL_FORMANTS.an = { freqs: [700, 1050, 2500, 3000, 3300], gains: [1, 0.1, 0.0708, 0.0316, 0.02995], qs: [40, 60, 100, 120, 120] };
      VOWEL_FORMANTS.on = { freqs: [500, 1080, 2350, 3000, 3300], gains: [1, 0.1, 0.0708, 0.0316, 0.02995], qs: [40, 60, 100, 120, 120] };
      VOWEL_FORMANTS["æ"] = VOWEL_FORMANTS.ae;
      VOWEL_FORMANTS["ø"] = VOWEL_FORMANTS.oe;
      VOWEL_FORMANTS["ɑ"] = VOWEL_FORMANTS.aa;
      VOWEL_FORMANTS["å"] = VOWEL_FORMANTS.aa;
      VOWEL_FORMANTS["ö"] = VOWEL_FORMANTS.oe;
      VOWEL_FORMANTS["ü"] = VOWEL_FORMANTS.ue;
      VOWEL_FORMANTS["ı"] = VOWEL_FORMANTS.y;
      _ObjectDefineProperty(proto, "createVowelFilter", {
        configurable: false,
        writable: false,
        enumerable: cvfDesc.enumerable ?? true,
        value(this: BaseAudioContext, letter?: unknown) {
          const key = _String(letter);
          const formant = VOWEL_FORMANTS[key];
          if (!formant) {
            throw new _Error(`vowel: unknown vowel ${key}`);
          }
          if (!origCreateGainFn || !origCreateBiquadFn) {
            throw new _Error("Web Audio GainNode/BiquadFilterNode factory unavailable.");
          }
          const root = _ReflectApply(origCreateGainFn, this, []) as GainNode & {
            makeupGain?: GainNode | null;
            filters?: BiquadFilterNode[] | null;
            gains?: GainNode[] | null;
          };
          const makeupGain = _ReflectApply(origCreateGainFn, this, []) as GainNode;
          const filters: BiquadFilterNode[] = [];
          const gains: GainNode[] = [];
          for (let i = 0; i < 5; i++) {
            const g = _ReflectApply(origCreateGainFn, this, []) as GainNode;
            setParamVal(readParam(g, origGainParamGet, "gain"), formant.gains[i]);
            const f = _ReflectApply(origCreateBiquadFn, this, []) as BiquadFilterNode;
            if (origBiquadTypeSet) {
              try {
                _ReflectApply(origBiquadTypeSet, f, ["bandpass"]);
              } catch {
                f.type = "bandpass";
              }
            } else {
              f.type = "bandpass";
            }
            setParamVal(readParam(f, origBiquadQGet, "Q"), formant.qs[i]);
            setParamVal(readParam(f, origBiquadFreqGet, "frequency"), formant.freqs[i]);
            safeConnect(root, f);
            safeConnect(f, g);
            safeConnect(g, makeupGain);
            pushArr(filters, f);
            pushArr(gains, g);
          }
          setParamVal(readParam(makeupGain, origGainParamGet, "gain"), 8);
          _ObjectDefineProperty(root, "makeupGain", { value: makeupGain, writable: true, configurable: true, enumerable: true });
          _ObjectDefineProperty(root, "filters", { value: filters, writable: true, configurable: true, enumerable: true });
          _ObjectDefineProperty(root, "gains", { value: gains, writable: true, configurable: true, enumerable: true });
          _ObjectDefineProperty(root, "connect", {
            value: (target: unknown) => safeConnect(makeupGain, target),
            writable: true,
            configurable: true,
            enumerable: true,
          });
          _ObjectDefineProperty(root, "disconnect", {
            value: () => {
              safeDisconnect(makeupGain);
              for (let i = 0; i < filters.length; i++) safeDisconnect(filters[i]);
              for (let i = 0; i < gains.length; i++) safeDisconnect(gains[i]);
              safeDisconnect(root);
              root.makeupGain = null;
              root.filters = null;
              root.gains = null;
            },
            writable: true,
            configurable: true,
            enumerable: true,
          });
          return root;
        },
      });
    }
    void origCreateDelayFn;

    const adjDesc = _ObjectGetOwnPropertyDescriptor(proto, "adjustLength");
    if (adjDesc && typeof adjDesc.value === "function" && adjDesc.configurable !== false) {
      const origAdjustLength = adjDesc.value as (...args: unknown[]) => AudioBuffer;
      const audioBufProto = typeof AudioBuffer !== "undefined" ? AudioBuffer.prototype : undefined;
      const abSrGet = audioBufProto ? _ObjectGetOwnPropertyDescriptor(audioBufProto, "sampleRate")?.get : undefined;
      const abLenGet = audioBufProto ? _ObjectGetOwnPropertyDescriptor(audioBufProto, "length")?.get : undefined;
      const abChGet = audioBufProto ? _ObjectGetOwnPropertyDescriptor(audioBufProto, "numberOfChannels")?.get : undefined;
      _ObjectDefineProperty(proto, "adjustLength", {
        configurable: false,
        writable: false,
        enumerable: adjDesc.enumerable ?? true,
        value(this: BaseAudioContext, duration: unknown, buffer: unknown, speed?: unknown, offsetAmount?: unknown) {
          if (!buffer || typeof buffer !== "object") {
            throw new _TypeError("BaseAudioContext.adjustLength requires an AudioBuffer.");
          }
          const sr = abSrGet
            ? _Number(_ReflectApply(abSrGet, buffer, []))
            : _Number((buffer as { sampleRate?: unknown }).sampleRate);
          const len = abLenGet
            ? _Number(_ReflectApply(abLenGet, buffer, []))
            : _Number((buffer as { length?: unknown }).length);
          const ch = abChGet
            ? _Number(_ReflectApply(abChGet, buffer, []))
            : _Number((buffer as { numberOfChannels?: unknown }).numberOfChannels);
          if (
            !_isFinite(sr) ||
            sr < 3000 ||
            sr > 768_000 ||
            !_isFinite(len) ||
            len < 1 ||
            len > budget.maxSamples ||
            !_isFinite(ch) ||
            ch < 1 ||
            ch > 32
          ) {
            throw new _RangeError("BaseAudioContext.adjustLength buffer dimensions exceed safety limits.");
          }
          const maxDur = _MathMin(maxDelaySeconds, len / sr);
          const d = duration === undefined ? _MathMin(2, maxDur) : _Number(duration);
          const clampedDuration = _isFinite(d) ? _MathMax(0, _MathMin(maxDur, d)) : _MathMin(2, maxDur);
          const rawSpeed = speed === undefined ? 1 : _Number(speed);
          const safeSpeed = _isFinite(rawSpeed) && rawSpeed !== 0 ? _MathMax(-16, _MathMin(16, rawSpeed)) : 1;
          const rawOffset = offsetAmount === undefined ? 0 : _Number(offsetAmount);
          const safeOffset = _isFinite(rawOffset) ? _MathMax(0, _MathMin(1, rawOffset)) : 0;
          return _ReflectApply(origAdjustLength, this, [clampedDuration, buffer, safeSpeed, safeOffset]);
        },
      });
    }

    const cpwDesc = _ObjectGetOwnPropertyDescriptor(proto, "createPeriodicWave");
    if (cpwDesc && typeof cpwDesc.value === "function" && cpwDesc.configurable !== false) {
      const origCreatePeriodicWave = cpwDesc.value as (...args: unknown[]) => PeriodicWave;
      _ObjectDefineProperty(proto, "createPeriodicWave", {
        configurable: false,
        writable: false,
        enumerable: cpwDesc.enumerable ?? true,
        value(this: BaseAudioContext, real: unknown, imag: unknown, constraints?: unknown) {
          if (arguments.length < 2) return _ReflectApply(origCreatePeriodicWave, this, arguments);
          const cleanReal = sanitizePeriodicWaveSequence(real, "PeriodicWave real");
          const cleanImag = sanitizePeriodicWaveSequence(imag, "PeriodicWave imag");
          const lenOf = (v: unknown) => readTypedArrayLength(v) ?? (_ArrayIsArray(v) ? (v as unknown[]).length : 0);
          const samples = computeAudioSampleCount(2, _MathMax(lenOf(cleanReal), lenOf(cleanImag)));
          let fwd: unknown[];
          if (arguments.length >= 3 && isWebIdlObject(constraints)) {
            const cleanConstraints = _ObjectCreate(null) as Record<string, unknown>;
            const rec = constraints as Record<string, unknown>;
            const rawDisableNorm = rec.disableNormalization;
            if (rawDisableNorm !== undefined) cleanConstraints.disableNormalization = _Boolean(rawDisableNorm);
            fwd = [cleanReal, cleanImag, cleanConstraints];
          } else {
            fwd = [cleanReal, cleanImag];
          }
          const rollback = budget.reserve(samples, "createPeriodicWave");
          try {
            const wave = _ReflectApply(origCreatePeriodicWave, this, fwd) as PeriodicWave;
            budget.commit(wave, samples, rollback);
            return wave;
          } catch (err) {
            rollback();
            throw err;
          }
        },
      });
    }

    const ciirDesc = _ObjectGetOwnPropertyDescriptor(proto, "createIIRFilter");
    if (ciirDesc && typeof ciirDesc.value === "function" && ciirDesc.configurable !== false) {
      const origCreateIirFilter = ciirDesc.value as (...args: unknown[]) => IIRFilterNode;
      _ObjectDefineProperty(proto, "createIIRFilter", {
        configurable: false,
        writable: false,
        enumerable: ciirDesc.enumerable ?? true,
        value(this: BaseAudioContext, feedforward: unknown, feedback: unknown) {
          if (arguments.length < 2) return _ReflectApply(origCreateIirFilter, this, arguments);
          const cleanFf = sanitizeDoubleSequence(feedforward, MAX_IIR_FILTER_COEFFS, "IIRFilterNode feedforward");
          const cleanFb = sanitizeDoubleSequence(feedback, MAX_IIR_FILTER_COEFFS, "IIRFilterNode feedback");
          return _ReflectApply(origCreateIirFilter, this, [cleanFf, cleanFb]);
        },
      });
    }

    const cspDesc = _ObjectGetOwnPropertyDescriptor(proto, "createScriptProcessor");
    if (cspDesc && typeof cspDesc.value === "function" && cspDesc.configurable !== false) {
      const origCreateScriptProcessor = cspDesc.value as (...args: unknown[]) => ScriptProcessorNode;
      _ObjectDefineProperty(proto, "createScriptProcessor", {
        configurable: false,
        writable: false,
        enumerable: cspDesc.enumerable ?? true,
        value(this: BaseAudioContext, bufferSize?: unknown, numberOfInputChannels?: unknown, numberOfOutputChannels?: unknown) {
          const rawBuf = arguments.length >= 1 && bufferSize !== undefined ? _Number(bufferSize) : 0;
          const rawIn = arguments.length >= 2 && numberOfInputChannels !== undefined ? _Number(numberOfInputChannels) : 2;
          const rawOut = arguments.length >= 3 && numberOfOutputChannels !== undefined ? _Number(numberOfOutputChannels) : 2;
          if (!_isFinite(rawBuf) || rawBuf < 0 || rawBuf > 16384) {
            throw new _RangeError(`ScriptProcessorNode bufferSize (${rawBuf}) exceeds safety limits.`);
          }
          if (!_isFinite(rawIn) || rawIn < 0 || rawIn > 32 || !_isFinite(rawOut) || rawOut < 0 || rawOut > 32) {
            throw new _RangeError(`ScriptProcessorNode channel counts (${rawIn}, ${rawOut}) exceed safety limits.`);
          }
          const buf = rawBuf >>> 0;
          const inCh = rawIn >>> 0;
          const outCh = rawOut >>> 0;
          const effectiveBuf = buf === 0 ? 4096 : _MathMax(256, buf);
          const samples = computeAudioSampleCount(inCh + outCh, effectiveBuf) * SCRIPT_PROCESSOR_BUFFER_MULTIPLIER;
          const fwd =
            arguments.length >= 3
              ? [buf, inCh, outCh]
              : arguments.length === 2
                ? [buf, inCh]
                : arguments.length === 1
                  ? [buf]
                  : [];
          const rollback = budget.reserve(samples, "createScriptProcessor");
          try {
            const node = _ReflectApply(origCreateScriptProcessor, this, fwd) as ScriptProcessorNode;
            budget.commitObject(node, samples, rollback);
            return node;
          } catch (err) {
            rollback();
            throw err;
          }
        },
      });
    }

    const caDesc = _ObjectGetOwnPropertyDescriptor(proto, "createAnalyser");
    if (caDesc && typeof caDesc.value === "function" && caDesc.configurable !== false) {
      const origCreateAnalyser = caDesc.value as (...args: unknown[]) => AnalyserNode;
      _ObjectDefineProperty(proto, "createAnalyser", {
        configurable: false,
        writable: false,
        enumerable: caDesc.enumerable ?? true,
        value(this: BaseAudioContext) {
          const samples = 2048 * ANALYSER_FFT_SAMPLE_MULTIPLIER;
          const rollback = budget.reserve(samples, "createAnalyser");
          try {
            const node = _ReflectApply(origCreateAnalyser, this, arguments) as AnalyserNode;
            budget.commitObject(node, samples, rollback);
            return node;
          } catch (err) {
            rollback();
            throw err;
          }
        },
      });
    }

    const cpDesc = _ObjectGetOwnPropertyDescriptor(proto, "createPanner");
    if (cpDesc && typeof cpDesc.value === "function" && cpDesc.configurable !== false) {
      const origCreatePanner = cpDesc.value as (...args: unknown[]) => PannerNode;
      _ObjectDefineProperty(proto, "createPanner", {
        configurable: false,
        writable: false,
        enumerable: cpDesc.enumerable ?? true,
        value(this: BaseAudioContext) {
          const sr = readContextSampleRate(this);
          const node = _ReflectApply(origCreatePanner, this, arguments) as PannerNode;
          if (node && typeof node === "object") {
            _ReflectApply(_WeakMapSet, pannerState, [node, { isHrtf: false, sampleRate: sr }]);
          }
          return node;
        },
      });
    }
  }

  // --- PannerNode & PannerNode.prototype.panningModel (HRTF FFTConvolver & per-sampleRate HRTFDatabase caps) ---
  const reserveHrtfDatabase = (sampleRate: number, label: string): { commit: () => void; rollback: () => void } => {
    // Key by WebIDL float32 (`Math.fround`) rather than `Math.floor` to match Blink's
    // `HRTFDatabaseLoader::CreateAndLoadAsynchronouslyIfNecessary(float sample_rate)` LoaderMap,
    // preventing fractional sample rates (e.g. 3000 + i/1024) from collapsing into one bucket.
    const srKey = _isFinite(sampleRate) && sampleRate > 0 ? _MathFround(sampleRate) : 48_000;
    let entry = _ReflectApply(_MapGet, hrtfSampleRates, [srKey]) as
      | { pending: number; committed: boolean; rollback: () => void }
      | undefined;
    if (entry) {
      entry.pending++;
    } else {
      const currentRates = _MapSizeGet ? (_ReflectApply(_MapSizeGet, hrtfSampleRates, []) as number) : hrtfSampleRates.size;
      if (currentRates >= maxHrtfSampleRates) {
        throw new _RangeError(`${label} HRTF distinct sample rate limit (${maxHrtfSampleRates}) exceeded.`);
      }
      const dbRollback = budget.reserve(HRTF_DATABASE_SAMPLES, `${label} HRTFDatabase`);
      entry = { pending: 1, committed: false, rollback: dbRollback };
      _ReflectApply(_MapSet, hrtfSampleRates, [srKey, entry]);
    }
    let settled = false;
    return {
      commit() {
        if (settled) return;
        settled = true;
        entry!.committed = true;
        if (entry!.pending > 0) entry!.pending--;
      },
      rollback() {
        if (settled) return;
        settled = true;
        if (entry!.pending > 0) entry!.pending--;
        // Never delete `srKey` or refund `HRTF_DATABASE_SAMPLES` if any other call already
        // committed or still holds a pending reservation for this sample rate.
        if (!entry!.committed && entry!.pending === 0) {
          _ReflectApply(_MapDelete, hrtfSampleRates, [srKey]);
          entry!.rollback();
        }
      },
    };
  };

  const NativePannerNode = typeof PannerNode !== "undefined" ? PannerNode : undefined;
  if (NativePannerNode) {
    const pmDesc = _ObjectGetOwnPropertyDescriptor(NativePannerNode.prototype, "panningModel");
    if (pmDesc?.get && pmDesc.set && pmDesc.configurable !== false) {
      const origPmGet = pmDesc.get;
      const origPmSet = pmDesc.set;
      _ObjectDefineProperty(NativePannerNode.prototype, "panningModel", {
        configurable: false,
        enumerable: pmDesc.enumerable ?? true,
        get(this: PannerNode) {
          return _ReflectApply(origPmGet, this, []);
        },
        set(this: PannerNode, value: unknown) {
          const nextModel = _String(value);
          const st = _ReflectApply(_WeakMapGet, pannerState, [this]) as
            | { isHrtf: boolean; sampleRate: number }
            | undefined;
          const wasHrtf = st ? st.isHrtf : _ReflectApply(origPmGet, this, []) === "HRTF";
          if (nextModel === "HRTF" && !wasHrtf) {
            let sr = st?.sampleRate ?? 48_000;
            if (!st && audioNodeContextGet) {
              try {
                sr = readContextSampleRate(_ReflectApply(audioNodeContextGet, this, []));
              } catch {
                /* keep default */
              }
            }
            const dbReservation = reserveHrtfDatabase(sr, "PannerNode.panningModel");
            let update: ReturnType<typeof budget.prepareObjectUpdate>;
            try {
              update = budget.prepareObjectUpdate(this, HRTF_PANNER_NODE_SAMPLES, "PannerNode.panningModel");
            } catch (err) {
              dbReservation.rollback();
              throw err;
            }
            try {
              _ReflectApply(origPmSet, this, [nextModel]);
              dbReservation.commit();
              update.commit();
              if (st) {
                st.isHrtf = true;
              } else {
                _ReflectApply(_WeakMapSet, pannerState, [this, { isHrtf: true, sampleRate: sr }]);
              }
            } catch (err) {
              update.rollback();
              dbReservation.rollback();
              throw err;
            }
            return;
          }
          _ReflectApply(origPmSet, this, [nextModel]);
          // Per WebIDL §3.2.15, assigning an invalid enum value (anything other than "equalpower" or "HRTF")
          // is silently ignored by Blink and leaves native HRTFPanner buffers allocated. Only release when
          // the transition to "equalpower" actually took effect.
          if (nextModel === "equalpower" && wasHrtf) {
            let actualModel: unknown = "HRTF";
            try {
              actualModel = _ReflectApply(origPmGet, this, []);
            } catch {
              actualModel = "HRTF";
            }
            if (actualModel !== "HRTF") {
              budget.releaseObject(this);
              if (st) st.isHrtf = false;
            }
          }
        },
      });
    }

    const CappedPannerNode: typeof PannerNode = new _Proxy(NativePannerNode, {
      construct(target, argArray, newTarget): PannerNode {
        const nt = newTarget === CappedPannerNode ? target : newTarget;
        if (argArray.length < 1) return _ReflectConstruct(target, argArray, nt) as PannerNode;
        const ctx = argArray[0];
        const sr = readContextSampleRate(ctx);
        let isHrtf = false;
        let fwd: unknown[] = [ctx];
        const rawOpts = argArray[1];
        if (argArray.length >= 2 && rawOpts !== undefined && rawOpts !== null) {
          if (!isWebIdlObject(rawOpts)) {
            throw new _TypeError("Failed to construct 'PannerNode': The provided value is not of type 'PannerOptions'.");
          }
          const rec = rawOpts as Record<string, unknown>;
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          const rawPm = rec.panningModel;
          if (rawPm !== undefined) {
            const pm = _String(rawPm);
            clean.panningModel = pm;
            isHrtf = pm === "HRTF";
          }
          const rawDm = rec.distanceModel;
          if (rawDm !== undefined) clean.distanceModel = _String(rawDm);
          const pannerNumKeys = [
            "positionX",
            "positionY",
            "positionZ",
            "orientationX",
            "orientationY",
            "orientationZ",
            "refDistance",
            "maxDistance",
            "rolloffFactor",
            "coneInnerAngle",
            "coneOuterAngle",
            "coneOuterGain",
          ] as const;
          for (let pki = 0; pki < pannerNumKeys.length; pki++) {
            const numKey = pannerNumKeys[pki];
            const rawNum = rec[numKey];
            if (rawNum !== undefined) clean[numKey] = _Number(rawNum);
          }
          sanitizeAudioNodeOptions(rec, clean);
          fwd = [ctx, clean];
        }
        if (!isHrtf) {
          const node = _ReflectConstruct(target, fwd, nt) as PannerNode;
          _ReflectApply(_WeakMapSet, pannerState, [node, { isHrtf: false, sampleRate: sr }]);
          return node;
        }
        // Resolve `newTarget.prototype` BEFORE reserving the HRTF database so a hostile
        // `newTarget.prototype` getter cannot re-enter `PannerNode` construction while a
        // provisional `hrtfSampleRates` reservation is in flight.
        let customProto: object | null = null;
        if (nt !== target) {
          const rawProto = (nt as { prototype?: unknown }).prototype;
          if (rawProto && (typeof rawProto === "object" || typeof rawProto === "function")) {
            customProto = rawProto as object;
          }
        }
        const dbReservation = reserveHrtfDatabase(sr, "PannerNode");
        let nodeRollback: () => void;
        try {
          nodeRollback = budget.reserve(HRTF_PANNER_NODE_SAMPLES, "PannerNode");
        } catch (err) {
          dbReservation.rollback();
          throw err;
        }
        try {
          const node = _ReflectConstruct(target, fwd, target) as PannerNode;
          if (customProto && customProto !== target.prototype) {
            _ObjectSetPrototypeOf(node, customProto);
          }
          dbReservation.commit();
          budget.commitObject(node, HRTF_PANNER_NODE_SAMPLES, nodeRollback);
          _ReflectApply(_WeakMapSet, pannerState, [node, { isHrtf: true, sampleRate: sr }]);
          return node;
        } catch (err) {
          nodeRollback();
          dbReservation.rollback();
          throw err;
        }
      },
    });
    const pCtorDesc = _ObjectGetOwnPropertyDescriptor(NativePannerNode.prototype, "constructor");
    if (!pCtorDesc || pCtorDesc.configurable !== false) {
      _ObjectDefineProperty(NativePannerNode.prototype, "constructor", {
        value: CappedPannerNode,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const pGDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "PannerNode");
    if (!pGDesc || pGDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "PannerNode", {
        value: CappedPannerNode,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }

  const NativeDelayNode = typeof DelayNode !== "undefined" ? DelayNode : undefined;
  if (NativeDelayNode) {
    const CappedDelayNode: typeof DelayNode = new _Proxy(NativeDelayNode, {
      construct(target, argArray, newTarget): DelayNode {
        const nt = newTarget === CappedDelayNode ? target : newTarget;
        if (argArray.length < 1) return _ReflectConstruct(target, argArray, nt) as DelayNode;
        const ctx = argArray[0];
        const sr = readContextSampleRate(ctx);
        let mdt = 1;
        let chCount: number | undefined;
        let fwd: unknown[];
        let mode = "clamped-max";
        const rawOpts = argArray[1];
        if (argArray.length < 2 || rawOpts === undefined || rawOpts === null) {
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          clean.channelCount = DELAY_MIN_ACCOUNTED_CHANNELS;
          clean.channelCountMode = "clamped-max";
          chCount = DELAY_MIN_ACCOUNTED_CHANNELS;
          fwd = [ctx, clean];
        } else if (typeof rawOpts === "object" || typeof rawOpts === "function") {
          const rec = rawOpts as unknown as Record<string, unknown>;
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          const rawMdt = rec.maxDelayTime;
          if (rawMdt !== undefined) {
            mdt = _Number(rawMdt);
            if (!_isFinite(mdt) || mdt > maxDelaySeconds) {
              throw new _RangeError(`DelayNode maxDelayTime (${mdt}s) exceeds maximum ${maxDelaySeconds}s.`);
            }
            clean.maxDelayTime = mdt;
          }
          const rawDelayTime = rec.delayTime;
          if (rawDelayTime !== undefined) clean.delayTime = _Number(rawDelayTime);
          chCount = sanitizeAudioNodeOptions(rec, clean);
          if (clean.channelCountMode !== undefined) {
            mode = clean.channelCountMode as string;
          } else {
            clean.channelCountMode = "clamped-max";
          }
          if (clean.channelCount === undefined && mode === "clamped-max") {
            clean.channelCount = DELAY_MIN_ACCOUNTED_CHANNELS;
            chCount = DELAY_MIN_ACCOUNTED_CHANNELS;
          }
          fwd = [ctx, clean];
        } else {
          throw new _TypeError("Failed to construct 'DelayNode': The provided value is not of type 'DelayOptions'.");
        }
        const effectiveCh = chCount ?? DELAY_MIN_ACCOUNTED_CHANNELS;
        const samples = computeDelaySamples(mdt, sr, effectiveCh, mode);
        const rollback = budget.reserve(samples, "DelayNode");
        try {
          const node = _ReflectConstruct(target, fwd, nt) as DelayNode;
          budget.commitObject(node, samples, rollback);
          _ReflectApply(_WeakMapSet, delayMeta, [
            node,
            { maxDelayTime: mdt, sampleRate: sr, channelCount: effectiveCh, channelCountMode: mode },
          ]);
          return node;
        } catch (err) {
          rollback();
          throw err;
        }
      },
    });
    const ctorDesc = _ObjectGetOwnPropertyDescriptor(NativeDelayNode.prototype, "constructor");
    if (!ctorDesc || ctorDesc.configurable !== false) {
      _ObjectDefineProperty(NativeDelayNode.prototype, "constructor", {
        value: CappedDelayNode,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const gDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "DelayNode");
    if (!gDesc || gDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "DelayNode", {
        value: CappedDelayNode,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }

  // --- ConvolverNode & ConvolverNode.prototype.buffer (FFT partition multiplier accounting) ---

  const NativeConvolverNode = typeof ConvolverNode !== "undefined" ? ConvolverNode : undefined;
  if (NativeConvolverNode) {
    const bufDesc = _ObjectGetOwnPropertyDescriptor(NativeConvolverNode.prototype, "buffer");
    if (bufDesc?.get && bufDesc.set && bufDesc.configurable !== false) {
      const origGet = bufDesc.get;
      const origSet = bufDesc.set;
      _ObjectDefineProperty(NativeConvolverNode.prototype, "buffer", {
        configurable: false,
        enumerable: bufDesc.enumerable ?? true,
        get(this: ConvolverNode) {
          return _ReflectApply(origGet, this, []);
        },
        set(this: ConvolverNode, value: AudioBuffer | null) {
          let samples: number;
          let update: ReturnType<typeof budget.prepareObjectUpdate>;
          try {
            samples = value ? readAudioBufferSamples(value) * CONVOLVER_IR_SAMPLE_MULTIPLIER : 0;
            update = budget.prepareObjectUpdate(this, samples, "ConvolverNode");
          } catch (err) {
            onConvolverBufferError?.(this, err);
            throw err;
          }
          try {
            _ReflectApply(origSet, this, [value]);
            update.commit();
            onConvolverBufferSet?.(this, value);
          } catch (err) {
            update.rollback();
            onConvolverBufferError?.(this, err);
            throw err;
          }
        },
      });
    }

    const CappedConvolverNode: typeof ConvolverNode = new _Proxy(NativeConvolverNode, {
      construct(target, argArray, newTarget): ConvolverNode {
        const nt = newTarget === CappedConvolverNode ? target : newTarget;
        if (argArray.length < 2 || !isWebIdlObject(argArray[1])) {
          return _ReflectConstruct(target, argArray, nt) as ConvolverNode;
        }
        const ctx = argArray[0];
        const rec = argArray[1] as Record<string, unknown>;
        const clean = _ObjectCreate(null) as Record<string, unknown>;
        let buf: unknown = undefined;
        const rawBuf = rec.buffer;
        if (rawBuf !== undefined) {
          buf = rawBuf;
          clean.buffer = buf;
        }
        const rawDisableNorm = rec.disableNormalization;
        if (rawDisableNorm !== undefined) clean.disableNormalization = _Boolean(rawDisableNorm);
        sanitizeAudioNodeOptions(rec, clean);
        const samples = buf ? readAudioBufferSamples(buf) * CONVOLVER_IR_SAMPLE_MULTIPLIER : 0;
        const rollback = budget.reserve(samples, "ConvolverNode");
        try {
          const node = _ReflectConstruct(target, [ctx, clean], nt) as ConvolverNode;
          budget.commitObject(node, samples, rollback);
          if (buf != null) onConvolverBufferSet?.(node, buf as AudioBuffer);
          return node;
        } catch (err) {
          rollback();
          throw err;
        }
      },
    });
    const ctorDesc = _ObjectGetOwnPropertyDescriptor(NativeConvolverNode.prototype, "constructor");
    if (!ctorDesc || ctorDesc.configurable !== false) {
      _ObjectDefineProperty(NativeConvolverNode.prototype, "constructor", {
        value: CappedConvolverNode,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const gDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "ConvolverNode");
    if (!gDesc || gDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "ConvolverNode", {
        value: CappedConvolverNode,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }

  // --- WaveShaperNode & WaveShaperNode.prototype.curve ---

  const NativeWaveShaperNode = typeof WaveShaperNode !== "undefined" ? WaveShaperNode : undefined;
  if (NativeWaveShaperNode) {
    const checkCurveSamples = (value: unknown): number => {
      if (value == null) return 0;
      const len = readTypedArrayLength(value);
      if (len === null) return 0;
      if (len > maxWaveShaperCurveLength) {
        throw new _RangeError(`WaveShaperNode curve length (${len}) exceeds maximum ${maxWaveShaperCurveLength}.`);
      }
      return len;
    };

    const curveDesc = _ObjectGetOwnPropertyDescriptor(NativeWaveShaperNode.prototype, "curve");
    if (curveDesc?.get && curveDesc.set && curveDesc.configurable !== false) {
      const origGet = curveDesc.get;
      const origSet = curveDesc.set;
      _ObjectDefineProperty(NativeWaveShaperNode.prototype, "curve", {
        configurable: false,
        enumerable: curveDesc.enumerable ?? true,
        get(this: WaveShaperNode) {
          return _ReflectApply(origGet, this, []);
        },
        set(this: WaveShaperNode, value: Float32Array | null) {
          const samples = checkCurveSamples(value);
          const update = budget.prepareObjectUpdate(this, samples, "WaveShaperNode");
          try {
            _ReflectApply(origSet, this, [value]);
            update.commit();
          } catch (err) {
            update.rollback();
            throw err;
          }
        },
      });
    }

    const CappedWaveShaperNode: typeof WaveShaperNode = new _Proxy(NativeWaveShaperNode, {
      construct(target, argArray, newTarget): WaveShaperNode {
        const nt = newTarget === CappedWaveShaperNode ? target : newTarget;
        if (argArray.length < 2 || !isWebIdlObject(argArray[1])) {
          return _ReflectConstruct(target, argArray, nt) as WaveShaperNode;
        }
        const ctx = argArray[0];
        const rec = argArray[1] as Record<string, unknown>;
        const clean = _ObjectCreate(null) as Record<string, unknown>;
        let curveVal: unknown = undefined;
        const rawCurve = rec.curve;
        if (rawCurve !== undefined) {
          // WaveShaperOptions.curve accepts WebIDL `sequence<float>` (TypedArray, Array, or iterable);
          // single-pass copy enforces maxWaveShaperCurveLength and blocks array/iterable bypasses & TOCTOU.
          curveVal =
            rawCurve === null
              ? null
              : sanitizeFloat32Sequence(rawCurve, maxWaveShaperCurveLength, "WaveShaperNode curve");
          clean.curve = curveVal;
        }
        const rawOversample = rec.oversample;
        if (rawOversample !== undefined) clean.oversample = _String(rawOversample);
        sanitizeAudioNodeOptions(rec, clean);
        const samples = checkCurveSamples(curveVal);
        const rollback = budget.reserve(samples, "WaveShaperNode");
        try {
          const node = _ReflectConstruct(target, [ctx, clean], nt) as WaveShaperNode;
          budget.commitObject(node, samples, rollback);
          return node;
        } catch (err) {
          rollback();
          throw err;
        }
      },
    });
    const ctorDesc = _ObjectGetOwnPropertyDescriptor(NativeWaveShaperNode.prototype, "constructor");
    if (!ctorDesc || ctorDesc.configurable !== false) {
      _ObjectDefineProperty(NativeWaveShaperNode.prototype, "constructor", {
        value: CappedWaveShaperNode,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const gDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "WaveShaperNode");
    if (!gDesc || gDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "WaveShaperNode", {
        value: CappedWaveShaperNode,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }

  // --- AnalyserNode & AnalyserNode.prototype.fftSize ---

  const NativeAnalyserNode = typeof AnalyserNode !== "undefined" ? AnalyserNode : undefined;
  if (NativeAnalyserNode) {
    const computeAnalyserSamples = (fftSize: number): number => {
      if (!_isFinite(fftSize) || fftSize < 0 || fftSize > 32768) {
        throw new _RangeError(`AnalyserNode fftSize (${fftSize}) exceeds maximum 32768.`);
      }
      return _MathMax(32, fftSize >>> 0) * ANALYSER_FFT_SAMPLE_MULTIPLIER;
    };

    const fftDesc = _ObjectGetOwnPropertyDescriptor(NativeAnalyserNode.prototype, "fftSize");
    if (fftDesc?.get && fftDesc.set && fftDesc.configurable !== false) {
      const origGet = fftDesc.get;
      const origSet = fftDesc.set;
      _ObjectDefineProperty(NativeAnalyserNode.prototype, "fftSize", {
        configurable: false,
        enumerable: fftDesc.enumerable ?? true,
        get(this: AnalyserNode) {
          return _ReflectApply(origGet, this, []);
        },
        set(this: AnalyserNode, value: unknown) {
          const sz = _Number(value);
          const samples = computeAnalyserSamples(sz);
          const cleanSize = sz >>> 0;
          const update = budget.prepareObjectUpdate(this, samples, "AnalyserNode");
          try {
            _ReflectApply(origSet, this, [cleanSize]);
            update.commit();
          } catch (err) {
            update.rollback();
            throw err;
          }
        },
      });
    }

    const CappedAnalyserNode: typeof AnalyserNode = new _Proxy(NativeAnalyserNode, {
      construct(target, argArray, newTarget): AnalyserNode {
        const nt = newTarget === CappedAnalyserNode ? target : newTarget;
        if (argArray.length < 1) return _ReflectConstruct(target, argArray, nt) as AnalyserNode;
        const ctx = argArray[0];
        let fftSize = 2048;
        let fwd: unknown[];
        const rawOpts = argArray[1];
        if (argArray.length >= 2 && isWebIdlObject(rawOpts)) {
          const rec = rawOpts as Record<string, unknown>;
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          const rawFftSize = rec.fftSize;
          if (rawFftSize !== undefined) {
            fftSize = _Number(rawFftSize);
            clean.fftSize = _isFinite(fftSize) && fftSize >= 0 && fftSize <= 32768 ? fftSize >>> 0 : fftSize;
          }
          const rawMinDb = rec.minDecibels;
          if (rawMinDb !== undefined) clean.minDecibels = _Number(rawMinDb);
          const rawMaxDb = rec.maxDecibels;
          if (rawMaxDb !== undefined) clean.maxDecibels = _Number(rawMaxDb);
          const rawSmooth = rec.smoothingTimeConstant;
          if (rawSmooth !== undefined) clean.smoothingTimeConstant = _Number(rawSmooth);
          sanitizeAudioNodeOptions(rec, clean);
          fwd = [ctx, clean];
        } else {
          fwd = argArray.length >= 2 ? [ctx, rawOpts] : [ctx];
        }
        const samples = computeAnalyserSamples(fftSize);
        const rollback = budget.reserve(samples, "AnalyserNode");
        try {
          const node = _ReflectConstruct(target, fwd, nt) as AnalyserNode;
          budget.commitObject(node, samples, rollback);
          return node;
        } catch (err) {
          rollback();
          throw err;
        }
      },
    });
    const ctorDesc = _ObjectGetOwnPropertyDescriptor(NativeAnalyserNode.prototype, "constructor");
    if (!ctorDesc || ctorDesc.configurable !== false) {
      _ObjectDefineProperty(NativeAnalyserNode.prototype, "constructor", {
        value: CappedAnalyserNode,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const gDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "AnalyserNode");
    if (!gDesc || gDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "AnalyserNode", {
        value: CappedAnalyserNode,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }

  // --- AudioParam.prototype timeline scheduling (curve & scalar events) / cancellation ---

  if (typeof AudioParam !== "undefined") {
    type ParamCurveEvent = { startTime: number; samples: number };
    type ParamScheduleState = {
      curves: ParamCurveEvent[];
      curveSamples: number;
      scalarTimes: number[];
    };
    const paramSchedules = new _WeakMap<object, ParamScheduleState>();
    const scalarBudgetSamples = (count: number): number =>
      count <= 0
        ? 0
        : // Most params are one note's envelope with a few events. Charging each a full block
          // used up the budget of a finished song and dropped its later notes.
          (count <= AUDIOPARAM_SCALAR_EVENT_BLOCK
            ? _MathCeil(count / 4) * 4
            : _MathCeil(count / AUDIOPARAM_SCALAR_EVENT_BLOCK) * AUDIOPARAM_SCALAR_EVENT_BLOCK) *
          AUDIOPARAM_SCALAR_EVENT_SAMPLES;

    const svcDesc = _ObjectGetOwnPropertyDescriptor(AudioParam.prototype, "setValueCurveAtTime");
    if (svcDesc && typeof svcDesc.value === "function" && svcDesc.configurable !== false) {
      const origSetValueCurve = svcDesc.value as (
        this: AudioParam,
        values: Float32Array | number[],
        startTime: number,
        duration: number,
      ) => AudioParam;
      _ObjectDefineProperty(AudioParam.prototype, "setValueCurveAtTime", {
        configurable: false,
        writable: false,
        enumerable: svcDesc.enumerable ?? true,
        value(this: AudioParam, values: unknown, startTime: unknown, duration: unknown) {
          if (arguments.length < 3 || !this || typeof this !== "object") {
            return _ReflectApply(origSetValueCurve, this, arguments);
          }
          const cleanValues = sanitizeFloat32Sequence(values, maxParamCurveLength, "AudioParam.setValueCurveAtTime");
          const start = _Number(startTime);
          const dur = _Number(duration);
          const samples = readTypedArrayLength(cleanValues) ?? 0;
          let st = _ReflectApply(_WeakMapGet, paramSchedules, [this]) as ParamScheduleState | undefined;
          if (samples > 0 && st && st.curves.length >= maxParamCurveEvents) {
            throw new _RangeError(
              `AudioParam.setValueCurveAtTime exceeds maximum scheduled curve events (${maxParamCurveEvents}).`,
            );
          }
          const nextTotal = (st ? st.curveSamples : 0) + samples + scalarBudgetSamples(st ? st.scalarTimes.length : 0);
          const update = budget.prepareObjectUpdate(this, nextTotal, "AudioParam.setValueCurveAtTime");
          try {
            const ret = _ReflectApply(origSetValueCurve, this, [cleanValues, start, dur]);
            update.commit();
            if (samples > 0) {
              if (!st) {
                st = { curves: [], curveSamples: 0, scalarTimes: [] };
                _ReflectApply(_WeakMapSet, paramSchedules, [this, st]);
              }
              pushArr(st.curves, { startTime: start, samples });
              st.curveSamples += samples;
            }
            return ret;
          } catch (err) {
            update.rollback();
            throw err;
          }
        },
      });
    }

    const wrapScalarSchedule = (
      method: "setValueAtTime" | "linearRampToValueAtTime" | "exponentialRampToValueAtTime" | "setTargetAtTime",
      arity: 2 | 3,
    ) => {
      const desc = _ObjectGetOwnPropertyDescriptor(AudioParam.prototype, method);
      if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
      const orig = desc.value as (...args: unknown[]) => AudioParam;
      const wrapped = function (this: AudioParam, a0: unknown, a1: unknown, a2?: unknown) {
        if (arguments.length < arity || !this || typeof this !== "object") {
          return _ReflectApply(orig, this, arguments);
        }
        const v = _Number(a0);
        const t = _Number(a1);
        const fwd = arity === 3 ? [v, t, _Number(a2)] : [v, t];
        const st = _ReflectApply(_WeakMapGet, paramSchedules, [this]) as ParamScheduleState | undefined;
        const prevScalar = st ? st.scalarTimes.length : 0;
        if (prevScalar >= maxParamTimelineEvents) {
          throw new _RangeError(
            `AudioParam.${method} exceeds maximum scheduled timeline events (${maxParamTimelineEvents}).`,
          );
        }
        const nextScalar = prevScalar + 1;
        const prevScalarBudget = scalarBudgetSamples(prevScalar);
        const nextScalarBudget = scalarBudgetSamples(nextScalar);
        const update =
          nextScalarBudget !== prevScalarBudget
            ? budget.prepareObjectUpdate(this, (st ? st.curveSamples : 0) + nextScalarBudget, `AudioParam.${method}`)
            : null;
        try {
          const ret = _ReflectApply(orig, this, fwd);
          update?.commit();
          if (st) {
            pushArr(st.scalarTimes, t);
          } else {
            _ReflectApply(_WeakMapSet, paramSchedules, [
              this,
              {
                curves: [],
                curveSamples: 0,
                scalarTimes: [t],
              },
            ]);
          }
          return ret;
        } catch (err) {
          update?.rollback();
          throw err;
        }
      };
      if (method === "setValueAtTime") {
        guardedParamSetValAtTime = wrapped as (this: AudioParam, value: number, startTime: number) => AudioParam;
      }
      _ObjectDefineProperty(AudioParam.prototype, method, {
        configurable: false,
        writable: false,
        enumerable: desc.enumerable ?? true,
        value: wrapped,
      });
    };
    wrapScalarSchedule("setValueAtTime", 2);
    wrapScalarSchedule("linearRampToValueAtTime", 2);
    wrapScalarSchedule("exponentialRampToValueAtTime", 2);
    wrapScalarSchedule("setTargetAtTime", 3);

    const wrapParamCancel = (method: "cancelScheduledValues" | "cancelAndHoldAtTime", strictAfter: boolean) => {
      const desc = _ObjectGetOwnPropertyDescriptor(AudioParam.prototype, method);
      if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
      const origCancel = desc.value as (this: AudioParam, cancelTime: number) => AudioParam;
      _ObjectDefineProperty(AudioParam.prototype, method, {
        configurable: false,
        writable: false,
        enumerable: desc.enumerable ?? true,
        value(this: AudioParam, cancelTime: unknown) {
          if (arguments.length < 1 || !this || typeof this !== "object") {
            return _ReflectApply(origCancel, this, arguments);
          }
          const t = _Number(cancelTime);
          if (strictAfter && _isFinite(t)) {
            const st = _ReflectApply(_WeakMapGet, paramSchedules, [this]) as ParamScheduleState | undefined;
            if (st && (st.curves.length > 0 || st.scalarTimes.length > 0)) {
              const keptCurves: ParamCurveEvent[] = [];
              let remainingCurve = 0;
              for (let i = 0; i < st.curves.length; i++) {
                const ev = st.curves[i];
                if (!(ev.startTime > t)) {
                  pushArr(keptCurves, ev);
                  remainingCurve += ev.samples;
                }
              }
              const keptTimes: number[] = [];
              for (let i = 0; i < st.scalarTimes.length; i++) {
                const evTime = st.scalarTimes[i];
                if (!(evTime > t)) {
                  pushArr(keptTimes, evTime);
                }
              }
              // cancelAndHoldAtTime(t) truncates an active ramp or inserts a hold event at `t`
              // in Blink's AudioParamTimeline::events_. Account for that retained hold event
              // before invoking native cancel so repeated schedule+cancelAndHold pairs stay bounded.
              let hasScalarAtT = false;
              for (let i = 0; i < keptTimes.length; i++) {
                if (keptTimes[i] === t) {
                  hasScalarAtT = true;
                  break;
                }
              }
              const nextScalarCount = keptTimes.length + (hasScalarAtT ? 0 : 1);
              if (nextScalarCount > maxParamTimelineEvents) {
                throw new _RangeError(
                  `AudioParam.${method} exceeds maximum scheduled timeline events (${maxParamTimelineEvents}).`,
                );
              }
              const nextTotal = remainingCurve + scalarBudgetSamples(nextScalarCount);
              const update = budget.prepareObjectUpdate(this, nextTotal, `AudioParam.${method}`);
              try {
                const ret = _ReflectApply(origCancel, this, [t]);
                if (!hasScalarAtT) pushArr(keptTimes, t);
                st.curves = keptCurves;
                st.curveSamples = remainingCurve;
                st.scalarTimes = keptTimes;
                update.commit();
                return ret;
              } catch (err) {
                update.rollback();
                throw err;
              }
            }
          }
          const ret = _ReflectApply(origCancel, this, [t]);
          const st = _ReflectApply(_WeakMapGet, paramSchedules, [this]) as ParamScheduleState | undefined;
          if (st && _isFinite(t)) {
            let changed = false;
            if (st.curves.length > 0) {
              const kept: ParamCurveEvent[] = [];
              let remainingCurve = 0;
              for (let i = 0; i < st.curves.length; i++) {
                const ev = st.curves[i];
                const cancelled = strictAfter ? ev.startTime > t : ev.startTime >= t;
                if (!cancelled) {
                  pushArr(kept, ev);
                  remainingCurve += ev.samples;
                }
              }
              if (kept.length !== st.curves.length) {
                st.curves = kept;
                st.curveSamples = remainingCurve;
                changed = true;
              }
            }
            if (st.scalarTimes.length > 0) {
              const keptTimes: number[] = [];
              for (let i = 0; i < st.scalarTimes.length; i++) {
                const evTime = st.scalarTimes[i];
                const cancelled = strictAfter ? evTime > t : evTime >= t;
                if (!cancelled) {
                  pushArr(keptTimes, evTime);
                }
              }
              if (keptTimes.length !== st.scalarTimes.length) {
                st.scalarTimes = keptTimes;
                changed = true;
              }
            }
            if (changed) {
              const nextTotal = st.curveSamples + scalarBudgetSamples(st.scalarTimes.length);
              if (st.curves.length === 0 && st.scalarTimes.length === 0) {
                _ReflectApply(_WeakMapDelete, paramSchedules, [this]);
              }
              budget.prepareObjectUpdate(this, nextTotal, "AudioParam").commit();
            }
          }
          return ret;
        },
      });
    };
    wrapParamCancel("cancelScheduledValues", false);
    wrapParamCancel("cancelAndHoldAtTime", true);
  }

  // --- PeriodicWave constructor ---

  const NativePeriodicWave = typeof PeriodicWave !== "undefined" ? PeriodicWave : undefined;
  if (NativePeriodicWave) {
    const CappedPeriodicWave: typeof PeriodicWave = new _Proxy(NativePeriodicWave, {
      construct(target, argArray, newTarget): PeriodicWave {
        const nt = newTarget === CappedPeriodicWave ? target : newTarget;
        if (argArray.length >= 2 && isWebIdlObject(argArray[1])) {
          const rec = argArray[1] as Record<string, unknown>;
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          const rawReal = rec.real;
          if (rawReal !== undefined) clean.real = sanitizePeriodicWaveSequence(rawReal, "PeriodicWave real");
          const rawImag = rec.imag;
          if (rawImag !== undefined) clean.imag = sanitizePeriodicWaveSequence(rawImag, "PeriodicWave imag");
          const rawDisableNorm = rec.disableNormalization;
          if (rawDisableNorm !== undefined) clean.disableNormalization = _Boolean(rawDisableNorm);
          const lenOf = (v: unknown) => readTypedArrayLength(v) ?? (_ArrayIsArray(v) ? (v as unknown[]).length : 0);
          const samples = computeAudioSampleCount(2, _MathMax(lenOf(clean.real), lenOf(clean.imag)));
          const rollback = budget.reserve(samples, "PeriodicWave");
          try {
            const wave = _ReflectConstruct(target, [argArray[0], clean], nt) as PeriodicWave;
            budget.commit(wave, samples, rollback);
            return wave;
          } catch (err) {
            rollback();
            throw err;
          }
        }
        return _ReflectConstruct(target, argArray, nt) as PeriodicWave;
      },
    });
    const ctorDesc = _ObjectGetOwnPropertyDescriptor(NativePeriodicWave.prototype, "constructor");
    if (!ctorDesc || ctorDesc.configurable !== false) {
      _ObjectDefineProperty(NativePeriodicWave.prototype, "constructor", {
        value: CappedPeriodicWave,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const gDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "PeriodicWave");
    if (!gDesc || gDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "PeriodicWave", {
        value: CappedPeriodicWave,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }

  // --- AudioWorklet.prototype.port (disable unguarded context-wide AudioWorkletGlobalScope MessagePort) ---

  if (typeof AudioWorklet !== "undefined") {
    const awPortDesc = _ObjectGetOwnPropertyDescriptor(AudioWorklet.prototype, "port");
    if (awPortDesc && awPortDesc.configurable !== false) {
      const origPortGet = awPortDesc.get;
      _ObjectDefineProperty(AudioWorklet.prototype, "port", {
        configurable: false,
        enumerable: awPortDesc.enumerable ?? true,
        get() {
          if (typeof origPortGet === "function") _ReflectApply(origPortGet, this, []);
          return undefined;
        },
      });
    }
  }

  // --- AudioWorkletNode constructor (cap multi-bus channel allocation under cumulative budget) ---

  const NativeAudioWorkletNode = typeof AudioWorkletNode !== "undefined" ? AudioWorkletNode : undefined;
  const _AudioWorkletNodePortDesc = NativeAudioWorkletNode
    ? _ObjectGetOwnPropertyDescriptor(NativeAudioWorkletNode.prototype, "port")
    : undefined;
  const _AudioWorkletNodePortGet = _AudioWorkletNodePortDesc?.get;
  if (NativeAudioWorkletNode && _AudioWorkletNodePortGet && _AudioWorkletNodePortDesc?.configurable !== false) {
    const origPortGet = _AudioWorkletNodePortGet;
    _ObjectDefineProperty(NativeAudioWorkletNode.prototype, "port", {
      configurable: false,
      enumerable: _AudioWorkletNodePortDesc.enumerable ?? true,
      get(this: AudioWorkletNode) {
        const realPort = _ReflectApply(origPortGet, this, []) as MessagePort;
        return ensureWorkletPortBridge(this, realPort);
      },
    });
  }
  if (typeof MessagePort !== "undefined") {
    const closeDesc = _ObjectGetOwnPropertyDescriptor(MessagePort.prototype, "close");
    if (closeDesc && typeof closeDesc.value === "function" && closeDesc.configurable !== false) {
      const origClose = closeDesc.value as (this: MessagePort) => void;
      _ObjectDefineProperty(MessagePort.prototype, "close", {
        configurable: false,
        writable: false,
        enumerable: closeDesc.enumerable ?? true,
        value(this: MessagePort) {
          if (isProtectedWorkletPort(this)) {
            throw new _Error("Closing an AudioWorkletNode MessagePort is disabled in untrusted audio sandboxes.");
          }
          return _ReflectApply(origClose, this, []);
        },
      });
    }
  }
  if (NativeAudioWorkletNode) {
    const sanitizeOutputChannelCount = (raw: unknown): { list: number[]; total: number } => {
      const list: number[] = [];
      let total = 0;
      const pushCount = (v: unknown) => {
        if (list.length >= MAX_AUDIO_WORKLET_NODE_BUSES) {
          throw new _RangeError(
            `AudioWorkletNode outputChannelCount length exceeds maximum ${MAX_AUDIO_WORKLET_NODE_BUSES}.`,
          );
        }
        const n = _Number(v);
        if (!_isFinite(n) || n < 1 || n > 32) {
          throw new _RangeError(`AudioWorkletNode outputChannelCount entry (${n}) exceeds safety limits.`);
        }
        const u = n >>> 0;
        pushArr(list, u);
        total += u;
      };
      const taLen = readTypedArrayLength(raw);
      if (taLen !== null) {
        if (taLen > MAX_AUDIO_WORKLET_NODE_BUSES) {
          throw new _RangeError(
            `AudioWorkletNode outputChannelCount length (${taLen}) exceeds maximum ${MAX_AUDIO_WORKLET_NODE_BUSES}.`,
          );
        }
        const src = raw as ArrayLike<number>;
        for (let i = 0; i < taLen; i++) pushCount(src[i]);
        return { list: sealSafeSequence(list, list.length), total };
      }
      if (_ArrayIsArray(raw)) {
        const rawLen = _Number(raw.length);
        if (!_isFinite(rawLen) || rawLen < 0 || rawLen > MAX_AUDIO_WORKLET_NODE_BUSES) {
          throw new _RangeError(
            `AudioWorkletNode outputChannelCount length (${rawLen}) exceeds maximum ${MAX_AUDIO_WORKLET_NODE_BUSES}.`,
          );
        }
        const len = rawLen >>> 0;
        for (let i = 0; i < len; i++) pushCount(raw[i]);
        return { list: sealSafeSequence(list, list.length), total };
      }
      if (isWebIdlObject(raw)) {
        const iterFn = (raw as Record<PropertyKey, unknown>)[_SymbolIterator];
        if (typeof iterFn === "function") {
          const iter = _ReflectApply(iterFn as () => Iterator<unknown>, raw, []);
          const nextFn = iter && typeof iter === "object" ? (iter as Iterator<unknown>).next : undefined;
          if (typeof nextFn !== "function") {
            throw new _TypeError("AudioWorkletNode outputChannelCount iterator must provide a next() method.");
          }
          while (true) {
            const step = _ReflectApply(nextFn, iter, []) as IteratorResult<unknown>;
            if (step.done) break;
            if (list.length >= MAX_AUDIO_WORKLET_NODE_BUSES) {
              try {
                iter.return?.();
              } catch {
                /* ignore */
              }
              throw new _RangeError(
                `AudioWorkletNode outputChannelCount length exceeds maximum ${MAX_AUDIO_WORKLET_NODE_BUSES}.`,
              );
            }
            pushCount(step.value);
          }
          return { list: sealSafeSequence(list, list.length), total };
        }
      }
      throw new _TypeError("AudioWorkletNode outputChannelCount must be an iterable of channel counts.");
    };

    const _AudioWorkletNodeParamsGet = _ObjectGetOwnPropertyDescriptor(NativeAudioWorkletNode.prototype, "parameters")?.get;
    const _AudioParamMapSizeGet =
      typeof AudioParamMap !== "undefined"
        ? _ObjectGetOwnPropertyDescriptor(AudioParamMap.prototype, "size")?.get
        : undefined;
    const _MapSizeGet = _ObjectGetOwnPropertyDescriptor(Map.prototype, "size")?.get;
    const _AudioNodeDisconnectLocal =
      typeof AudioNode !== "undefined" ? _ObjectGetOwnPropertyDescriptor(AudioNode.prototype, "disconnect")?.value : undefined;
    const readWorkletParamCount = (node: AudioWorkletNode): number => {
      if (!_AudioWorkletNodeParamsGet) return 0;
      try {
        const params = _ReflectApply(_AudioWorkletNodeParamsGet, node, []);
        if (!params || typeof params !== "object") return 0;
        if (typeof _AudioParamMapSizeGet === "function") {
          const sz = _Number(_ReflectApply(_AudioParamMapSizeGet, params, []));
          return _isFinite(sz) && sz > 0 ? _MathFloor(sz) : 0;
        }
        if (typeof _MapSizeGet === "function") {
          try {
            const sz = _Number(_ReflectApply(_MapSizeGet, params, []));
            return _isFinite(sz) && sz > 0 ? _MathFloor(sz) : 0;
          } catch {
            /* fallback to own/proto size */
          }
        }
        const rawSize = _Number((params as { size?: unknown }).size);
        return _isFinite(rawSize) && rawSize > 0 ? _MathFloor(rawSize) : 0;
      } catch {
        return 0;
      }
    };
    const _AudioParamMapEntries =
      typeof AudioParamMap !== "undefined"
        ? (_ObjectGetOwnPropertyDescriptor(AudioParamMap.prototype, "entries")?.value as
            | ((this: unknown) => unknown)
            | undefined)
        : undefined;
    let audioParamMapIterSealed = false;
    const sealAudioParamMapIterProto = (node: AudioWorkletNode): void => {
      if (audioParamMapIterSealed || !_AudioWorkletNodeParamsGet || !_AudioParamMapEntries) return;
      audioParamMapIterSealed = true;
      try {
        const params = _ReflectApply(_AudioWorkletNodeParamsGet, node, []);
        if (!params || typeof params !== "object") return;
        const iter = _ReflectApply(_AudioParamMapEntries, params, []);
        if (!iter || typeof iter !== "object") return;
        let cur = _ObjectGetPrototypeOf(iter) as object | null;
        let depth = 0;
        while (cur && cur !== Object.prototype && ++depth <= 8) {
          const keys = _ReflectOwnKeys(cur);
          for (let ki = 0; ki < keys.length; ki++) {
            const k = keys[ki];
            const d = _ObjectGetOwnPropertyDescriptor(cur, k);
            if (!d) continue;
            for (const fn of [d.value, d.get, d.set]) {
              if (typeof fn !== "function") continue;
              const fKeys = _ReflectOwnKeys(fn);
              for (let fi = 0; fi < fKeys.length; fi++) {
                try {
                  lockOwnDescriptor(fn, fKeys[fi]);
                } catch {
                  /* ignore */
                }
              }
              try {
                _ObjectPreventExtensions(fn);
              } catch {
                /* ignore */
              }
            }
            try {
              lockOwnDescriptor(cur, k);
            } catch {
              /* ignore */
            }
          }
          try {
            _ObjectPreventExtensions(cur);
          } catch {
            /* ignore */
          }
          cur = _ObjectGetPrototypeOf(cur) as object | null;
        }
      } catch {
        /* ignore */
      }
    };
    const CappedAudioWorkletNode: typeof AudioWorkletNode = new _Proxy(NativeAudioWorkletNode, {
      construct(target, argArray, newTarget): AudioWorkletNode {
        const nt = newTarget === CappedAudioWorkletNode ? target : newTarget;
        if (asyncEpoch && asyncEpoch.isActive && !asyncEpoch.isActive()) {
          throw new _Error("AudioWorkletNode creation is disabled while no evaluation is active.");
        }
        if (argArray.length < 2) return _ReflectConstruct(target, argArray, nt) as AudioWorkletNode;
        const ctx = argArray[0];
        const oacRec =
          ctx && typeof ctx === "object"
            ? (_ReflectApply(_WeakMapGet, oacRecords, [ctx]) as OacRecord | undefined)
            : undefined;
        const isTrackedCtx = Boolean(
          ctx && typeof ctx === "object" && _ReflectApply(_WeakSetHas, trackedAudioContexts, [ctx]),
        );
        if (oacRec && oacRec.drained) {
          throw new _Error("AudioWorkletNode creation on a drained OfflineAudioContext is disabled.");
        }
        if ((oacRec || isTrackedCtx) && allowUntrustedContext && !allowUntrustedContext()) {
          throw new _Error("AudioWorkletNode creation is disabled while no evaluation is active.");
        }
        const name = _String(argArray[1]);
        if (blockedWorkletSet && _ReflectApply(_SetHas, blockedWorkletSet, [name])) {
          throw new _Error(`AudioWorkletNode processor "${name}" is blocked in untrusted audio sandboxes.`);
        }
        let numIn = 1;
        let numOut = 1;
        let outChTotal: number | null = null;
        let chCount: number | undefined;
        let mode = "clamped-max";
        let fwd: unknown[];
        const rawOpts = argArray[2];
        if (argArray.length < 3 || rawOpts === undefined || rawOpts === null) {
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          clean.channelCount = 2;
          clean.channelCountMode = "clamped-max";
          chCount = 2;
          fwd = [ctx, name, clean];
        } else if (isWebIdlObject(rawOpts)) {
          const rec = rawOpts as Record<string, unknown>;
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          const rawNumIn = rec.numberOfInputs;
          if (rawNumIn !== undefined) {
            const n = _Number(rawNumIn);
            if (!_isFinite(n) || n < 0 || n > MAX_AUDIO_WORKLET_NODE_BUSES) {
              throw new _RangeError(`AudioWorkletNode numberOfInputs (${n}) exceeds maximum ${MAX_AUDIO_WORKLET_NODE_BUSES}.`);
            }
            numIn = n >>> 0;
            clean.numberOfInputs = numIn;
          }
          const rawNumOut = rec.numberOfOutputs;
          if (rawNumOut !== undefined) {
            const n = _Number(rawNumOut);
            if (!_isFinite(n) || n < 0 || n > MAX_AUDIO_WORKLET_NODE_BUSES) {
              throw new _RangeError(`AudioWorkletNode numberOfOutputs (${n}) exceeds maximum ${MAX_AUDIO_WORKLET_NODE_BUSES}.`);
            }
            numOut = n >>> 0;
            clean.numberOfOutputs = numOut;
          }
          const rawOutCh = rec.outputChannelCount;
          if (rawOutCh !== undefined) {
            const parsed = sanitizeOutputChannelCount(rawOutCh);
            clean.outputChannelCount = parsed.list;
            outChTotal = parsed.total;
          }
          const rawPd = rec.parameterData;
          if (rawPd !== undefined) {
            if (isWebIdlObject(rawPd)) {
              const pdObj = rawPd as Record<string, unknown>;
              const keys = _ObjectKeys(pdObj);
              if (keys.length > 256) {
                throw new _RangeError(`AudioWorkletNode parameterData exceeds maximum 256 entries.`);
              }
              const cleanPd = _ObjectCreate(null) as Record<string, number>;
              for (let i = 0; i < keys.length; i++) {
                cleanPd[keys[i]] = _Number(pdObj[keys[i]]);
              }
              clean.parameterData = cleanPd;
            } else {
              clean.parameterData = rawPd;
            }
          }
          const rawProcOpts = rec.processorOptions;
          if (rawProcOpts !== undefined) {
            const preProcBytes = estimateWorkletPayloadBytes(
              rawProcOpts,
              MAX_WORKLET_PROCESSOR_OPTIONS_BYTES,
              4096,
              8,
            );
            if (preProcBytes > MAX_WORKLET_PROCESSOR_OPTIONS_BYTES) {
              throw new _RangeError(
                `AudioWorkletNode processorOptions exceeds maximum ${MAX_WORKLET_PROCESSOR_OPTIONS_BYTES} bytes.`,
              );
            }
            const safeProcOpts = sanitizeUntrustedStructuredClone(
              rawProcOpts,
              "AudioWorkletNode processorOptions",
            );
            const postProcBytes = estimateWorkletPayloadBytes(
              safeProcOpts,
              MAX_WORKLET_PROCESSOR_OPTIONS_BYTES,
              4096,
              8,
            );
            if (postProcBytes > MAX_WORKLET_PROCESSOR_OPTIONS_BYTES) {
              throw new _RangeError(
                `AudioWorkletNode processorOptions exceeds maximum ${MAX_WORKLET_PROCESSOR_OPTIONS_BYTES} bytes.`,
              );
            }
            clean.processorOptions = safeProcOpts;
          }
          chCount = sanitizeAudioNodeOptions(rec, clean);
          if (clean.channelCountMode !== undefined) {
            mode = clean.channelCountMode as string;
          } else {
            clean.channelCountMode = "clamped-max";
          }
          if (clean.channelCount === undefined && mode === "clamped-max") {
            clean.channelCount = 2;
            chCount = 2;
          }
          fwd = [ctx, name, clean];
        } else {
          fwd = [ctx, name, rawOpts];
        }
        if (asyncEpoch && asyncEpoch.isActive && !asyncEpoch.isActive()) {
          throw new _Error("AudioWorkletNode creation is disabled while no evaluation is active.");
        }
        if (oacRec && oacRec.drained) {
          throw new _Error("AudioWorkletNode creation on a drained OfflineAudioContext is disabled.");
        }
        if ((oacRec || isTrackedCtx) && allowUntrustedContext && !allowUntrustedContext()) {
          throw new _Error("AudioWorkletNode creation is disabled while no evaluation is active.");
        }
        const effectiveCh = chCount !== undefined && _isFinite(chCount) && chCount > 0 ? _MathMin(32, _MathFloor(chCount)) : 2;
        const baseSamples = computeAudioWorkletSamples(numIn, numOut, outChTotal, effectiveCh, mode, 0);
        const rollbackBase = budget.reserve(baseSamples, "AudioWorkletNode");
        let rollbackExtra: (() => void) | null = null;
        let constructedNode: AudioWorkletNode | null = null;
        try {
          const node = _ReflectConstruct(target, fwd, nt) as AudioWorkletNode;
          constructedNode = node;
          sealAudioParamMapIterProto(node);
          const paramCount = readWorkletParamCount(node);
          if (paramCount > MAX_AUDIO_WORKLET_NODE_PARAMS) {
            throw new _RangeError(
              `AudioWorkletNode parameter count (${paramCount}) exceeds maximum ${MAX_AUDIO_WORKLET_NODE_PARAMS}.`,
            );
          }
          const totalSamples = computeAudioWorkletSamples(numIn, numOut, outChTotal, effectiveCh, mode, paramCount);
          if (totalSamples > baseSamples) {
            rollbackExtra = budget.reserve(totalSamples - baseSamples, "AudioWorkletNode");
          }
          if (oacRec) oacRec.hasWorklet = true;
          if (_AudioWorkletNodePortGet) {
            try {
              const port = _ReflectApply(_AudioWorkletNodePortGet, node, []) as MessagePort;
              ensureWorkletPortBridge(node, port);
            } catch {
              /* ignore */
            }
          }
          budget.commitObject(node, totalSamples, () => {
            rollbackExtra?.();
            rollbackBase();
          });
          _ReflectApply(_WeakMapSet, workletMeta, [
            node,
            { numIn, numOut, outChTotal, channelCount: effectiveCh, channelCountMode: mode, paramCount },
          ]);
          if (onWorkletNodeCreated) {
            try {
              onWorkletNodeCreated(name, node);
            } catch {
              /* ignore host callback error */
            }
          }
          return node;
        } catch (err) {
          if (constructedNode) {
            try {
              if (typeof _AudioNodeDisconnectLocal === "function") {
                _ReflectApply(_AudioNodeDisconnectLocal as () => void, constructedNode, []);
              }
            } catch {
              /* ignore */
            }
            try {
              if (_AudioWorkletNodePortGet) {
                const rawPort = _ReflectApply(_AudioWorkletNodePortGet, constructedNode, []) as MessagePort;
                if (rawPort && typeof rawPort === "object") {
                  if (_MessagePortPostMessage) {
                    _ReflectApply(_MessagePortPostMessage, rawPort, ["__omnisynth_stop__"]);
                  }
                  if (_MessagePortClose) {
                    _ReflectApply(_MessagePortClose, rawPort, []);
                  }
                }
              }
            } catch {
              /* ignore */
            }
            postHostWorkletStop(constructedNode);
          }
          rollbackExtra?.();
          rollbackBase();
          throw err;
        }
      },
    });
    const ctorDesc = _ObjectGetOwnPropertyDescriptor(NativeAudioWorkletNode.prototype, "constructor");
    if (!ctorDesc || ctorDesc.configurable !== false) {
      _ObjectDefineProperty(NativeAudioWorkletNode.prototype, "constructor", {
        value: CappedAudioWorkletNode,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const gDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "AudioWorkletNode");
    if (!gDesc || gDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "AudioWorkletNode", {
        value: CappedAudioWorkletNode,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }

  // --- IIRFilterNode constructor (cap WebIDL sequence<double> materialization before Blink's >20 check) ---

  const NativeIIRFilterNode = typeof IIRFilterNode !== "undefined" ? IIRFilterNode : undefined;
  if (NativeIIRFilterNode) {
    const CappedIIRFilterNode: typeof IIRFilterNode = new _Proxy(NativeIIRFilterNode, {
      construct(target, argArray, newTarget): IIRFilterNode {
        const nt = newTarget === CappedIIRFilterNode ? target : newTarget;
        if (argArray.length >= 2 && isWebIdlObject(argArray[1])) {
          const rec = argArray[1] as Record<string, unknown>;
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          const rawFf = rec.feedforward;
          if (rawFf !== undefined) {
            clean.feedforward = sanitizeDoubleSequence(rawFf, MAX_IIR_FILTER_COEFFS, "IIRFilterNode feedforward");
          }
          const rawFb = rec.feedback;
          if (rawFb !== undefined) {
            clean.feedback = sanitizeDoubleSequence(rawFb, MAX_IIR_FILTER_COEFFS, "IIRFilterNode feedback");
          }
          sanitizeAudioNodeOptions(rec, clean);
          return _ReflectConstruct(target, [argArray[0], clean], nt) as IIRFilterNode;
        }
        return _ReflectConstruct(target, argArray, nt) as IIRFilterNode;
      },
    });
    const ctorDesc = _ObjectGetOwnPropertyDescriptor(NativeIIRFilterNode.prototype, "constructor");
    if (!ctorDesc || ctorDesc.configurable !== false) {
      _ObjectDefineProperty(NativeIIRFilterNode.prototype, "constructor", {
        value: CappedIIRFilterNode,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const gDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "IIRFilterNode");
    if (!gDesc || gDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "IIRFilterNode", {
        value: CappedIIRFilterNode,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }

  // --- Live AudioContext / webkitAudioContext count cap (prevent OS audio thread exhaustion) ---

  const NativeAudioContext = typeof AudioContext !== "undefined" ? AudioContext : undefined;
  if (NativeAudioContext) {
    let liveContexts = 0;
    const ctxRecords = new _WeakMap<object, { token: object; closed: boolean }>();
    const ctxRegistry = _FinalizationRegistry
      ? new _FinalizationRegistry<number>(() => {
          liveContexts = _MathMax(0, liveContexts - 1);
        })
      : null;

    const releaseContext = (ctx: object) => {
      const rec = _ReflectApply(_WeakMapGet, ctxRecords, [ctx]) as { token: object; closed: boolean } | undefined;
      if (!rec || rec.closed) return;
      rec.closed = true;
      if (ctxRegistry && _frUnregister) {
        try {
          _ReflectApply(_frUnregister, ctxRegistry, [rec.token]);
        } catch {
          /* ignore */
        }
      }
      liveContexts = _MathMax(0, liveContexts - 1);
    };

    const closeDesc = _ObjectGetOwnPropertyDescriptor(NativeAudioContext.prototype, "close");
    if (closeDesc && typeof closeDesc.value === "function" && closeDesc.configurable !== false) {
      const origClose = closeDesc.value as (this: AudioContext) => Promise<void>;
      _ObjectDefineProperty(NativeAudioContext.prototype, "close", {
        configurable: false,
        writable: false,
        enumerable: closeDesc.enumerable ?? true,
        value(this: AudioContext) {
          const inactive = Boolean(asyncEpoch && asyncEpoch.isActive && !asyncEpoch.isActive());
          const ownerEpoch = asyncEpoch ? asyncEpoch.getEpoch() : 0;
          const p = _ReflectApply(origClose, this, []) as Promise<void>;
          const rec = _ReflectApply(_WeakMapGet, ctxRecords, [this]) as { token: object; closed: boolean } | undefined;
          const settled = rec
            ? safePromiseThen(p, () => {
                releaseContext(this);
              })
            : p;
          if (inactive) {
            return new _Promise<void>(() => {});
          }
          return gateEpochPromise(settled, ownerEpoch);
        },
      });
    }
    if (asyncEpoch) {
      for (const methodName of ["suspend", "resume"] as const) {
        const mDesc = _ObjectGetOwnPropertyDescriptor(NativeAudioContext.prototype, methodName);
        if (mDesc && typeof mDesc.value === "function" && mDesc.configurable !== false) {
          const origMethod = mDesc.value as (this: AudioContext, ...args: unknown[]) => Promise<void>;
          _ObjectDefineProperty(NativeAudioContext.prototype, methodName, {
            configurable: false,
            writable: false,
            enumerable: mDesc.enumerable ?? true,
            value(this: AudioContext, ...args: unknown[]) {
              if (asyncEpoch.isActive && !asyncEpoch.isActive()) {
                return new _Promise<void>(() => {});
              }
              const ownerEpoch = asyncEpoch.getEpoch();
              const p = _ReflectApply(origMethod, this, args) as Promise<void>;
              return gateEpochPromise(p, ownerEpoch);
            },
          });
        }
      }
    }

    const _AudioContextPlaybackStatsGet = _ObjectGetOwnPropertyDescriptor(
      NativeAudioContext.prototype,
      "playbackStats",
    )?.get as ((this: AudioContext) => unknown) | undefined;
    let audioPlaybackStatsProtoSealed = false;
    const sealAudioPlaybackStatsProto = (ctx: AudioContext): void => {
      if (audioPlaybackStatsProtoSealed || !_AudioContextPlaybackStatsGet) return;
      try {
        const stats = _ReflectApply(_AudioContextPlaybackStatsGet, ctx, []);
        if (!stats || typeof stats !== "object") return;
        audioPlaybackStatsProtoSealed = true;
        let cur = _ObjectGetPrototypeOf(stats) as object | null;
        let depth = 0;
        while (cur && cur !== Object.prototype && ++depth <= 8) {
          const keys = _ReflectOwnKeys(cur);
          for (let ki = 0; ki < keys.length; ki++) {
            const k = keys[ki];
            const d = _ObjectGetOwnPropertyDescriptor(cur, k);
            if (!d) continue;
            for (const fn of [d.value, d.get, d.set]) {
              if (typeof fn !== "function" || fn === Object) continue;
              const fKeys = _ReflectOwnKeys(fn);
              for (let fi = 0; fi < fKeys.length; fi++) {
                try {
                  lockOwnDescriptor(fn, fKeys[fi]);
                } catch {
                  /* ignore */
                }
              }
              try {
                _ObjectPreventExtensions(fn);
              } catch {
                /* ignore */
              }
            }
            try {
              lockOwnDescriptor(cur, k);
            } catch {
              /* ignore */
            }
          }
          try {
            _ObjectPreventExtensions(cur);
          } catch {
            /* ignore */
          }
          cur = _ObjectGetPrototypeOf(cur) as object | null;
        }
      } catch {
        /* ignore */
      }
    };

    const playbackStatsDesc = _ObjectGetOwnPropertyDescriptor(NativeAudioContext.prototype, "playbackStats");
    if (playbackStatsDesc && typeof playbackStatsDesc.get === "function" && playbackStatsDesc.configurable !== false) {
      const origPlaybackStatsGet = playbackStatsDesc.get as (this: AudioContext) => unknown;
      const wrappedPlaybackStatsGet = function (this: AudioContext) {
        const stats = _ReflectApply(origPlaybackStatsGet, this, []);
        if (!audioPlaybackStatsProtoSealed && stats && typeof stats === "object") {
          sealAudioPlaybackStatsProto(this);
        }
        return stats;
      };
      const fnKeys = _ReflectOwnKeys(wrappedPlaybackStatsGet);
      for (let fi = 0; fi < fnKeys.length; fi++) {
        try {
          lockOwnDescriptor(wrappedPlaybackStatsGet, fnKeys[fi]);
        } catch {
          /* ignore */
        }
      }
      try {
        _ObjectPreventExtensions(wrappedPlaybackStatsGet);
      } catch {
        /* ignore */
      }
      _ObjectDefineProperty(NativeAudioContext.prototype, "playbackStats", {
        configurable: false,
        enumerable: playbackStatsDesc.enumerable ?? true,
        get: wrappedPlaybackStatsGet,
        set: playbackStatsDesc.set,
      });
    }

    const CappedAudioContext: typeof AudioContext = new _Proxy(NativeAudioContext, {
      construct(target, argArray, newTarget): AudioContext {
        const nt = newTarget === CappedAudioContext ? target : newTarget;
        if (allowUntrustedContext && !allowUntrustedContext()) {
          throw new _Error("AudioContext creation is disabled while no evaluation is active.");
        }
        if (liveContexts >= maxLiveAudioContexts) {
          throw new _RangeError(`Active AudioContext limit exceeded (maximum ${maxLiveAudioContexts} open contexts).`);
        }
        let fwd: unknown[] = [];
        if (argArray.length >= 1 && isWebIdlObject(argArray[0])) {
          const rec = argArray[0] as Record<string, unknown>;
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          // Read each WebIDL dictionary member ONCE before coercion, and re-verify
          // liveContexts AFTER coercions so re-entrant getters cannot bypass the cap.
          const rawLatencyHint = rec.latencyHint;
          if (rawLatencyHint !== undefined) {
            clean.latencyHint = typeof rawLatencyHint === "string" ? rawLatencyHint : _Number(rawLatencyHint);
          }
          const rawSampleRate = rec.sampleRate;
          if (rawSampleRate !== undefined) {
            clean.sampleRate = _Number(rawSampleRate);
          }
          fwd = [clean];
        } else if (argArray.length >= 1) {
          fwd = [argArray[0]];
        }
        if (allowUntrustedContext && !allowUntrustedContext()) {
          throw new _Error("AudioContext creation is disabled while no evaluation is active.");
        }
        if (liveContexts >= maxLiveAudioContexts) {
          throw new _RangeError(`Active AudioContext limit exceeded (maximum ${maxLiveAudioContexts} open contexts).`);
        }
        liveContexts++;
        try {
          const ctx = _ReflectConstruct(target, fwd, nt) as AudioContext;
          sealAudioPlaybackStatsProto(ctx);
          if (_BaseAudioContextWorkletGet && _NativeAudioWorkletPortGet && _MessagePortClose) {
            try {
              const w = _ReflectApply(_BaseAudioContextWorkletGet, ctx, []) as object | undefined;
              if (w && typeof w === "object") {
                const awPort = _ReflectApply(_NativeAudioWorkletPortGet, w, []) as MessagePort | undefined;
                if (awPort && typeof awPort === "object") _ReflectApply(_MessagePortClose, awPort, []);
              }
            } catch {
              /* ignore mock AudioContext without native audioWorklet.port */
            }
          }
          _ReflectApply(_WeakSetAdd, trackedAudioContexts, [ctx]);
          const token = _ObjectCreate(null) as object;
          if (ctxRegistry && _frRegister) {
            _ReflectApply(_frRegister, ctxRegistry, [ctx, 1, token]);
          }
          _ReflectApply(_WeakMapSet, ctxRecords, [ctx, { token, closed: false }]);
          if (onAudioContextCreated) {
            try {
              onAudioContextCreated(ctx, () => releaseContext(ctx));
            } catch {
              /* ignore host callback error */
            }
          }
          return ctx;
        } catch (err) {
          liveContexts = _MathMax(0, liveContexts - 1);
          throw err;
        }
      },
    });

    const ctorDesc = _ObjectGetOwnPropertyDescriptor(NativeAudioContext.prototype, "constructor");
    if (!ctorDesc || ctorDesc.configurable !== false) {
      _ObjectDefineProperty(NativeAudioContext.prototype, "constructor", {
        value: CappedAudioContext,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const gDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "AudioContext");
    if (!gDesc || gDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "AudioContext", {
        value: CappedAudioContext,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const webkitDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "webkitAudioContext");
    if (
      typeof (globalThis as Record<string, unknown>).webkitAudioContext === "function" &&
      (!webkitDesc || webkitDesc.configurable !== false)
    ) {
      _ObjectDefineProperty(globalThis, "webkitAudioContext", {
        value: CappedAudioContext,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }

  return budget;
}

const WEB_AUDIO_LOCKED_INTERFACES: readonly string[] = [
  "BaseAudioContext",
  "AudioContext",
  "webkitAudioContext",
  "AudioPlaybackStats",
  "AudioSinkInfo",
  "OfflineAudioContext",
  "webkitOfflineAudioContext",
  "AudioNode",
  "AudioScheduledSourceNode",
  "AudioParam",
  "AudioParamMap",
  "AudioBuffer",
  "Worklet",
  "AudioWorklet",
  "AudioWorkletNode",
  "AudioDestinationNode",
  "AudioListener",
  "GainNode",
  "ConstantSourceNode",
  "OscillatorNode",
  "AudioBufferSourceNode",
  "BiquadFilterNode",
  "IIRFilterNode",
  "StereoPannerNode",
  "PannerNode",
  "DynamicsCompressorNode",
  "DelayNode",
  "ConvolverNode",
  "WaveShaperNode",
  "AnalyserNode",
  "ChannelMergerNode",
  "ChannelSplitterNode",
  "PeriodicWave",
  "ScriptProcessorNode",
  "MediaElementAudioSourceNode",
  "MediaStreamAudioSourceNode",
  "MediaStreamAudioDestinationNode",
  "MediaStreamTrackAudioSourceNode",
  "AudioProcessingEvent",
  "OfflineAudioCompletionEvent",
  "MessagePort",
];

function lockOwnDescriptor(target: object, key: PropertyKey): void {
  const desc = _ObjectGetOwnPropertyDescriptor(target, key);
  if (!desc || desc.configurable === false) return;
  if ("value" in desc) {
    _ObjectDefineProperty(target, key, {
      value: desc.value,
      writable: false,
      configurable: false,
      enumerable: desc.enumerable ?? false,
    });
  } else {
    _ObjectDefineProperty(target, key, {
      get: desc.get,
      set: desc.set,
      configurable: false,
      enumerable: desc.enumerable ?? false,
    });
  }
}

export interface LockWebAudioPrototypesOptions {
  /** Global object to lock down (defaults to `globalThis`; overrideable for isolated unit tests). */
  target?: Record<string, unknown>;
}

/**
 * Freeze/seal native Web Audio constructors, prototypes, and `EventTarget` listener methods
 * AFTER host wrappers (`installAudioAllocationGuards`, `createReverb`, `onended`/`addEventListener`)
 * have been installed, preventing untrusted Strudel/music code from hooking Web Audio factories
 * or node methods to steal the host `AudioContext` / `OfflineAudioContext` or intercept
 * `AudioWorklet` message ports.
 *
 * `AudioNode.prototype.connect` is locked via a brand-checked non-configurable accessor so
 * legitimate `AudioNode` subclasses that assign `this.connect = ...` inside their constructor
 * (such as Superdough's `FeedbackDelayNode`) continue to work on genuine `AudioNode` instances
 * while writes to `AudioNode.prototype` or any subclass prototype fail with `TypeError`.
 *
 * Idempotent and safe to call multiple times.
 */
export function lockWebAudioPrototypes(opts: LockWebAudioPrototypesOptions = {}): void {
  const target = opts.target ?? (globalThis as Record<string, unknown>);

  const lockedProtos = new _Set<object>();
  const blockedEventTargetReceivers = new _Set<object>();
  const addProtoChainToBlocked = (obj: unknown): void => {
    let cur: unknown = obj;
    let depth = 0;
    while (cur && typeof cur === "object" && depth++ < 16) {
      if (cur === Object.prototype) break;
      _ReflectApply(_SetAdd, blockedEventTargetReceivers, [cur]);
      try {
        cur = _ObjectGetPrototypeOf(cur);
      } catch {
        break;
      }
    }
  };
  // Track the global object's entire prototype chain (`Window.prototype`, `WindowProperties`,
  // `EventTarget.prototype`) and core DOM prototypes separately from Web Audio `lockedProtos`
  // so `WindowProperties` (which has no own `constructor` and rejects `Object.preventExtensions`)
  // cannot pass `isConcreteEventTargetInstance` without triggering `preventExtensions` on it.
  try {
    addProtoChainToBlocked(_ObjectGetPrototypeOf(target));
  } catch {
    /* ignore */
  }
  for (const domName of ["Window", "Document", "HTMLDocument", "Node", "Element", "HTMLElement", "SVGElement"] as const) {
    const domCtor = target[domName];
    if (typeof domCtor === "function") {
      addProtoChainToBlocked((domCtor as { prototype?: unknown }).prototype);
    }
  }
  const ctorsToSeal: object[] = [];
  for (let i = 0; i < WEB_AUDIO_LOCKED_INTERFACES.length; i++) {
    const name = WEB_AUDIO_LOCKED_INTERFACES[i];
    const ctor = target[name];
    if (typeof ctor !== "function") continue;
    lockOwnDescriptor(target, name);
    ctorsToSeal[ctorsToSeal.length] = ctor;
    const proto = (ctor as { prototype?: unknown }).prototype;
    if (proto && typeof proto === "object") {
      _ReflectApply(_SetAdd, lockedProtos, [proto]);
    }
  }

  // Lock Function.prototype[Symbol.hasInstance] so `instanceof` checks on sealed Web Audio
  // constructors (e.g. `ac instanceof OfflineAudioContext`, `node instanceof AudioNode`) cannot
  // be intercepted even if `lockWebAudioPrototypes()` runs standalone.
  const fnCtor = target.Function as { prototype?: object } | undefined;
  if (fnCtor?.prototype && (typeof fnCtor.prototype === "function" || typeof fnCtor.prototype === "object")) {
    lockOwnDescriptor(fnCtor.prototype, _SymbolHasInstance);
  }

  const sealLockedFn = (fn: unknown): void => {
    if (typeof fn !== "function") return;
    try {
      const fnKeys = _ReflectOwnKeys(fn);
      for (let i = 0; i < fnKeys.length; i++) {
        const fk = fnKeys[i];
        const fd = _ObjectGetOwnPropertyDescriptor(fn, fk);
        if (!fd) continue;
        if (fk === "prototype" && "value" in fd && fd.value && (typeof fd.value === "object" || typeof fd.value === "function")) {
          const fnProto = fd.value as object;
          if (fnProto !== Object.prototype && fnProto !== Function.prototype && !_ReflectApply(_SetHas, lockedProtos, [fnProto])) {
            try {
              const pKeys = _ReflectOwnKeys(fnProto);
              for (let pi = 0; pi < pKeys.length; pi++) lockOwnDescriptor(fnProto, pKeys[pi]);
              _ObjectPreventExtensions(fnProto);
            } catch {
              /* ignore exotic prototype */
            }
          }
        }
        if (fd.configurable !== false || ("value" in fd && fd.writable !== false)) {
          try {
            if ("value" in fd) {
              _ObjectDefineProperty(fn, fk, {
                value: fd.value,
                writable: false,
                configurable: false,
                enumerable: fd.enumerable ?? false,
              });
            } else {
              _ObjectDefineProperty(fn, fk, {
                get: fd.get,
                set: fd.set,
                configurable: false,
                enumerable: fd.enumerable ?? false,
              });
            }
          } catch {
            /* ignore non-redefinable property */
          }
        }
      }
      _ObjectPreventExtensions(fn);
    } catch {
      /* ignore non-extensible function */
    }
  };

  const lockPrototypeMethodAllowingInstanceOverride = (
    proto: object,
    key: string,
    isAllowedInstance: (receiver: object) => boolean,
  ): void => {
    const desc = _ObjectGetOwnPropertyDescriptor(proto, key);
    if (!desc || desc.configurable === false || typeof desc.value !== "function") return;
    const orig = desc.value;
    sealLockedFn(orig);
    const getter = () => orig;
    const setter = function (this: unknown, value: unknown) {
      if (!this || typeof this !== "object" || !isAllowedInstance(this)) {
        throw new _TypeError(`Cannot assign to read-only property '${key}'.`);
      }
      _ObjectDefineProperty(this, key, {
        value,
        writable: true,
        configurable: true,
        enumerable: true,
      });
    };
    sealLockedFn(getter);
    sealLockedFn(setter);
    _ObjectDefineProperty(proto, key, {
      configurable: false,
      enumerable: desc.enumerable ?? true,
      get: getter,
      set: setter,
    });
  };

  // Lock EventTarget constructor, prototype (including preventExtensions so untrusted code cannot
  // install setters like `feedbackGain`/`duration` on EventTarget.prototype to steal live AudioNodes
  // or the host AudioContext), and listener methods (allowing instance-level overrides on concrete
  // instances for Tone.js / standardized-audio-context compatibility).
  const eventTargetCtor = target.EventTarget;
  if (typeof eventTargetCtor === "function") {
    lockOwnDescriptor(target, "EventTarget");
    ctorsToSeal[ctorsToSeal.length] = eventTargetCtor;
    const etProto = (eventTargetCtor as { prototype?: unknown }).prototype;
    if (etProto && typeof etProto === "object") {
      lockOwnDescriptor(etProto, "constructor");
      lockOwnDescriptor(etProto, "dispatchEvent");
      const isBlockedReceiver = (receiver: object): boolean => {
        if (
          receiver === etProto ||
          _ReflectApply(_SetHas, lockedProtos, [receiver]) ||
          _ReflectApply(_SetHas, blockedEventTargetReceivers, [receiver])
        ) {
          return true;
        }
        const ownCtor = _ObjectGetOwnPropertyDescriptor(receiver, "constructor")?.value;
        if (typeof ownCtor === "function" && (ownCtor as { prototype?: unknown }).prototype === receiver) return true;
        try {
          if (_ReflectApply(_ObjectToString, receiver, []) === "[object WindowProperties]") return true;
        } catch {
          return true;
        }
        return false;
      };
      const isConcreteEventTargetInstance = (receiver: object): boolean => {
        if (isBlockedReceiver(receiver)) return false;
        // Never allow shadowing `addEventListener`/`removeEventListener` on `globalThis` or `document`.
        if (receiver === target || (target.document && receiver === target.document)) return false;
        return true;
      };
      const isConcreteWhenInstance = (receiver: object): boolean => {
        if (isBlockedReceiver(receiver)) return false;
        if (target.document && receiver === target.document) return false;
        return true;
      };
      lockPrototypeMethodAllowingInstanceOverride(etProto, "addEventListener", isConcreteEventTargetInstance);
      lockPrototypeMethodAllowingInstanceOverride(etProto, "removeEventListener", isConcreteEventTargetInstance);
      // Chromium exposes EventTarget.prototype.when (Observable API), which collides with
      // Strudel's `evalScope()` assigning `globalThis.when = ...` on Window (an EventTarget).
      lockPrototypeMethodAllowingInstanceOverride(etProto, "when", isConcreteWhenInstance);
      const etKeys = _ReflectOwnKeys(etProto);
      for (let i = 0; i < etKeys.length; i++) {
        lockOwnDescriptor(etProto, etKeys[i]);
      }
      _ObjectPreventExtensions(etProto);
    }
  }

  // Lock `AudioNode.prototype.{connect,disconnect}` and `AudioScheduledSourceNode.prototype.{start,stop}`
  // via brand-checked non-configurable accessors so genuine AudioNode instances (e.g. Superdough's
  // FeedbackDelayNode and Tone.js / standardized-audio-context instance wrappers) can set own methods
  // while prototype mutations and subclass-prototype shadowing throw TypeError.
  const audioNodeCtor = target.AudioNode;
  const audioNodeProto =
    typeof audioNodeCtor === "function" ? (audioNodeCtor as { prototype?: unknown }).prototype : undefined;
  let isConcreteAudioNodeInstance = (receiver: object): boolean => !_ReflectApply(_SetHas, lockedProtos, [receiver]);
  if (audioNodeProto && typeof audioNodeProto === "object") {
    const contextDesc = _ObjectGetOwnPropertyDescriptor(audioNodeProto, "context");
    const nativeContextGet = typeof contextDesc?.get === "function" ? contextDesc.get : null;
    if (nativeContextGet) {
      isConcreteAudioNodeInstance = (receiver: object): boolean => {
        try {
          _ReflectApply(nativeContextGet, receiver, []);
          return true;
        } catch {
          return false;
        }
      };
    }
    lockPrototypeMethodAllowingInstanceOverride(audioNodeProto, "connect", isConcreteAudioNodeInstance);
    lockPrototypeMethodAllowingInstanceOverride(audioNodeProto, "disconnect", isConcreteAudioNodeInstance);
  }
  const scheduledCtor = target.AudioScheduledSourceNode;
  const scheduledProto =
    typeof scheduledCtor === "function" ? (scheduledCtor as { prototype?: unknown }).prototype : undefined;
  if (scheduledProto && typeof scheduledProto === "object") {
    lockPrototypeMethodAllowingInstanceOverride(scheduledProto, "start", isConcreteAudioNodeInstance);
    lockPrototypeMethodAllowingInstanceOverride(scheduledProto, "stop", isConcreteAudioNodeInstance);
  }

  const lockedIter = _ReflectApply(_SetValues, lockedProtos, []) as IterableIterator<object>;
  for (;;) {
    const step = _ReflectApply(_SetIterNext, lockedIter, []) as IteratorResult<object>;
    if (step.done) break;
    const proto = step.value;
    const keys = _ReflectOwnKeys(proto);
    for (let i = 0; i < keys.length; i++) {
      lockOwnDescriptor(proto, keys[i]);
    }
    _ObjectPreventExtensions(proto);
  }

  // Seal every Web Audio and EventTarget constructor itself (blocking `Object.defineProperty(Ctor, Symbol.hasInstance, ...)`
  // and `Object.setPrototypeOf(Ctor, ...)` from intercepting `instanceof` checks on live host contexts/nodes/params).
  for (let i = 0; i < ctorsToSeal.length; i++) {
    const ctor = ctorsToSeal[i];
    const keys = _ReflectOwnKeys(ctor);
    for (let j = 0; j < keys.length; j++) {
      lockOwnDescriptor(ctor, keys[j]);
    }
    _ObjectPreventExtensions(ctor);
  }
}

// --- Overlapping look-ahead onset deduplication for Strudel's live Cyclist guard ---

export interface GuardedHapLike {
  hasOnset?: () => boolean;
  whole?: { begin?: { valueOf(): number } };
}

/**
 * Track distinct onsets per integer cycle across overlapping `queryArc` look-ahead windows.
 * - Overlapping queries returning the same onset(s) do not double-count them.
 * - Distinct simultaneous haps at the same onset time (chords/stacks) are all counted.
 * - Old cycle buckets behind the playhead are pruned to keep memory O(1).
 */
export function createLiveCycleOnsetTracker(maxCycleEvents: number) {
  type CycleEntry = { total: number; perOnset: Map<number, number> };
  const MAX_TRACKED_CYCLES = 20;
  const cycles = new _Map<number, CycleEntry>();

  const getCycle = (cycle: number): CycleEntry => {
    let entry = _ReflectApply(_MapGet, cycles, [cycle]) as CycleEntry | undefined;
    if (!entry) {
      entry = { total: 0, perOnset: new _Map<number, number>() };
      _ReflectApply(_MapSet, cycles, [cycle, entry]);
    }
    return entry;
  };

  return {
    recordTick(
      start: number,
      haps: ReadonlyArray<GuardedHapLike | null | undefined>,
      maxTickOnsets: number,
      end?: number,
    ): boolean {
      const startBucket = _isFinite(start) ? _MathFloor(start) : 0;
      const endBucket =
        end !== undefined && _isFinite(end) && end >= start
          ? _MathFloor(end)
          : startBucket + 1;
      const minAllowedCycle = startBucket - 1;
      const maxAllowedCycle = endBucket + 1;
      const tickByCycle = new _Map<number, Map<number, number>>();
      let tickOnsets = 0;
      let unkeyedOnsets = 0;

      for (let i = 0; i < haps.length; i++) {
        const hap = haps[i];
        if (!hap || typeof hap.hasOnset !== "function" || hap.hasOnset()) {
          tickOnsets++;
          if (tickOnsets > maxTickOnsets) return false;
          const rawBegin = hap?.whole?.begin;
          const onset = rawBegin !== undefined && rawBegin !== null ? _Number(rawBegin.valueOf()) : NaN;
          if (_isFinite(onset)) {
            const normOnset = onset === 0 ? 0 : onset;
            const c = _MathFloor(normOnset);
            // A legitimate onset hap returned by queryArc(start, end) starts within [start, end);
            // reject far out-of-window whole.begin values so patterns cannot spray unbounded future
            // cycle buckets or evade the per-cycle onset cap.
            if (c < minAllowedCycle || c > maxAllowedCycle) return false;
            let onsetMap = _ReflectApply(_MapGet, tickByCycle, [c]) as Map<number, number> | undefined;
            if (!onsetMap) {
              onsetMap = new _Map<number, number>();
              _ReflectApply(_MapSet, tickByCycle, [c, onsetMap]);
            }
            const prev = (_ReflectApply(_MapGet, onsetMap, [normOnset]) as number | undefined) ?? 0;
            _ReflectApply(_MapSet, onsetMap, [normOnset, prev + 1]);
          } else {
            unkeyedOnsets++;
          }
        }
      }

      if (unkeyedOnsets > 0) {
        const entry = getCycle(startBucket);
        entry.total += unkeyedOnsets;
        if (entry.total > maxCycleEvents) return false;
      }

      const tickEntries = _ReflectApply(_MapEntries, tickByCycle, []) as IterableIterator<[number, Map<number, number>]>;
      for (;;) {
        const tickStep = _ReflectApply(_MapIterNext, tickEntries, []) as IteratorResult<[number, Map<number, number>]>;
        if (tickStep.done) break;
        const [c, onsetMap] = tickStep.value;
        const entry = getCycle(c);
        const onsetEntries = _ReflectApply(_MapEntries, onsetMap, []) as IterableIterator<[number, number]>;
        for (;;) {
          const onsetStep = _ReflectApply(_MapIterNext, onsetEntries, []) as IteratorResult<[number, number]>;
          if (onsetStep.done) break;
          const [onset, countInTick] = onsetStep.value;
          const prev = (_ReflectApply(_MapGet, entry.perOnset, [onset]) as number | undefined) ?? 0;
          if (countInTick > prev) {
            entry.total += countInTick - prev;
            _ReflectApply(_MapSet, entry.perOnset, [onset, countInTick]);
            if (entry.total > maxCycleEvents) return false;
          }
        }
      }

      // Prune completed or out-of-window cycles around the playhead so long sessions keep O(1) state.
      const size = _MapSizeGet ? (_ReflectApply(_MapSizeGet, cycles, []) as number) : 0;
      if (size > 4) {
        const minKeep = startBucket - 2;
        const maxKeep = endBucket + 2;
        const keys = _ReflectApply(_MapKeys, cycles, []) as IterableIterator<number>;
        for (;;) {
          const keyStep = _ReflectApply(_MapIterNext, keys, []) as IteratorResult<number>;
          if (keyStep.done) break;
          const k = keyStep.value;
          if (k < minKeep || k > maxKeep) _ReflectApply(_MapDelete, cycles, [k]);
        }
      }
      const afterSize = _MapSizeGet ? (_ReflectApply(_MapSizeGet, cycles, []) as number) : 0;
      if (afterSize > MAX_TRACKED_CYCLES) return false;
      return true;
    },
    cycleTotal(cycle: number): number {
      const entry = _ReflectApply(_MapGet, cycles, [cycle]) as CycleEntry | undefined;
      return entry ? entry.total : 0;
    },
    trackedCycles(): number {
      return _MapSizeGet ? (_ReflectApply(_MapSizeGet, cycles, []) as number) : 0;
    },
  };
}
