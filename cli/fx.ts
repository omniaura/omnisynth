import { ArgError } from "./args.ts";
import { sanitizeCliText } from "../shared/sanitize.ts";
import { FX_TYPES } from "../src/engine/fx.ts";

/** Turns `omnisynth fx …` into the same edit_fx call the producer makes. */
export const FX_USAGE = "omnisynth fx <track|master> [show|add|set|remove|move|bypass|enable|replace|clear|reset] [effect|index] [to] [--set name=value]… [--at N]";
export const FX_NOTES = `Examples (the app must be open):
  omnisynth fx bass                                   show the chain, its settings and what moves them
  omnisynth fx bass add delay --set delayTime=8n. --set wet=0.25
  omnisynth fx bass add filter --at 0 --set frequency=900
  omnisynth fx bass set 1 --set wet=0.4
  omnisynth fx bass move 2 0
  omnisynth fx bass bypass 1                          silence an effect at no CPU cost; enable 1 brings it back
  omnisynth fx master add compressor --set threshold=-18
  omnisynth fx bass reset                             back to the instrument's own effects
  omnisynth fx types                                  every effect with its settings and ranges (works offline)`;

export function formatFxTypes(): string {
  return Object.entries(FX_TYPES).map(([type, { settings, choices }]) => `${type.padEnd(14)} ${[
    ...Object.entries(settings).map(([name, { value, min, max, notes }]) => `${name}=${value} (${min}..${max}${notes ? " or 8n." : ""})`),
    ...Object.entries(choices ?? {}).map(([name, options]) => `${name}=${options.join("|")}`),
  ].join("  ")}`).join("\n");
}

function settings(pairs: string[]): Record<string, number | string> {
  return Object.fromEntries(pairs.map((pair) => {
    const eq = pair.indexOf("=");
    if (eq < 1 || eq === pair.length - 1) throw new ArgError(`--set takes name=value, got "${pair}"`);
    const value = pair.slice(eq + 1);
    return [pair.slice(0, eq), Number.isFinite(Number(value)) ? Number(value) : value];
  }));
}

export function fxCall(positionals: string[], pairs: string[], at?: number): { tool: "get_fx" | "edit_fx"; args: Record<string, unknown> } {
  const [target, verb = "show", first, second, ...extra] = positionals;
  if (!target) throw new ArgError("missing track id (or master)");
  const spare = extra[0] ?? (verb === "move" ? undefined : second);
  if (spare !== undefined) throw new ArgError(`unexpected "${spare}"`);
  const whole = (value: string | undefined, name: string): number => {
    if (value === undefined || !/^\d+$/.test(value)) throw new ArgError(`fx ${verb} needs ${name} (see omnisynth fx ${target})`);
    return Number(value);
  };
  const effect = (type: string | undefined) => {
    if (!type) throw new ArgError(`fx ${verb} needs an effect: ${Object.keys(FX_TYPES).join(", ")}`);
    return { type, ...settings(pairs) };
  };
  const none = () => { if (first !== undefined) throw new ArgError(`unexpected "${first}"`); };
  if (pairs.length && !["add", "set", "replace"].includes(verb)) throw new ArgError(`fx ${verb} does not take --set`);
  if (at !== undefined && verb !== "add" && verb !== "replace") throw new ArgError(`fx ${verb} does not take --at`);
  if (at !== undefined && (!Number.isInteger(at) || at < 0)) throw new ArgError("--at must be a whole number from 0");
  const edit = (args: Record<string, unknown>) => ({ tool: "edit_fx" as const, args: { target, ...args } });
  switch (verb) {
    case "show": none(); return { tool: "get_fx", args: { target } };
    case "add": return edit({ action: "add", effect: effect(first), ...(at === undefined ? {} : { index: at }) });
    case "replace": {
      if (at === undefined) throw new ArgError("fx replace needs --at, the index to replace");
      return edit({ action: "replace", index: at, effect: effect(first) });
    }
    case "set":
      if (!pairs.length) throw new ArgError("fx set needs at least one --set name=value");
      return edit({ action: "set", index: whole(first, "an index"), settings: settings(pairs) });
    case "remove": return edit({ action: "remove", index: whole(first, "an index") });
    case "move": return edit({ action: "move", index: whole(first, "an index"), to: whole(second, "the new index") });
    case "bypass": return edit({ action: "bypass", index: whole(first, "an index"), bypass: true });
    case "enable": return edit({ action: "bypass", index: whole(first, "an index"), bypass: false });
    case "clear":
    case "reset": none(); return edit({ action: verb });
    default: throw new ArgError(`unknown fx action "${verb}"`);
  }
}

interface View { index: number; type: string; from: string; bypassed: boolean; settings: Array<{ name: string; value: unknown }>; movedBy: string[] }

export function formatFx(chain: View[]): string {
  if (!Array.isArray(chain) || !chain.length) return "no effects";
  const rows = chain.filter((fx): fx is View => Boolean(fx) && typeof fx === "object");
  if (!rows.length) return "no effects";
  return rows
    .map((fx) => {
      const safeIndex = sanitizeCliText(String(fx.index ?? ""), 24);
      const safeType = sanitizeCliText(String(fx.type ?? ""), 64);
      const safeFrom = sanitizeCliText(String(fx.from ?? ""), 32);
      const safeSettings = (Array.isArray(fx.settings) ? fx.settings : [])
        .filter((item): item is { name: string; value: unknown } => Boolean(item) && typeof item === "object")
        .map(({ name, value }) => {
          const safeName = sanitizeCliText(String(name ?? ""), 64);
          const safeVal =
            typeof value === "number" ? String(Math.round(value * 1000) / 1000) : sanitizeCliText(String(value ?? ""), 128);
          return `${safeName}=${safeVal}`;
        })
        .join(" ");
      const safeMovedBy = (Array.isArray(fx.movedBy) ? fx.movedBy : [])
        .map((m) => sanitizeCliText(String(m ?? ""), 128))
        .filter(Boolean);
      return `${safeIndex}  ${safeType.padEnd(14)}${fx.bypassed ? "off  " : "on   "}${safeFrom.padEnd(11)}${safeSettings}${safeMovedBy.length ? `  moved by ${safeMovedBy.join(", ")}` : ""}`;
    })
    .join("\n");
}
