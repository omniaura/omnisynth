/**
 * Primordial-safe Web Audio allocation caps, pre-decode container sample estimation,
 * and live Strudel cycle onset deduplication shared by desktop Strudel (`strudel/main.ts`)
 * and headless CLI renders (`cli/render-page/main.ts`).
 */

// 32M float32 samples (~128 MiB) live budget: covers ~6 min stereo @ 44.1 kHz while blocking GiB audio OOMs.
export const MAX_UNTRUSTED_AUDIO_SAMPLES = 32_000_000;
// Keep aligned with MAX_ASSET_BYTES in cli/samples.ts: fetched audio assets up to this limit must be decodable.
export const MAX_DECODE_INPUT_BYTES = 50 * 1024 * 1024;

// Capture primordials at module load before any untrusted Strudel code can tamper with globals or prototypes.
const _Number = Number;
const _RangeError = RangeError;
const _TypeError = TypeError;
const _isFinite = Number.isFinite;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathCeil = Math.ceil;
const _MathFloor = Math.floor;
const _MathPow = Math.pow;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _Proxy = Proxy;
const _ReflectApply = Reflect.apply;
const _ReflectConstruct = Reflect.construct;
const _Uint8Array = Uint8Array;
const _ArrayBufferProto = ArrayBuffer.prototype;
const _abByteLengthGet = _ObjectGetOwnPropertyDescriptor(_ArrayBufferProto, "byteLength")?.get;
const _PromiseReject = Promise.reject.bind(Promise);
const _PromiseResolve = Promise.resolve.bind(Promise);
const _PromiseThen = Promise.prototype.then;
const _Map = Map;
const _MapGet = Map.prototype.get;
const _MapSet = Map.prototype.set;
const _MapDelete = Map.prototype.delete;
const _MapKeys = Map.prototype.keys;
const _MapEntries = Map.prototype.entries;
const _MapSizeGet = _ObjectGetOwnPropertyDescriptor(Map.prototype, "size")?.get;
const _WeakMap = WeakMap;
const _WeakMapGet = WeakMap.prototype.get;
const _WeakMapSet = WeakMap.prototype.set;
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
  unregister(token: object): void;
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
 * automatically when the owning AudioBuffer / OfflineAudioContext is garbage-collected.
 */
export function createAudioSampleBudget(opts: {
  maxSamples?: number;
  createRegistry?: (cleanup: (heldValue: number) => void) => FinalizationRegistryLike | null;
} = {}): AudioSampleBudget {
  const maxSamples = opts.maxSamples ?? MAX_UNTRUSTED_AUDIO_SAMPLES;
  let live = 0;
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
    unregister(token: object): void {
      unregisterToken(token);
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

function isAllZeroFrom(b: Uint8Array, start: number): boolean {
  for (let i = start; i < b.length; i++) if (b[i] !== 0) return false;
  return true;
}

function estimateWav(b: Uint8Array, maxSamples: number, targetSampleRate: number): { ok: true; samples: number } | { ok: false; reason: string } {
  const isRf64 = match4(b, 0, 0x52, 0x46, 0x36, 0x34); // RF64
  let foundFmt = false;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let factFrames = 0;
  let rf64DataSize = 0;
  let declaredDataBytes = 0;
  let actualDataBytes = 0;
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

    if (isDs64 && size >= 24 && dataPos + 24 <= b.length) {
      rf64DataSize = u64le(b, dataPos + 8);
    } else if (isFmt && size >= 16 && dataPos + 16 <= b.length) {
      foundFmt = true;
      audioFormat = u16le(b, dataPos);
      channels = u16le(b, dataPos + 2);
      sampleRate = u32le(b, dataPos + 4);
      blockAlign = u16le(b, dataPos + 12);
      bitsPerSample = u16le(b, dataPos + 14);
    } else if (isFact && size >= 4 && dataPos + 4 <= b.length) {
      factFrames = _MathMax(factFrames, u32le(b, dataPos));
    } else if (isData) {
      const effectiveSize = isRf64 && size === 0xffffffff ? rf64DataSize : size;
      declaredDataBytes += effectiveSize;
      actualDataBytes += _MathMin(effectiveSize, _MathMax(0, b.length - dataPos));
    }

    const step = size + (size & 1);
    const next = dataPos + step;
    if (next <= pos || next > b.length) break;
    pos = next;
  }

  if (!foundFmt || channels < 1 || channels > 32 || sampleRate < 1000 || sampleRate > 384000) {
    return { ok: false, reason: "invalid WAV audio header" };
  }
  const scale = resampleScale(sampleRate, targetSampleRate);
  const maxBytes = _MathMax(declaredDataBytes, actualDataBytes);
  let rawSamples: number;
  if (audioFormat === 1 || audioFormat === 3 || audioFormat === 0xfffe) {
    const bps = bitsPerSample >= 1 ? _MathCeil(bitsPerSample / 8) : 1;
    const frameBytes = _MathMax(1, blockAlign > 0 ? blockAlign : bps * channels);
    const frames = _MathCeil(maxBytes / frameBytes);
    rawSamples = frames * channels;
  } else if (audioFormat === 6 || audioFormat === 7) {
    // A-law / mu-law: 1 byte per sample.
    rawSamples = _MathMax(maxBytes, factFrames * channels);
  } else {
    // ADPCM or other compressed WAV codecs: up to ~4 samples/byte or declared fact sample count.
    rawSamples = _MathMax(factFrames * channels, maxBytes * 4);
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

function estimateAiff(b: Uint8Array, maxSamples: number, targetSampleRate: number): { ok: true; samples: number } | { ok: false; reason: string } {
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
    if (match4(b, pos, 0x43, 0x4f, 0x4d, 0x4d) && size >= 18 && dataPos + 18 <= b.length) {
      foundComm = true;
      channels = u16be(b, dataPos);
      numFrames = u32be(b, dataPos + 2);
      sampleRate = decodeExtended80(b, dataPos + 8);
    } else if (match4(b, pos, 0x53, 0x53, 0x4e, 0x44)) {
      ssndBytes += size;
    }
    const step = size + (size & 1);
    const next = dataPos + step;
    if (next <= pos || next > b.length) break;
    pos = next;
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
  let frameSamples = 0;
  for (let p = pos; p + 6 < b.length; p++) {
    if (b[p] !== 0xff || (b[p + 1] & 0xfe) !== 0xf8) continue;
    const bsCode = b[p + 2] >> 4;
    const srCode = b[p + 2] & 0x0f;
    const chCode = b[p + 3] >> 4;
    const ssCode = (b[p + 3] >> 1) & 0x07;
    if (bsCode === 0 || srCode === 15 || chCode > 10 || ssCode === 3 || ssCode === 7 || (b[p + 3] & 0x01) !== 0) continue;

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
    if (hdrEnd >= b.length) continue;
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
      if (hdrEnd + 1 >= b.length) continue;
      blockSize = b[hdrEnd] + 1;
      hdrEnd += 1;
    } else if (bsCode === 7) {
      if (hdrEnd + 2 >= b.length) continue;
      blockSize = u16be(b, hdrEnd) + 1;
      hdrEnd += 2;
    } else {
      blockSize = 256 << (bsCode - 8);
    }

    let frameSr = streamSampleRate;
    if (srCode >= 1 && srCode <= 11) frameSr = FLAC_SAMPLE_RATES[srCode];
    else if (srCode === 12) {
      if (hdrEnd + 1 >= b.length) continue;
      frameSr = b[hdrEnd] * 1000;
      hdrEnd += 1;
    } else if (srCode === 13) {
      if (hdrEnd + 2 >= b.length) continue;
      frameSr = u16be(b, hdrEnd);
      hdrEnd += 2;
    } else if (srCode === 14) {
      if (hdrEnd + 2 >= b.length) continue;
      frameSr = u16be(b, hdrEnd) * 10;
      hdrEnd += 2;
    }
    if (hdrEnd >= b.length) continue;
    if (flacCrc8(b, p, hdrEnd) !== b[hdrEnd]) continue;

    const frameChannels = chCode <= 7 ? chCode + 1 : 2;
    const scale = resampleScale(frameSr || streamSampleRate, targetSampleRate);
    frameSamples += _MathCeil(blockSize * frameChannels * scale);
    if (!_isFinite(frameSamples) || frameSamples > maxSamples) {
      return { ok: false, reason: `decoded FLAC frames exceed maximum audio sample budget (${maxSamples} samples)` };
    }
    p = hdrEnd;
  }

  return { ok: true, samples: _MathMax(declaredSamples, frameSamples) };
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
    const fromGranule = _MathCeil(st.maxGranule * st.channels * scale);
    const fromPackets = _MathCeil(st.audioPacketSamples * st.channels * scale);
    const fromDeclared = _MathCeil(st.declaredSamples * st.channels * scale);
    return _MathMax(fromGranule, fromPackets, fromDeclared);
  };

  while (pos < b.length && pages < 200_000) {
    if (pages > 0 && isAllZeroFrom(b, pos)) break;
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
        st = { codec: "vorbis", channels: ch, sampleRate: sr, blocksize1: bs1, packetsSeen: 0, audioPacketSamples: 0, maxGranule: 0, declaredSamples: 0, continuedPacket: false };
      } else if (
        pktLen >= 19 &&
        match4(b, payloadStart, 0x4f, 0x70, 0x75, 0x73) && // Opus
        match4(b, payloadStart + 4, 0x48, 0x65, 0x61, 0x64) // Head
      ) {
        const ch = b[payloadStart + 9];
        if (ch < 1 || ch > 32) return { ok: false, reason: "invalid Ogg Opus header" };
        st = { codec: "opus", channels: ch, sampleRate: 48000, blocksize1: 5760, packetsSeen: 0, audioPacketSamples: 0, maxGranule: 0, declaredSamples: 0, continuedPacket: false };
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
        st = { codec: "flac", channels: ch, sampleRate: sr, blocksize1: 65536, packetsSeen: 0, audioPacketSamples: 0, maxGranule: 0, declaredSamples: total, continuedPacket: false };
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
    let curIsCont = isCont && st.continuedPacket;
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
        } else if (st.codec === "flac" && pktIdx >= 2) {
          st.audioPacketSamples += st.blocksize1;
        }
        curPktStart = pktOffset;
        curPktLen = 0;
        curIsCont = false;
      }
    }
    st.continuedPacket = segCount > 0 && b[segTableStart + segCount - 1] === 255;

    const curTotal = completedSamples + finalizeStream(st);
    if (!_isFinite(curTotal) || curTotal > maxSamples) {
      return { ok: false, reason: `decoded Ogg exceeds maximum audio sample budget (${maxSamples} samples)` };
    }
    pos = nextPos;
  }

  let total = completedSamples;
  const entries = _ReflectApply(_MapEntries, streams, []) as IterableIterator<[number, StreamState]>;
  let count = 0;
  for (const [, st] of entries) {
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

function parseMpegFrameHeader(b: Uint8Array, pos: number): { frameSize: number; samplesPerFrame: number; channels: number; sampleRate: number } | null {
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
  return { frameSize, samplesPerFrame, channels: chMode === 3 ? 1 : 2, sampleRate: sr };
}

const ADTS_SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

function skipLeadingId3v2(b: Uint8Array): number {
  let pos = 0;
  let id3Skips = 0;
  while (pos + 10 <= b.length && b[pos] === 0x49 && b[pos + 1] === 0x44 && b[pos + 2] === 0x33 && id3Skips < 8) {
    id3Skips++;
    const flags = b[pos + 5];
    const size =
      ((b[pos + 6] & 0x7f) << 21) |
      ((b[pos + 7] & 0x7f) << 14) |
      ((b[pos + 8] & 0x7f) << 7) |
      (b[pos + 9] & 0x7f);
    pos += 10 + size + ((flags & 0x10) !== 0 ? 10 : 0);
  }
  while (pos < b.length && b[pos] === 0) pos++;
  return pos;
}

function parseAdtsFrameHeader(
  b: Uint8Array,
  pos: number,
): { frameSize: number; samplesPerFrame: number; channels: number; sampleRate: number; pce: boolean } | null {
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
  return { frameSize, samplesPerFrame: blocks * blockSamples, channels, sampleRate, pce: chCfg === 0 };
}

function estimateAdtsAac(b: Uint8Array, maxSamples: number, targetSampleRate: number): { ok: true; samples: number } | { ok: false; reason: string } {
  let pos = skipLeadingId3v2(b);
  let totalSamples = 0;
  let frames = 0;
  let totalSkipped = 0;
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
        frames++;
        const scale = resampleScale(hdr.sampleRate, targetSampleRate);
        totalSamples += _MathCeil(hdr.samplesPerFrame * hdr.channels * scale);
        if (!_isFinite(totalSamples) || totalSamples > maxSamples) {
          return { ok: false, reason: `decoded AAC audio exceeds maximum audio sample budget (${maxSamples} samples)` };
        }
        pos += hdr.frameSize;
        continue;
      }
    }
    if (frames > 0) {
      if (isAllZeroFrom(b, pos)) break;
      if (b[pos] === 0x54 && b[pos + 1] === 0x41 && b[pos + 2] === 0x47 && b.length - pos <= 256) break;
      if (match4(b, pos, 0x41, 0x50, 0x45, 0x54) && match4(b, pos + 4, 0x41, 0x47, 0x45, 0x58)) break;
    }
    if (++totalSkipped > 256) return { ok: false, reason: "invalid ADTS AAC framing" };
    pos++;
  }
  if (frames === 0) return { ok: false, reason: "no valid ADTS AAC frames found" };
  return { ok: true, samples: totalSamples };
}

function estimateMp3(
  b: Uint8Array,
  maxSamples: number,
  targetSampleRate: number,
  maxTotalSkipped?: number,
): { ok: true; samples: number } | { ok: false; reason: string } {
  let pos = skipLeadingId3v2(b);

  let totalSamples = 0;
  let frames = 0;
  let skippedNonFrame = 0;
  let totalSkipped = 0;
  while (pos + 4 <= b.length) {
    const hdr = parseMpegFrameHeader(b, pos);
    if (hdr) {
      frames++;
      skippedNonFrame = 0;
      const scale = resampleScale(hdr.sampleRate, targetSampleRate);
      totalSamples += _MathCeil(hdr.samplesPerFrame * hdr.channels * scale);
      if (!_isFinite(totalSamples) || totalSamples > maxSamples) {
        return { ok: false, reason: `decoded MPEG audio exceeds maximum audio sample budget (${maxSamples} samples)` };
      }
      pos += hdr.frameSize;
      continue;
    }
    if (frames > 0) {
      if (isAllZeroFrom(b, pos)) break;
      // ID3v1 "TAG" / "TAG+" or APEv2 "APETAGEX" trailer.
      if (b[pos] === 0x54 && b[pos + 1] === 0x41 && b[pos + 2] === 0x47 && b.length - pos <= 256) break;
      if (match4(b, pos, 0x41, 0x50, 0x45, 0x54) && match4(b, pos + 4, 0x41, 0x47, 0x45, 0x58)) break;
    }
    if (++skippedNonFrame > 65536 || (maxTotalSkipped !== undefined && ++totalSkipped > maxTotalSkipped)) {
      return { ok: false, reason: "invalid MPEG audio framing" };
    }
    pos++;
  }
  if (frames === 0) return { ok: false, reason: "no valid MPEG audio frames found" };
  return { ok: true, samples: totalSamples };
}

function estimateMp4(b: Uint8Array, maxSamples: number, targetSampleRate: number): { ok: true; samples: number } | { ok: false; reason: string } {
  let mvhdTimescale = 0;
  let mvhdDuration = 0;
  let boxCount = 0;

  type TrackInfo = {
    isAudio: boolean;
    mdhdTimescale: number;
    mdhdDuration: number;
    sttsTicks: number;
    elstTicks: number;
    channels: number;
    sampleRate: number;
  };
  const tracks: TrackInfo[] = [];

  const walkBoxes = (start: number, end: number, depth: number, track: TrackInfo | null): boolean => {
    if (depth > 16) return false;
    let pos = start;
    while (pos + 8 <= end) {
      if (++boxCount > 4096) return false;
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

      // Reject fragmented MP4s (moof/mvex) fail-closed since fragment durations are not covered by moov metadata.
      if (match4(b, pos + 4, 0x6d, 0x6f, 0x6f, 0x66) || match4(b, pos + 4, 0x6d, 0x76, 0x65, 0x78)) {
        return false;
      }
      if (match4(b, pos + 4, 0x6d, 0x6f, 0x6f, 0x76) || match4(b, pos + 4, 0x6d, 0x64, 0x69, 0x61) || match4(b, pos + 4, 0x6d, 0x69, 0x6e, 0x66) || match4(b, pos + 4, 0x73, 0x74, 0x62, 0x6c) || match4(b, pos + 4, 0x65, 0x64, 0x74, 0x73)) {
        if (!walkBoxes(bodyStart, bodyEnd, depth + 1, track)) return false;
      } else if (match4(b, pos + 4, 0x74, 0x72, 0x61, 0x6b)) {
        const curTrack: TrackInfo = { isAudio: false, mdhdTimescale: 0, mdhdDuration: 0, sttsTicks: 0, elstTicks: 0, channels: 2, sampleRate: 0 };
        if (!walkBoxes(bodyStart, bodyEnd, depth + 1, curTrack)) return false;
        if (curTrack.isAudio) tracks[tracks.length] = curTrack;
      } else if (match4(b, pos + 4, 0x6d, 0x76, 0x68, 0x64) && bodyStart + 20 <= bodyEnd) {
        const ver = b[bodyStart];
        if (ver === 0 && bodyStart + 20 <= bodyEnd) {
          mvhdTimescale = u32be(b, bodyStart + 12);
          mvhdDuration = u32be(b, bodyStart + 16);
        } else if (ver === 1 && bodyStart + 32 <= bodyEnd) {
          mvhdTimescale = u32be(b, bodyStart + 20);
          mvhdDuration = u64be(b, bodyStart + 24);
        }
      } else if (track && match4(b, pos + 4, 0x6d, 0x64, 0x68, 0x64) && bodyStart + 20 <= bodyEnd) {
        const ver = b[bodyStart];
        if (ver === 0 && bodyStart + 20 <= bodyEnd) {
          track.mdhdTimescale = u32be(b, bodyStart + 12);
          track.mdhdDuration = u32be(b, bodyStart + 16);
        } else if (ver === 1 && bodyStart + 32 <= bodyEnd) {
          track.mdhdTimescale = u32be(b, bodyStart + 20);
          track.mdhdDuration = u64be(b, bodyStart + 24);
        }
      } else if (track && match4(b, pos + 4, 0x68, 0x64, 0x6c, 0x72) && bodyStart + 12 <= bodyEnd) {
        if (match4(b, bodyStart + 8, 0x73, 0x6f, 0x75, 0x6e)) track.isAudio = true; // "soun"
      } else if (track && match4(b, pos + 4, 0x73, 0x74, 0x73, 0x64) && bodyStart + 8 <= bodyEnd) {
        const count = _MathMin(u32be(b, bodyStart + 4), 16);
        let entryPos = bodyStart + 8;
        for (let i = 0; i < count && entryPos + 36 <= bodyEnd; i++) {
          const entrySize = u32be(b, entryPos);
          if (entrySize < 36 || entryPos + entrySize > bodyEnd) break;
          const ch = u16be(b, entryPos + 24);
          const sr = u16be(b, entryPos + 32);
          if (ch >= 1 && ch <= 32) track.channels = _MathMax(track.channels, ch);
          if (sr >= 1000 && sr <= 384000) track.sampleRate = sr;
          entryPos += entrySize;
        }
      } else if (track && match4(b, pos + 4, 0x73, 0x74, 0x74, 0x73) && bodyStart + 8 <= bodyEnd) {
        const count = u32be(b, bodyStart + 4);
        if (count > 250_000 || bodyStart + 8 + count * 8 > bodyEnd) return false;
        let ticks = 0;
        for (let i = 0; i < count; i++) {
          const off = bodyStart + 8 + i * 8;
          ticks += u32be(b, off) * u32be(b, off + 4);
        }
        track.sttsTicks += ticks;
      } else if (track && match4(b, pos + 4, 0x65, 0x6c, 0x73, 0x74) && bodyStart + 8 <= bodyEnd) {
        const ver = b[bodyStart];
        const count = u32be(b, bodyStart + 4);
        const stride = ver === 1 ? 20 : 12;
        if (count > 65536 || bodyStart + 8 + count * stride > bodyEnd) return false;
        let ticks = 0;
        for (let i = 0; i < count; i++) {
          const off = bodyStart + 8 + i * stride;
          ticks += ver === 1 ? u64be(b, off) : u32be(b, off);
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
  let totalSamples = 0;
  for (let i = 0; i < tracks.length; i++) {
    const curTrack = tracks[i];
    if (curTrack.elstTicks > 0 && mvhdTimescale <= 0) {
      return { ok: false, reason: "MP4 edit list missing movie timescale" };
    }
    const sr = curTrack.sampleRate >= 1000 ? curTrack.sampleRate : curTrack.mdhdTimescale >= 1000 ? curTrack.mdhdTimescale : targetSampleRate;
    const outRate = _MathMax(sr, targetSampleRate);
    let sec = 0;
    if (curTrack.mdhdTimescale > 0) {
      sec = _MathMax(sec, curTrack.mdhdDuration / curTrack.mdhdTimescale, curTrack.sttsTicks / curTrack.mdhdTimescale);
    }
    if (mvhdTimescale > 0) {
      sec = _MathMax(sec, curTrack.elstTicks / mvhdTimescale);
      if (sec === 0) sec = mvhdDuration / mvhdTimescale;
    }
    const trackSamples = _MathCeil(sec * outRate * curTrack.channels);
    if (!_isFinite(trackSamples) || trackSamples <= 0 || totalSamples + trackSamples > maxSamples) {
      return { ok: false, reason: `decoded MP4 audio exceeds maximum audio sample budget (${maxSamples} samples)` };
    }
    totalSamples += trackSamples;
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
  if ((match4(b0(bytes), 0, 0x52, 0x49, 0x46, 0x46) || match4(bytes, 0, 0x52, 0x46, 0x36, 0x34)) && match4(bytes, 8, 0x57, 0x41, 0x56, 0x45)) {
    return estimateWav(bytes, maxSamples, targetSampleRate);
  }
  if (
    match4(bytes, 0, 0x46, 0x4f, 0x52, 0x4d) &&
    (match4(bytes, 8, 0x41, 0x49, 0x46, 0x46) || match4(bytes, 8, 0x41, 0x49, 0x46, 0x43))
  ) {
    return estimateAiff(bytes, maxSamples, targetSampleRate);
  }
  if (match4(bytes, 0, 0x66, 0x4c, 0x61, 0x43)) {
    return estimateFlac(bytes, maxSamples, targetSampleRate);
  }
  if (match4(bytes, 0, 0x4f, 0x67, 0x67, 0x53)) {
    return estimateOgg(bytes, maxSamples, targetSampleRate);
  }
  if (bytes.length >= 12 && match4(bytes, 4, 0x66, 0x74, 0x79, 0x70)) {
    return estimateMp4(bytes, maxSamples, targetSampleRate);
  }
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
    (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
  ) {
    const syncPos = skipLeadingId3v2(bytes);
    const firstAdts = syncPos + 7 <= bytes.length ? parseAdtsFrameHeader(bytes, syncPos) : null;
    if (firstAdts) {
      const nextPos = syncPos + firstAdts.frameSize;
      const confirmedAdts =
        nextPos === bytes.length ||
        (nextPos + 7 <= bytes.length && parseAdtsFrameHeader(bytes, nextPos) !== null);
      const aac = estimateAdtsAac(bytes, maxSamples, targetSampleRate);
      // Once consecutive ADTS frames (or an exact single-frame ADTS file) confirm ADTS, fail closed
      // on any framing/PCE/budget error instead of falling back to MP3 heuristics.
      if (confirmedAdts || aac.ok || (!aac.reason.includes("framing") && !aac.reason.includes("no valid ADTS"))) {
        return aac;
      }
      // Single unchained ADTS-looking prefix before MP3 frames: allow fallback ONLY if the rest
      // parses as strictly contiguous MP3 (<= 256 total non-MP3 bytes), blocking polyglot smuggling.
      return estimateMp3(bytes, maxSamples, targetSampleRate, 256);
    }
    return estimateMp3(bytes, maxSamples, targetSampleRate);
  }
  return { ok: false, reason: "unsupported or unrecognized audio container format" };
}

function b0(bytes: Uint8Array): Uint8Array {
  return bytes;
}

export interface InstallAudioGuardOptions {
  maxSamples?: number;
  maxDecodeBytes?: number;
  /** Resolve null via success callback when decodeAudioData fails with no error callback (matches @strudel/soundfonts). */
  soundfontNullOnError?: boolean;
  /** Pass pre-captured native OfflineAudioContext when caller needs to retain an internal bypass reference. */
  OfflineAudioContextCtor?: typeof OfflineAudioContext;
}

/**
 * Install non-configurable cumulative live Web Audio sample guards across:
 * - `BaseAudioContext.prototype.createBuffer`
 * - `BaseAudioContext.prototype.decodeAudioData` (pre-decode container sample bound + live budget)
 * - `globalThis.AudioBuffer` & `AudioBuffer.prototype.constructor`
 * - `globalThis.OfflineAudioContext`, `OfflineAudioContext.prototype.constructor`, & `startRendering`
 */
export function installAudioAllocationGuards(opts: InstallAudioGuardOptions = {}): AudioSampleBudget {
  const maxSamples = opts.maxSamples ?? MAX_UNTRUSTED_AUDIO_SAMPLES;
  const maxDecodeBytes = opts.maxDecodeBytes ?? MAX_DECODE_INPUT_BYTES;
  const soundfontNullOnError = Boolean(opts.soundfontNullOnError);
  const budget = createAudioSampleBudget({ maxSamples });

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
          const rejectDecode = (err: Error): Promise<AudioBuffer> => {
            if (typeof failure === "function") {
              try {
                failure(err as unknown as DOMException);
              } catch {
                /* ignore callback throw */
              }
              return _PromiseReject(err);
            }
            if (soundfontNullOnError && typeof success === "function") {
              try {
                success(null as unknown as AudioBuffer);
              } catch {
                /* ignore callback throw */
              }
              return _PromiseResolve(null as unknown as AudioBuffer);
            }
            return _PromiseReject(err);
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

          const settled = _ReflectApply(_PromiseThen, nativePromise, [
            (decoded: AudioBuffer) => {
              rollback();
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
            (err: DOMException) => {
              rollback();
              if (typeof failure === "function") {
                failure(err);
                throw err;
              }
              if (soundfontNullOnError && typeof success === "function") {
                success(null as unknown as AudioBuffer);
                return null as unknown as AudioBuffer;
              }
              throw err;
            },
          ]) as Promise<AudioBuffer>;
          return settled;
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
        if (argArray.length >= 1 && raw && typeof raw === "object") {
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
    opts.OfflineAudioContextCtor ?? (typeof OfflineAudioContext !== "undefined" ? OfflineAudioContext : undefined);
  if (NativeOfflineAudioContext) {
    const oacRecords = new _WeakMap<object, { samples: number; token: object; transferred: boolean }>();
    const srDesc = _ObjectGetOwnPropertyDescriptor(NativeOfflineAudioContext.prototype, "startRendering");
    if (srDesc && typeof srDesc.value === "function") {
      const origStartRendering = srDesc.value as (this: OfflineAudioContext) => Promise<AudioBuffer>;
      _ObjectDefineProperty(NativeOfflineAudioContext.prototype, "startRendering", {
        configurable: false,
        writable: false,
        enumerable: srDesc.enumerable ?? true,
        value(this: OfflineAudioContext) {
          const rec = _ReflectApply(_WeakMapGet, oacRecords, [this]) as { samples: number; token: object; transferred: boolean } | undefined;
          const promise = _ReflectApply(origStartRendering, this, []) as Promise<AudioBuffer>;
          if (!rec) return promise;
          return _ReflectApply(_PromiseThen, promise, [
            (buf: AudioBuffer) => {
              if (buf && typeof buf === "object" && !rec.transferred) {
                rec.transferred = true;
                budget.transfer(rec.token, buf, rec.samples);
              }
              return buf;
            },
          ]) as Promise<AudioBuffer>;
        },
      });
    }

    const CappedOfflineAudioContext: typeof OfflineAudioContext = new _Proxy(NativeOfflineAudioContext, {
      construct(target, argArray, newTarget): OfflineAudioContext {
        const nt = newTarget === CappedOfflineAudioContext ? target : newTarget;
        if (argArray.length === 1 && argArray[0] && typeof argArray[0] === "object") {
          const rec = argArray[0] as Record<string, unknown>;
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          const hasCh = rec.numberOfChannels !== undefined;
          const ch = hasCh ? _Number(rec.numberOfChannels) : 1;
          const len = _Number(rec.length);
          const sr = _Number(rec.sampleRate);
          const samples = computeAudioSampleCount(ch, len);
          const rollback = budget.reserve(samples, "OfflineAudioContext");
          if (hasCh) clean.numberOfChannels = ch;
          clean.length = len;
          clean.sampleRate = sr;
          try {
            const ctx = _ReflectConstruct(target, [clean], nt) as OfflineAudioContext;
            const token = _ObjectCreate(null) as object;
            budget.commit(ctx, samples, rollback, token);
            _ReflectApply(_WeakMapSet, oacRecords, [ctx, { samples, token, transferred: false }]);
            return ctx;
          } catch (err) {
            rollback();
            throw err;
          }
        }
        if (argArray.length >= 3) {
          const ch = _Number(argArray[0]);
          const len = _Number(argArray[1]);
          const sr = _Number(argArray[2]);
          const samples = computeAudioSampleCount(ch, len);
          const rollback = budget.reserve(samples, "OfflineAudioContext");
          try {
            const ctx = _ReflectConstruct(target, [ch, len, sr], nt) as OfflineAudioContext;
            const token = _ObjectCreate(null) as object;
            budget.commit(ctx, samples, rollback, token);
            _ReflectApply(_WeakMapSet, oacRecords, [ctx, { samples, token, transferred: false }]);
            return ctx;
          } catch (err) {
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
  }

  return budget;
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
    recordTick(start: number, haps: ReadonlyArray<GuardedHapLike | null | undefined>, maxTickOnsets: number): boolean {
      const startBucket = _isFinite(start) ? _MathFloor(start) : 0;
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
      for (const [c, onsetMap] of tickEntries) {
        const entry = getCycle(c);
        const onsetEntries = _ReflectApply(_MapEntries, onsetMap, []) as IterableIterator<[number, number]>;
        for (const [onset, countInTick] of onsetEntries) {
          const prev = (_ReflectApply(_MapGet, entry.perOnset, [onset]) as number | undefined) ?? 0;
          if (countInTick > prev) {
            entry.total += countInTick - prev;
            _ReflectApply(_MapSet, entry.perOnset, [onset, countInTick]);
            if (entry.total > maxCycleEvents) return false;
          }
        }
      }

      // Prune completed cycles behind the playhead so long sessions keep bounded state.
      const size = _MapSizeGet ? (_ReflectApply(_MapSizeGet, cycles, []) as number) : 0;
      if (size > 4) {
        const cutoff = startBucket - 2;
        const keys = _ReflectApply(_MapKeys, cycles, []) as IterableIterator<number>;
        for (const k of keys) {
          if (k < cutoff) _ReflectApply(_MapDelete, cycles, [k]);
        }
      }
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
