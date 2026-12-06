/**
 * Small, strict argument parser for the omnisynth CLI. Unknown flags are
 * errors (agents get a precise message instead of a silently ignored typo).
 * Supports `--flag value`, `--flag=value`, boolean `--flag` / `--no-flag`,
 * repeatable flags, `-h`, and negative numbers as values (`--normalize -14`).
 */

export type FlagType = "string" | "number" | "boolean";

export interface FlagSpec {
  type: FlagType;
  /** Repeatable: values collect into an array. */
  multiple?: boolean;
  description?: string;
  /** Placeholder shown in help, e.g. "N" or "FILE". */
  value?: string;
}

export type FlagSpecs = Record<string, FlagSpec>;
export type FlagValue = string | number | boolean | Array<string | number>;

export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, FlagValue>;
}

export class ArgError extends Error {}

const NUMBER = /^[-+]?(\d+(\.\d*)?|\.\d+)(e[-+]?\d+)?$/i;

function coerce(name: string, spec: FlagSpec, raw: string): string | number {
  if (spec.type === "number") {
    if (!NUMBER.test(raw.trim())) throw new ArgError(`--${name} expects a number, got "${raw}"`);
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new ArgError(`--${name} must be a finite number, got "${raw}"`);
    return n;
  }
  return raw;
}

export function parseArgs(argv: string[], specs: FlagSpecs): ParsedArgs {
  const positionals: string[] = [];
  const flags = Object.create(null) as Record<string, FlagValue>;
  const set = (name: string, spec: FlagSpec, value: string | number | boolean) => {
    if (spec.multiple) {
      const list = (Object.hasOwn(flags, name) ? (flags[name] as Array<string | number>) : undefined) ?? [];
      list.push(value as string | number);
      flags[name] = list;
    } else flags[name] = value;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-h") {
      flags.help = true;
      continue;
    }
    if (!arg.startsWith("--") || arg === "-") {
      if (arg.startsWith("-") && arg.length > 1 && !NUMBER.test(arg)) throw new ArgError(`unknown short option ${arg}; use long --flags`);
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    let name = eq > 0 ? arg.slice(2, eq) : arg.slice(2);
    const inline = eq > 0 ? arg.slice(eq + 1) : undefined;
    if (name === "help") {
      flags.help = true;
      continue;
    }
    let spec = Object.hasOwn(specs, name) ? specs[name] : undefined;
    if (!spec && name.startsWith("no-")) {
      const base = name.slice(3);
      if (Object.hasOwn(specs, base) && specs[base].type === "boolean") {
        name = base;
        spec = specs[name];
        if (inline !== undefined) throw new ArgError(`--no-${name} does not take a value`);
        flags[name] = false;
        continue;
      }
    }
    if (!spec) throw new ArgError(`unknown flag --${name}`);
    if (spec.type === "boolean") {
      if (inline === undefined) flags[name] = true;
      else if (/^(true|1|yes)$/i.test(inline)) flags[name] = true;
      else if (/^(false|0|no)$/i.test(inline)) flags[name] = false;
      else throw new ArgError(`--${name} is a boolean flag, got "${inline}"`);
      continue;
    }
    let raw = inline;
    if (raw === undefined) {
      const next = argv[i + 1];
      // A following token is a value unless it is another flag; negative numbers and "-" are values.
      if (next === undefined || (next.startsWith("-") && next !== "-" && !NUMBER.test(next))) throw new ArgError(`--${name} needs a value`);
      raw = next;
      i++;
    }
    set(name, spec, coerce(name, spec, raw));
  }
  return { positionals, flags };
}

export function str(flags: Record<string, FlagValue>, name: string): string | undefined {
  const v = Object.hasOwn(flags, name) ? flags[name] : undefined;
  return typeof v === "string" ? v : undefined;
}
export function num(flags: Record<string, FlagValue>, name: string): number | undefined {
  const v = Object.hasOwn(flags, name) ? flags[name] : undefined;
  return typeof v === "number" ? v : undefined;
}
export function bool(flags: Record<string, FlagValue>, name: string): boolean {
  return Object.hasOwn(flags, name) && flags[name] === true;
}
export function list(flags: Record<string, FlagValue>, name: string): string[] {
  const v = Object.hasOwn(flags, name) ? flags[name] : undefined;
  return Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : [];
}

/** "7/8" → [7, 8]; validates beats 1..32 and unit in 1,2,4,8,16,32. */
export function parseMeter(value: string): [number, number] {
  const m = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(value);
  if (!m) throw new ArgError(`meter must look like 7/8, got "${value}"`);
  const beats = Number(m[1]);
  const unit = Number(m[2]);
  if (beats < 1 || beats > 32 || ![1, 2, 4, 8, 16, 32].includes(unit)) throw new ArgError(`unsupported meter ${value}`);
  return [beats, unit];
}

/**
 * Strudel tempo: one cycle is one bar. `bpm` counts quarter notes, so a bar of
 * beats/unit lasts beats*4/unit quarter notes and cps = bpm / 60 / (beats*4/unit).
 * 4/4 at 120 bpm → 0.5 cps (setcpm(120/4)); 7/8 at 112 bpm → 112/60/3.5 ≈ 0.533 cps.
 */
export function bpmToCps(bpm: number, meter: [number, number] = [4, 4]): number {
  const quartersPerBar = (meter[0] * 4) / meter[1];
  return bpm / 60 / quartersPerBar;
}

export function formatHelp(usage: string, specs: FlagSpecs, notes?: string): string {
  const rows = Object.entries(specs).map(([name, spec]) => {
    const left = `  --${name}${spec.type === "boolean" ? "" : ` <${spec.value ?? (spec.type === "number" ? "N" : "VALUE")}>`}${spec.multiple ? " (repeatable)" : ""}`;
    return `${left.padEnd(34)} ${spec.description ?? ""}`;
  });
  return [`Usage: ${usage}`, "", ...(rows.length ? ["Flags:", ...rows] : []), ...(notes ? ["", notes] : [])].join("\n");
}
