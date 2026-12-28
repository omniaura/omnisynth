import type * as Tone from "tone";

const loaded = new WeakMap<object, Map<string, Promise<void>>>();

/**
 * Load an audio worklet module once per audio context.
 *
 * Do not use Tone's `context.addAudioWorkletModule`: it remembers only the first
 * module it is ever given and silently ignores the rest. A song with a bitcrusher
 * therefore kept the voice recorder from loading, and the other way round.
 */
export function loadWorklet(context: Tone.BaseContext, source: string): Promise<void> {
  const raw = context.rawContext as unknown as BaseAudioContext;
  let modules = loaded.get(raw);
  if (!modules) loaded.set(raw, (modules = new Map()));
  const existing = modules.get(source);
  if (existing) return existing;
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  const loading = Promise.resolve(raw.audioWorklet.addModule(url)).finally(() => URL.revokeObjectURL(url));
  modules.set(source, loading);
  // A failed load can be tried again.
  loading.catch(() => modules.delete(source));
  return loading;
}
