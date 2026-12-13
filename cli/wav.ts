/**
 * RIFF/WAVE encoding and decoding for the CLI. Encoding is deterministic
 * (no dither): integer formats clip to [-1, 1] and round; 32-bit float keeps
 * values beyond full scale (so a float render or stem never clips).
 */

export type BitDepth = 16 | 24 | 32;

export const MIN_WAV_SAMPLE_RATE = 1000;
export const MAX_WAV_SAMPLE_RATE = 768000;
export const MAX_WAV_CHANNELS = 64;
export const MAX_WAV_DECODED_BYTES = 1.5 * 1024 ** 3;

export interface DecodedWav {
  sampleRate: number;
  bitDepth: number;
  float: boolean;
  channels: Float32Array[];
}

export function encodeWav(channels: Float32Array[], sampleRate: number, bitDepth: BitDepth = 16): Uint8Array {
  if (!channels.length) throw new Error("encodeWav: no channels");
  if (channels.length > MAX_WAV_CHANNELS) throw new Error(`encodeWav: too many channels (${channels.length} > ${MAX_WAV_CHANNELS})`);
  if (bitDepth !== 16 && bitDepth !== 24 && bitDepth !== 32) throw new Error(`encodeWav: unsupported bit depth ${String(bitDepth)}`);
  const frames = channels[0].length;
  for (const c of channels) if (c.length !== frames) throw new Error("encodeWav: channels differ in length");
  if (!Number.isInteger(sampleRate) || sampleRate < MIN_WAV_SAMPLE_RATE || sampleRate > MAX_WAV_SAMPLE_RATE) throw new Error(`encodeWav: bad sample rate ${sampleRate}`);
  const float = bitDepth === 32;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = bytesPerSample * channels.length;
  const dataBytes = frames * blockAlign;
  if (dataBytes > 0xffffffff - 36) throw new Error("encodeWav: output exceeds the RIFF size limit");
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) out[offset + i] = text.charCodeAt(i);
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, float ? 3 : 1, true);
  view.setUint16(22, channels.length, true);
  view.setUint32(24, sampleRate, true);
  if (sampleRate * blockAlign > 0xffffffff) throw new Error("encodeWav: byte rate exceeds the WAV header field");
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  ascii(36, "data");
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (const channel of channels) {
      const raw = channel[i];
      const s = Number.isFinite(raw) ? (float ? raw : Math.max(-1, Math.min(1, raw))) : 0;
      if (float) view.setFloat32(offset, s, true);
      else if (bitDepth === 16) view.setInt16(offset, Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), true);
      else {
        const v = Math.round(s < 0 ? s * 0x800000 : s * 0x7fffff);
        out[offset] = v & 0xff;
        out[offset + 1] = (v >> 8) & 0xff;
        out[offset + 2] = (v >> 16) & 0xff;
      }
      offset += bytesPerSample;
    }
  }
  return out;
}

export function decodeWav(bytes: Uint8Array, maxDecodedBytes = MAX_WAV_DECODED_BYTES): DecodedWav {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
  // RF64 (ffmpeg -rf64 auto for > 4 GiB) has the same layout with 0xFFFFFFFF chunk sizes.
  if (bytes.length < 12 || (tag(0) !== "RIFF" && tag(0) !== "RF64") || tag(8) !== "WAVE") throw new Error("not a RIFF/WAVE file");
  let offset = 12;
  let foundFmt = false;
  let format = 0;
  let channelCount = 0;
  let sampleRate = 0;
  let bitDepth = 0;
  let data: { start: number; length: number } | null = null;
  let rf64DataSize: number | undefined;
  while (offset + 8 <= bytes.length) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt " && size >= 16 && body + 16 <= bytes.length) {
      if (foundFmt) throw new Error("WAV has duplicate fmt chunk");
      foundFmt = true;
      format = view.getUint16(body, true);
      channelCount = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bitDepth = view.getUint16(body + 14, true);
      if (format === 0xfffe && size >= 40 && body + 40 <= bytes.length) format = view.getUint16(body + 24, true);
    } else if (id === "ds64" && size >= 16 && body + 16 <= bytes.length) {
      // RF64: the 64-bit data size lives in ds64 (bytes 8..15 of its body).
      rf64DataSize = view.getUint32(body + 8, true) + view.getUint32(body + 12, true) * 2 ** 32;
    } else if (id === "data") {
      const declared = size === 0xffffffff ? (rf64DataSize ?? bytes.length - body) : size;
      if (declared > bytes.length - body) throw new Error(`WAV data chunk declares ${declared} bytes but only ${bytes.length - body} are present (file truncated?)`);
      data = { start: body, length: declared };
      // Stop at the first data chunk to match readWavHeader() and fixStreamedWav() and prevent
      // trailing fmt/data chunks from desyncing pre-decode checks.
      break;
    }
    offset = body + size + (size % 2);
  }
  if (!data || !channelCount || !sampleRate) throw new Error("WAV is missing fmt or data chunk");
  if (channelCount > MAX_WAV_CHANNELS) throw new Error(`WAV has unsupported channel count ${channelCount} (maximum ${MAX_WAV_CHANNELS})`);
  if (sampleRate < MIN_WAV_SAMPLE_RATE || sampleRate > MAX_WAV_SAMPLE_RATE) {
    throw new Error(`WAV has unsupported sample rate ${sampleRate} Hz (supported ${MIN_WAV_SAMPLE_RATE}..${MAX_WAV_SAMPLE_RATE} Hz)`);
  }
  const float = format === 3;
  if (format !== 1 && format !== 3) throw new Error(`unsupported WAV format ${format}; use PCM or IEEE float`);
  const bytesPerSample = bitDepth / 8;
  if ((!float && ![1, 2, 3, 4].includes(bytesPerSample)) || (float && bitDepth !== 32 && bitDepth !== 64)) throw new Error(`unsupported bit depth ${bitDepth}`);
  const frameSize = bytesPerSample * channelCount;
  if (data.length % frameSize !== 0) throw new Error("WAV data chunk ends mid-frame");
  const frames = data.length / frameSize;
  const decodedLimit = Number.isFinite(maxDecodedBytes) ? Math.max(0, maxDecodedBytes) : MAX_WAV_DECODED_BYTES;
  if (frames * channelCount * 4 > decodedLimit) {
    throw new Error(`WAV decodes to ${frames * channelCount * 4} bytes of float audio, exceeding maximum ${decodedLimit}`);
  }
  const channels = Array.from({ length: channelCount }, () => new Float32Array(frames));
  let p = data.start;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channelCount; c++) {
      let v: number;
      if (float) {
        v = Math.fround(bitDepth === 64 ? view.getFloat64(p, true) : view.getFloat32(p, true));
        if (!Number.isFinite(v)) v = 0;
      }
      else if (bitDepth === 8) v = (bytes[p] - 128) / 128;
      else if (bitDepth === 16) v = view.getInt16(p, true) / 0x8000;
      else if (bitDepth === 24) {
        let x = bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16);
        if (x & 0x800000) x -= 0x1000000;
        v = x / 0x800000;
      } else v = view.getInt32(p, true) / 0x80000000;
      channels[c][i] = v;
      p += bytesPerSample;
    }
  }
  return { sampleRate, bitDepth, float, channels };
}
