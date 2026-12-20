// A normal PCM WAVE with a trailing RIFF chunk. Players can skip the chunk.
// OMNI v1: one version byte, one kind byte (1=project JSON, 2=Strudel), UTF-8 source.
export function projectWave(wav: Uint8Array, source: { text: string; json: boolean }): Uint8Array {
  const text = new TextEncoder().encode(source.text);
  const size = 2 + text.length;
  const leadPad = (wav.length - 44) & 1;
  const total = wav.length + leadPad + 8 + size + (size & 1);
  if (total > 256 * 1024 * 1024) throw Error("Web project exceeds 256 MiB. Shorten the render or use 16-bit audio.");
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  bytes.set(wav);
  const chunkOffset = wav.length + leadPad;
  view.setUint32(4, total - 8, true);
  bytes.set([79, 77, 78, 73], chunkOffset);
  view.setUint32(chunkOffset + 4, size, true);
  bytes.set([1, source.json ? 1 : 2], chunkOffset + 8);
  bytes.set(text, chunkOffset + 10);
  return bytes;
}
