const MAX_VOICE_BLOB_BYTES = 25 * 1024 * 1024;
const VOICE_SAMPLE_RATE = 24000;
const MAX_VOICE_SAMPLES = VOICE_SAMPLE_RATE * 65;

// Browser recordings are usually WebM. Router audio parts need PCM WAV or MP3.
export async function voiceFile(blob: Blob): Promise<File> {
  if (blob.size <= 0) throw new Error("No audio captured");
  if (blob.size > MAX_VOICE_BLOB_BYTES) throw new Error("Recording exceeds maximum size");
  const context = new OfflineAudioContext(1, 1, VOICE_SAMPLE_RATE);
  const audio = await context.decodeAudioData(await blob.arrayBuffer());
  const rawSamples = audio.getChannelData(0);
  if (!rawSamples.length) throw new Error("No audio captured");
  const samples = rawSamples.length > MAX_VOICE_SAMPLES ? rawSamples.subarray(0, MAX_VOICE_SAMPLES) : rawSamples;
  const data = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const write = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) data.setUint8(offset + i, text.charCodeAt(i));
  };
  write(0, "RIFF");
  data.setUint32(4, data.byteLength - 8, true);
  write(8, "WAVEfmt ");
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, audio.sampleRate, true);
  data.setUint32(28, audio.sampleRate * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  write(36, "data");
  data.setUint32(40, samples.length * 2, true);
  samples.forEach((value, i) => data.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, value)) * 32767), true));
  return new File([data.buffer], "Voice prompt.wav", { type: "audio/wav" });
}
