import { MAX_STEPS, MarkovChain, Mutators, STEPS_PER_BAR, normalizeNote, scaleNotes, type Step, type Subdivision } from "./patterns";

const MAX_RULES_PER_TRACK = 32;
const MAX_OPS_PER_RULE = 32;
const MAX_GENETIC_POPULATION = 64;
const MAX_GENETIC_GENERATIONS = 50;
const MAX_GENETIC_STEP_BUDGET = 262_144;
export const MAX_EVOLUTION_STEP_BUDGET = 262_144;
export const MAX_LSYSTEM_RULES = 64;
export const MAX_LSYSTEM_RULE_CHARS = 256;
export const MAX_LSYSTEM_TOTAL_RULE_CHARS = 2048;
export const MAX_LSYSTEM_AXIOM_CHARS = 512;

export interface EvolutionStepBudget {
  remaining: number;
}

export const VALID_EVOLVE_OP_TYPES: ReadonlySet<string> = new Set([
  "markov",
  "cellular",
  "lsystem",
  "genetic",
  "euclid_morph",
  "rotate",
  "dropout",
  "humanize",
  "density",
  "transpose_scale",
  "stutter",
  "probability",
  "reverse",
  "param_walk",
  "reset",
]);

/** The tonic of a free-form key ("Eb minor", "f#", "C") as a note name; fill notes are built from it. */
function tonic(key: string): string {
  const m = /^\s*([A-Ga-g][#b]?)/.exec(key ?? "");
  return normalizeNote(m ? m[1] : "C");
}

/**
 * Evolution engine: generative algorithms and bar-synced rules that mutate
 * patterns (and parameters) while the song plays. Everything here is pure —
 * the engine owns scheduling and applies the results.
 */

export type EvolveOp =
  | { type: "markov"; order?: number; temperature?: number; length?: number }
  | { type: "cellular"; rule?: number; seed?: "pattern" | "random" | "center"; wrap?: boolean }
  | { type: "lsystem"; axiom?: string; rules?: Record<string, string>; depth?: number; octave?: number }
  | { type: "genetic"; generations?: number; population?: number; mutation?: number; density?: number; syncopation?: number; similarity?: number }
  | { type: "euclid_morph"; delta?: number; min?: number; max?: number; rotation?: number }
  | { type: "rotate"; steps?: number }
  | { type: "dropout"; probability?: number }
  | { type: "humanize"; amount?: number; timing?: number }
  | { type: "density"; density?: number; delta?: number }
  | { type: "transpose_scale"; degrees?: number; random?: boolean }
  | { type: "stutter"; probability?: number; max_ratchet?: number }
  | { type: "probability"; prob?: number; delta?: number }
  | { type: "reverse" }
  | { type: "param_walk"; path: string; step?: number; min?: number; max?: number }
  | { type: "reset" };

export interface EvolveRule {
  id: string;
  /** Fire every N bars (section-local bar count). */
  every: number;
  /** Chance the rule fires when due (default 1). */
  prob?: number;
  ops: EvolveOp[];
  /** Constraints applied after ops. */
  min_density?: number;
  max_density?: number;
  /** Stop after this many firings (undefined = forever). */
  max_generations?: number;
  /** Internal counters. */
  fired?: number;
}

export interface EvolveContext {
  key: string;
  scale: string;
  isDrum: boolean;
  /** Pattern the track started with; used by reset and similarity fitness. */
  seed: Step[];
  subdivision: string;
}

export function density(steps: Step[]): number {
  if (steps.length === 0) return 0;
  return steps.filter((s) => !s.rest).length / steps.length;
}

/**
 * Fraction of hits landing off the beat on the pattern's own grid: the off-8th
 * on an 8n grid, odd 16ths ("e" and "a") on 16n/32n grids, never on a 4n grid.
 */
export function syncopation(steps: Step[], subdivision: string = "16n"): number {
  const hits = steps.map((s, i) => (!s.rest ? i : -1)).filter((i) => i >= 0);
  if (!hits.length) return 0;
  const perBeat = (STEPS_PER_BAR[subdivision as Subdivision] ?? 16) / 4;
  if (perBeat <= 1) return 0;
  const offBeat = (i: number) => (perBeat === 2 ? i % 2 === 1 : Math.floor(((i % perBeat) * 4) / perBeat) % 2 === 1);
  return hits.filter(offBeat).length / hits.length;
}

export function similarity(a: Step[], b: Step[]): number {
  const n = Math.max(a.length, b.length);
  if (!n) return 1;
  let same = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i % a.length];
    const y = b[i % b.length];
    if (Boolean(x?.rest) === Boolean(y?.rest)) same++;
  }
  return same / n;
}

/** Elementary cellular automaton over the on/off mask of the pattern. */
export function cellular(steps: Step[], rule = 90, seedMode: "pattern" | "random" | "center" = "pattern", wrap = true, fill: Step = { hit: true, duration: "16n" }): Step[] {
  const n = Math.min(MAX_STEPS, steps.length || 16);
  const safeFill: Step = {
    ...fill,
    ...(typeof fill.note === "string" ? { note: fill.note.slice(0, 32) } : {}),
    duration: typeof fill.duration === "string" && fill.duration.trim().length > 0 ? fill.duration.slice(0, 16) : "16n",
  };
  let cells: number[];
  if (seedMode === "random") cells = Array.from({ length: n }, () => (Math.random() < 0.3 ? 1 : 0));
  else if (seedMode === "center") cells = Array.from({ length: n }, (_, i) => (i === Math.floor(n / 2) ? 1 : 0));
  else cells = steps.slice(0, n).map((s) => (s.rest ? 0 : 1));
  const next: number[] = [];
  for (let i = 0; i < n; i++) {
    const l = wrap ? cells[(i - 1 + n) % n] : (cells[i - 1] ?? 0);
    const c = cells[i];
    const r = wrap ? cells[(i + 1) % n] : (cells[i + 1] ?? 0);
    const idx = (l << 2) | (c << 1) | r;
    next.push((rule >> idx) & 1);
  }
  // Never let the automaton die or saturate completely.
  const on = next.reduce((a, b) => a + b, 0);
  if (on === 0 || on === n) next[0] = on === 0 ? 1 : 0;
  return next.map((v, i) => {
    if (steps[i]?.lock) return steps[i];
    if (!v) return { rest: true };
    const prev = steps[i] && !steps[i].rest ? steps[i] : safeFill;
    return { ...prev, velocity: prev.velocity ?? 0.8 };
  });
}

/**
 * Lindenmayer system over scale degrees. Symbols: digits 0-6 = scale degree,
 * "+"/"-" = octave up/down for following notes, "." = rest, "[" "]" ignored.
 * Default rules grow a motif into a longer, self-similar line.
 */
export function lsystem(
  key: string,
  scale: string,
  axiom = "0 2 4 .",
  rules: Record<string, string> = { "0": "0 2", "2": "4 .", "4": "2 0 +4", ".": ". 0" },
  depth = 2,
  octave = 4,
  length = 32,
  duration = "8n",
  budget?: EvolutionStepBudget,
): Step[] {
  const safeAxiom = typeof axiom === "string" ? axiom.slice(0, MAX_LSYSTEM_AXIOM_CHARS) : "0 2 4 .";
  const safeRules = rules && typeof rules === "object" && !Array.isArray(rules) ? rules : {};
  const safeDepth = Number.isFinite(depth) ? Math.max(0, Math.min(6, Math.floor(depth))) : 2;
  const safeOctave = Number.isFinite(octave) ? Math.max(0, Math.min(8, Math.floor(octave))) : 4;
  const safeLength = Number.isFinite(length) ? Math.max(1, Math.min(MAX_STEPS, Math.floor(length))) : 32;
  const safeDuration = typeof duration === "string" && duration.trim().length > 0 ? duration.slice(0, 16) : "8n";
  const ruleKeys = Object.keys(safeRules);
  if (ruleKeys.length > MAX_LSYSTEM_RULES) throw new Error(`at most ${MAX_LSYSTEM_RULES} L-system rules`);
  const chargeBudget = (units: number): boolean => {
    if (!budget) return true;
    const cost = Math.max(1, units);
    if (budget.remaining < cost) {
      budget.remaining = 0;
      return false;
    }
    budget.remaining -= cost;
    return true;
  };
  let s = safeAxiom.trim().replace(/([+-])(?=\d)/g, "$1 ").split(/\s+/).filter(Boolean);
  const maxSymbols = 4096;
  if (s.length > maxSymbols) s = s.slice(0, maxSymbols);
  // Lazily tokenize only referenced rule keys under per-rule and aggregate character bounds,
  // and charge both tokenization and rewrite symbol work against EvolutionStepBudget so a
  // 1-step track cannot run unbounded L-system rewrites every bar.
  const tokenizedRules = new Map<string, string[]>();
  let totalRuleCharsTokenized = 0;
  const getReplacement = (sym: string): string[] | null => {
    const cached = tokenizedRules.get(sym);
    if (cached !== undefined) return cached;
    if (!Object.hasOwn(safeRules, sym)) {
      const identity = [sym];
      tokenizedRules.set(sym, identity);
      return identity;
    }
    const rawVal = safeRules[sym];
    if (typeof rawVal !== "string") {
      const identity = [sym];
      tokenizedRules.set(sym, identity);
      return identity;
    }
    const remainingRuleChars = Math.max(0, MAX_LSYSTEM_TOTAL_RULE_CHARS - totalRuleCharsTokenized);
    const boundedVal = rawVal.slice(0, Math.min(MAX_LSYSTEM_RULE_CHARS, remainingRuleChars));
    totalRuleCharsTokenized += boundedVal.length;
    if (!chargeBudget(Math.max(1, boundedVal.length))) return null;
    const tokens = boundedVal.trim().replace(/([+-])(?=\d)/g, "$1 ").split(/\s+/).filter(Boolean).slice(0, maxSymbols);
    if (boundedVal.length < rawVal.length && tokens.length === 0) {
      const identity = [sym];
      tokenizedRules.set(sym, identity);
      return identity;
    }
    tokenizedRules.set(sym, tokens);
    return tokens;
  };
  if (chargeBudget(Math.max(1, safeAxiom.length))) {
    for (let d = 0; d < safeDepth && s.length < maxSymbols; d++) {
      if (budget && budget.remaining <= 0) break;
      const next: string[] = [];
      let budgetExhausted = false;
      for (const sym of s) {
        const replacement = getReplacement(sym);
        if (replacement === null) {
          budgetExhausted = true;
          break;
        }
        const remaining = maxSymbols - next.length;
        const take = Math.min(replacement.length, remaining);
        if (!chargeBudget(Math.max(1, take))) {
          budgetExhausted = true;
          break;
        }
        for (let i = 0; i < take; i++) next.push(replacement[i]);
        if (next.length >= maxSymbols) break;
      }
      if (next.length > 0) s = next;
      if (budgetExhausted) break;
    }
  }
  const notes = scaleNotes(key, scale, safeOctave - 1, safeOctave + 2);
  const degrees = Math.floor(notes.length / 4);
  let oct = 1; // index offset into the 4-octave table (start at `octave`)
  const out: Step[] = [];
  for (const sym of s) {
    if (out.length >= safeLength) break;
    if (sym === "+") oct = Math.min(3, oct + 1);
    else if (sym === "-") oct = Math.max(0, oct - 1);
    else if (sym === ".") out.push({ rest: true });
    else if (/^\d$/.test(sym)) {
      const deg = Number(sym) % degrees;
      const note = notes[Math.min(notes.length - 1, oct * degrees + deg)];
      out.push({ note, duration: safeDuration, velocity: 0.6 + Math.random() * 0.3 });
    } else if (sym !== "[" && sym !== "]") {
      throw new Error(`unknown L-system symbol "${sym}" (use single digits, ".", "+", "-")`);
    }
  }
  while (out.length < Math.min(safeLength, 8)) out.push({ rest: true });
  return out;
}

export interface GeneticTargets {
  density?: number;
  syncopation?: number;
  similarity?: number;
}

/** Hill-climb a population of mutated variants toward the fitness targets. */
export function genetic(
  steps: Step[],
  ctx: EvolveContext,
  targets: GeneticTargets,
  generations = 6,
  population = 12,
  mutation = 0.15,
  budget?: EvolutionStepBudget,
): Step[] {
  const mut = Number.isFinite(mutation) ? Math.max(0, Math.min(1, mutation)) : 0.15;
  const fill: Step = ctx.isDrum ? { hit: true, duration: "16n" } : { note: `${tonic(ctx.key)}3`, duration: "8n" };
  const fitness = (p: Step[]) => {
    let f = 0;
    if (targets.density !== undefined) f -= Math.abs(density(p) - targets.density) * 2;
    if (targets.syncopation !== undefined) f -= Math.abs(syncopation(p, ctx.subdivision) - targets.syncopation);
    if (targets.similarity !== undefined) f -= Math.abs(similarity(p, ctx.seed) - targets.similarity);
    return f;
  };
  const mutate = (p: Step[]): Step[] => {
    let q = p.map((s) => ({ ...s }));
    const roll = Math.random();
    if (roll < 0.3) q = Mutators.dropout(q, mut);
    else if (roll < 0.55) q = Mutators.densityMorph(q, Math.min(1, density(q) + (Math.random() - 0.5) * mut * 2), fill);
    else if (roll < 0.7) q = Mutators.rotate(q, Math.random() < 0.5 ? 1 : -1);
    else if (roll < 0.85 && !ctx.isDrum) q = Mutators.transposeScale(q, Math.random() < 0.5 ? 1 : -1, ctx.key, ctx.scale);
    else q = Mutators.humanize(q, mut);
    return q;
  };
  // Bound population, generations, and aggregate step work (including similarity() against ctx.seed)
  // so large expanded patterns, seeds, or stacked rules cannot stall or OOM the renderer.
  const seedLen = targets.similarity !== undefined ? ctx.seed.length : 0;
  const stepLen = Math.max(1, steps.length, seedLen);
  const effectiveBudget = budget ? Math.min(MAX_GENETIC_STEP_BUDGET, Math.max(0, budget.remaining)) : MAX_GENETIC_STEP_BUDGET;
  if (budget && effectiveBudget < stepLen * 2) return steps;
  let size = Number.isFinite(population) ? Math.max(3, Math.min(MAX_GENETIC_POPULATION, Math.floor(population))) : 12;
  let gens = Number.isFinite(generations) ? Math.max(1, Math.min(MAX_GENETIC_GENERATIONS, Math.floor(generations))) : 6;
  const maxIndividuals = Math.max(2, Math.floor(effectiveBudget / stepLen));
  size = Math.min(size, Math.max(1, Math.floor(maxIndividuals / 2)));
  const maxGens = Math.max(1, Math.floor(maxIndividuals / size) - 1);
  if (gens > maxGens) gens = maxGens;
  if (budget) {
    budget.remaining = Math.max(0, budget.remaining - (gens + 1) * size * stepLen);
  }
  const scorePop = (list: Step[][]) => list.map((item) => ({ item, score: fitness(item) })).sort((a, b) => b.score - a.score);
  let pop = [steps, ...Array.from({ length: size - 1 }, () => mutate(steps))];
  for (let g = 0; g < gens; g++) {
    const ranked = scorePop(pop);
    const eliteCount = Math.max(2, Math.floor(size / 3));
    const elite = ranked.slice(0, eliteCount).map((entry) => entry.item);
    pop = [...elite, ...Array.from({ length: size - elite.length }, () => mutate(elite[Math.floor(Math.random() * elite.length)]))];
  }
  const best = scorePop(pop)[0].item;
  return best.map((s, i) => (steps[i]?.lock ? { ...steps[i] } : s));
}

/** Applies one op to a pattern; param_walk/reset are handled by the engine. */
export function applyOp(steps: Step[], op: EvolveOp, ctx: EvolveContext, budget?: EvolutionStepBudget): Step[] {
  if (budget) {
    if (budget.remaining <= 0) return steps;
    if (op.type !== "genetic") {
      const targetLen =
        op.type === "markov" && Number.isFinite(op.length)
          ? Math.max(1, Math.min(MAX_STEPS, Math.floor(op.length!)))
          : op.type === "reset"
            ? ctx.seed.length
            : steps.length;
      const work = Math.max(1, steps.length, targetLen);
      if (budget.remaining < work) return steps;
      budget.remaining -= work;
    }
  }
  const fill: Step = ctx.isDrum ? { hit: true, duration: "16n" } : { note: `${tonic(ctx.key)}3`, duration: "8n" };
  const hits = steps.filter((s) => !s.rest).length;
  switch (op.type) {
    case "markov": {
      const chain = new MarkovChain(op.order ?? 2);
      chain.train(steps);
      const len = Math.max(1, Math.min(MAX_STEPS, Math.floor(Number.isFinite(op.length) ? op.length! : steps.length)));
      const generated = chain.generate(steps, len, op.temperature ?? 1);
      return generated.length < len ? steps : generated.map((s, i) => (steps[i]?.lock ? steps[i] : s));
    }
    case "cellular": {
      const safeRule = typeof op.rule === "number" && Number.isFinite(op.rule) ? Math.trunc(op.rule) & 0xff : 90;
      return cellular(steps, safeRule, op.seed ?? "pattern", op.wrap ?? true, fill);
    }
    case "lsystem": {
      // Keep locked steps in place, like the other generators; pad so locks past a short result survive.
      const generated = lsystem(ctx.key, ctx.scale, op.axiom, op.rules, op.depth ?? 2, op.octave ?? 4, steps.length || 32, ctx.subdivision, budget);
      return Array.from({ length: Math.max(steps.length, generated.length) }, (_, i) => (steps[i]?.lock ? steps[i] : (generated[i] ?? { rest: true })));
    }
    case "genetic":
      return genetic(steps, ctx, { density: op.density, syncopation: op.syncopation, similarity: op.similarity }, op.generations, op.population, op.mutation, budget);
    case "euclid_morph": {
      const delta = typeof op.delta === "number" && Number.isFinite(op.delta) ? Math.trunc(op.delta) : Math.random() < 0.5 ? -1 : 1;
      const maxHits = Math.max(1, steps.length - 1);
      const minH = typeof op.min === "number" && Number.isFinite(op.min) ? Math.max(0, Math.trunc(op.min)) : 1;
      const maxH = typeof op.max === "number" && Number.isFinite(op.max) ? Math.max(minH, Math.trunc(op.max)) : maxHits;
      const target = Math.min(maxHits, Math.max(minH, Math.min(maxH, hits + delta)));
      const sample = steps.find((s) => !s.rest) ?? fill;
      const note = ctx.isDrum ? null : Array.isArray(sample.note) ? sample.note[0] : (sample.note ?? `${tonic(ctx.key)}3`);
      const pat = Mutators.euclidean(target, steps.length || 16, sample.velocity ?? 0.8, note, sample.duration ?? ctx.subdivision, op.rotation ?? 0);
      return pat.map((s, i) => (steps[i]?.lock ? steps[i] : s));
    }
    case "rotate":
      return Mutators.rotate(steps, op.steps ?? 1);
    case "dropout":
      return Mutators.dropout(steps, op.probability ?? 0.15);
    case "humanize":
      return Mutators.humanize(steps, op.amount ?? 0.12, op.timing ?? 0);
    case "density": {
      const delta = typeof op.delta === "number" && Number.isFinite(op.delta) ? op.delta : 0.1;
      const target = typeof op.density === "number" && Number.isFinite(op.density) ? op.density : Math.max(0.05, Math.min(0.95, density(steps) + delta));
      return Mutators.densityMorph(steps, target, fill);
    }
    case "transpose_scale": {
      const degrees = op.random ? [-2, -1, 1, 2][Math.floor(Math.random() * 4)] : (op.degrees ?? 1);
      return Mutators.transposeScale(steps, degrees, ctx.key, ctx.scale);
    }
    case "stutter":
      return Mutators.stutter(steps, op.probability ?? 0.15, op.max_ratchet ?? 3);
    case "probability":
      return steps.map((s) => {
        if (s.rest || s.lock) return s;
        const delta = typeof op.delta === "number" && Number.isFinite(op.delta) ? op.delta : -0.1;
        const base = typeof op.prob === "number" && Number.isFinite(op.prob) ? op.prob : (s.prob ?? 1) + delta;
        return { ...s, prob: Math.max(0.1, Math.min(1, base)) };
      });
    case "reverse":
      return Mutators.reverse(steps);
    case "reset":
      return ctx.seed.map((s) => ({ ...s }));
    case "param_walk":
      return steps;
    default: {
      const unknown = op as { type?: string };
      throw new Error(`unknown evolve op "${unknown.type}"`);
    }
  }
}

/** Enforce rule constraints after ops so evolution never collapses to silence or noise. */
export function constrain(steps: Step[], rule: EvolveRule, ctx: EvolveContext): Step[] {
  const fill: Step = ctx.isDrum ? { hit: true, duration: "16n" } : { note: `${tonic(ctx.key)}3`, duration: "8n" };
  const d = density(steps);
  const lo = rule.min_density ?? 0.06;
  const hi = rule.max_density ?? 0.9;
  // An empty pattern has no slots for densityMorph to fill; seed a 16-step euclidean line.
  if (steps.length === 0 && lo > 0) return Mutators.euclidean(Math.max(1, Math.min(16, Math.ceil(lo * 16))), 16, 0.8, ctx.isDrum ? null : `${tonic(ctx.key)}3`, ctx.subdivision);
  if (d < lo) return Mutators.densityMorph(steps, lo, fill);
  if (d > hi) return Mutators.densityMorph(steps, hi, fill);
  return steps;
}

export function parseRules(input: unknown): EvolveRule[] {
  const raw = typeof input === "string" ? (JSON.parse(input) as unknown) : input;
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length > MAX_RULES_PER_TRACK) throw new Error(`at most ${MAX_RULES_PER_TRACK} evolution rules per track`);
  return list.map((r, i) => {
    const rule = r as Partial<EvolveRule>;
    if (!rule || typeof rule !== "object" || Array.isArray(rule) || !Array.isArray(rule.ops) || rule.ops.length === 0) throw new Error(`rule ${i}: ops[] required`);
    if (rule.ops.length > MAX_OPS_PER_RULE) throw new Error(`rule ${i}: at most ${MAX_OPS_PER_RULE} ops per rule`);
    for (let j = 0; j < rule.ops.length; j++) {
      const op = rule.ops[j] as unknown;
      if (!op || typeof op !== "object" || Array.isArray(op)) {
        throw new Error(`rule ${i}: ops[${j}] must be an object`);
      }
      const opRec = op as Record<string, unknown>;
      if (typeof opRec.type !== "string" || !VALID_EVOLVE_OP_TYPES.has(opRec.type)) {
        throw new Error(`rule ${i}: unknown evolve op "${String(opRec.type)}"`);
      }
      if (opRec.type === "lsystem") {
        if (typeof opRec.axiom === "string" && opRec.axiom.length > MAX_LSYSTEM_AXIOM_CHARS) {
          throw new Error(`rule ${i}: L-system axiom exceeds ${MAX_LSYSTEM_AXIOM_CHARS} characters`);
        }
        if (opRec.rules && typeof opRec.rules === "object" && !Array.isArray(opRec.rules)) {
          const entries = Object.entries(opRec.rules as Record<string, unknown>);
          if (entries.length > MAX_LSYSTEM_RULES) {
            throw new Error(`rule ${i}: at most ${MAX_LSYSTEM_RULES} L-system rules`);
          }
          let totalRuleChars = 0;
          for (const [rk, rv] of entries) {
            if (typeof rv !== "string") continue;
            if (rv.length > MAX_LSYSTEM_RULE_CHARS) {
              throw new Error(`rule ${i}: L-system rule "${rk}" exceeds ${MAX_LSYSTEM_RULE_CHARS} characters`);
            }
            totalRuleChars += rv.length;
            if (totalRuleChars > MAX_LSYSTEM_TOTAL_RULE_CHARS) {
              throw new Error(`rule ${i}: L-system rules exceed ${MAX_LSYSTEM_TOTAL_RULE_CHARS} total characters`);
            }
          }
        }
      }
    }
    return {
      id: typeof rule.id === "string" && rule.id ? rule.id : `rule-${i + 1}`,
      every: (() => {
        const n = Number(rule.every ?? 4);
        return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 4;
      })(),
      prob: (() => {
        if (rule.prob === null || rule.prob === undefined) return 1;
        const n = Number(rule.prob);
        return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 1;
      })(),
      ops: rule.ops,
      // Clamp to 0..1 and order the bounds so constrain() cannot oscillate between them.
      ...(() => {
        const clamp = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : undefined);
        const parsedLo = clamp(rule.min_density);
        const parsedHi = clamp(rule.max_density);
        // A one-sided rule leaves the other side open, so a max below the default minimum still holds.
        const lo = parsedLo ?? (parsedHi !== undefined ? 0 : 0.06);
        const hi = parsedHi ?? (parsedLo !== undefined ? 1 : 0.9);
        return { min_density: rule.min_density === undefined && rule.max_density === undefined ? undefined : Math.min(lo, hi), max_density: rule.min_density === undefined && rule.max_density === undefined ? undefined : Math.max(lo, hi) };
      })(),
        max_generations: typeof rule.max_generations === "number" && Number.isFinite(rule.max_generations) && rule.max_generations >= 0 ? Math.floor(rule.max_generations) : undefined,
      fired: 0,
    };
  });
}

export const EVOLVE_OP_DOC = `Ops (JSON objects, applied in order):
{"type":"markov","order":2,"temperature":1.2} regenerate from an order-N chain trained on the current pattern
{"type":"cellular","rule":90,"seed":"pattern"} elementary CA step on the hit mask (30 chaotic, 90 fractal, 110 complex, 184 traffic)
{"type":"lsystem","axiom":"0 2 4 .","rules":{"0":"0 2","2":"4 .","4":"2 0 +4"},"depth":2,"octave":4} melodic L-system in key (digits = scale degrees, . rest, +/- octave)
{"type":"genetic","generations":6,"density":0.4,"syncopation":0.5,"similarity":0.7} hill-climb toward fitness targets
{"type":"euclid_morph","delta":1,"min":2,"max":9} add/remove euclidean hits
{"type":"rotate","steps":1} {"type":"dropout","probability":0.1} {"type":"humanize","amount":0.1,"timing":8}
{"type":"density","delta":0.1} {"type":"transpose_scale","degrees":1} or {"type":"transpose_scale","random":true}
{"type":"stutter","probability":0.15,"max_ratchet":3} ratchets  {"type":"probability","delta":-0.1} lower step probabilities
{"type":"param_walk","path":"acid.fx.0.frequency","step":120,"min":200,"max":2400} random-walk a parameter
{"type":"reverse"} {"type":"reset"} back to the seed pattern`;
