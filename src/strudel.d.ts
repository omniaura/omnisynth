declare module "@strudel/web" {
  export const Pattern: { prototype?: Record<string, unknown> };
  export const TimeSpan: { prototype?: Record<string, unknown> };
  export function initStrudel(options?: Record<string, unknown>): Promise<{
    scheduler: { now(): number; cps: number; setCps(cps: number): void; start(): Promise<void>; stop(): void };
    start(): Promise<void>;
    stop(): void;
  }>;
  export function evaluate(code: string, play?: boolean): Promise<unknown>;
  export function register(name: string, fn: (...args: any[]) => unknown, patternify?: boolean, preserveSteps?: boolean): unknown;
  export function hush(): void;
  export function getAudioContext(): AudioContext;
  export function getAnalyserById(id: number, fftSize?: number): AnalyserNode;
  export function getSuperdoughAudioController(): unknown;
  export function resetGlobalEffects(): void;
  export function reset_timelines(): void;
}
