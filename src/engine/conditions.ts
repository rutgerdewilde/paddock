import type { Condition, Spec } from "../schema.js";
import type { EngineContext, Facts } from "./types.js";

export type Phase = "before" | "after";

export interface EvalInput {
  ctx: EngineContext;
  facts: Facts;
  phase: Phase;
  /** Signals from the model, name -> confidence. Only present after the reply. */
  signals?: Record<string, number>;
  /** Treat keyword conditions as true (used by the LLM safety audit). */
  assumeKeywords?: boolean;
}

export function* walk(c: Condition): Generator<Condition> {
  yield c;
  if ("all" in c) for (const x of c.all) yield* walk(x);
  if ("any" in c) for (const x of c.any) yield* walk(x);
  if ("not" in c) yield* walk(c.not);
}

export const usesSignal = (c: Condition) => [...walk(c)].some((x) => "signal" in x);
export const usesSlotsFilled = (c: Condition) => [...walk(c)].some((x) => "slots_filled" in x);
export const usesKeywords = (c: Condition) => [...walk(c)].some((x) => "keywords" in x);
export const intentsIn = (c: Condition) =>
  [...walk(c)].flatMap((x) => ("intent" in x ? [x.intent] : []));

/** Before the reply: anything without a signal. After: signals, and slot checks that the reply may have filled. */
/**
 * When a condition is checked. A model judgement only after the reply. Information the model
 * collects ("is known", or "is <value>" for a slot the model fills) both before and after, because
 * the model fills it while replying. Everything else before the reply.
 */
export function phasesOf(c: Condition, llmSlots: ReadonlySet<string> = new Set()): Phase[] {
  if (usesSignal(c)) return ["after"];
  if (usesSlotsFilled(c)) return ["before", "after"];
  if ([...walk(c)].some((x) => "slot" in x && llmSlots.has(x.slot.name))) return ["before", "after"];
  return ["before"];
}

/** Slots the model fills, for phasesOf. */
export const llmSlotsOf = (spec: { slots: Record<string, { fill_by: string }> }) =>
  new Set(Object.entries(spec.slots).filter(([, s]) => s.fill_by === "llm").map(([k]) => k));

const filled = (v: unknown) => v !== null && v !== undefined && !(typeof v === "string" && v.trim() === "");

export function evaluate(c: Condition, input: EvalInput): boolean {
  const { ctx, facts, signals } = input;
  if ("always" in c) return true;
  if ("intent" in c) return facts.intent === c.intent;
  if ("keywords" in c) return input.assumeKeywords === true || facts.keywordHits.includes(c.keywords);
  if ("counter" in c) {
    const v = ctx.counters[c.counter.name] ?? 0;
    if (c.counter.gte !== undefined && v < c.counter.gte) return false;
    if (c.counter.lte !== undefined && v > c.counter.lte) return false;
    if (c.counter.equals !== undefined && v !== c.counter.equals) return false;
    return true;
  }
  if ("turns_in_state" in c) return ctx.turnsInState >= c.turns_in_state.gte;
  if ("slots_filled" in c) return c.slots_filled.every((s) => filled(ctx.slots[s]));
  if ("slot" in c) {
    const v = ctx.slots[c.slot.name] ?? null;
    if (c.slot.equals !== undefined) return v === c.slot.equals;
    return v !== c.slot.not_equals;
  }
  if ("signal" in c) {
    if (input.phase !== "after" || !signals) return false;
    const conf = signals[c.signal.name];
    if (conf === undefined) return false;
    return conf >= (c.signal.min_confidence ?? 0.5);
  }
  if ("all" in c) return c.all.every((x) => evaluate(x, input));
  if ("any" in c) return c.any.some((x) => evaluate(x, input));
  if ("not" in c) return !evaluate(c.not, input);
  return false;
}

/** Initial slot values: defaults, otherwise null. */
export function initialSlots(spec: Spec) {
  return Object.fromEntries(Object.entries(spec.slots).map(([id, s]) => [id, s.default ?? null]));
}

export function initialCounters(spec: Spec) {
  return Object.fromEntries(Object.keys(spec.counters).map((id) => [id, 0]));
}
