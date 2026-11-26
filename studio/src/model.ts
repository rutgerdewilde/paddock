/**
 * Helpers the forms share: describing conditions in plain words, renaming things everywhere
 * they are used, and finding where in the screen an issue belongs.
 */
import type { Condition } from "../../src/schema.js";
import type { Draft, Issue } from "./api.js";

export type Transition = Draft["transitions"][number];
export type Trigger = Draft["triggers"][number];

// ---------------------------------------------------------------------------
// Conditions
// ---------------------------------------------------------------------------

export type ConditionKind = "keywords" | "intent" | "signal" | "turns" | "counter" | "filled" | "slot" | "all" | "any" | "not" | "always";

export function kindOf(c: Condition | undefined): ConditionKind {
  if (!c) return "always";
  if ("keywords" in c) return "keywords";
  if ("intent" in c) return "intent";
  if ("signal" in c) return "signal";
  if ("turns_in_state" in c) return "turns";
  if ("counter" in c) return "counter";
  if ("slots_filled" in c) return "filled";
  if ("slot" in c) return "slot";
  if ("all" in c) return "all";
  if ("any" in c) return "any";
  if ("not" in c) return "not";
  return "always";
}

export const KIND_LABEL: Record<ConditionKind, string> = {
  keywords: "The user says one of these phrases",
  intent: "The user means something (intent)",
  signal: "The model judges that…",
  turns: "After a number of turns in this step",
  counter: "A counter reaches a number",
  filled: "Information is known",
  slot: "Information has a value",
  all: "All of these are true",
  any: "One of these is true",
  not: "This is not true",
  always: "Always (anything else)",
};

/** A short plain-language description, used on the map and in summaries. */
export function describe(c: Condition | undefined): string {
  if (!c || "always" in c) return "anything else";
  if ("keywords" in c) return `says "${c.keywords}"`;
  if ("intent" in c) return `means ${c.intent}`;
  if ("signal" in c) return `model judges: ${c.signal.description?.trim() || c.signal.name.replace(/_/g, " ")}`;
  if ("turns_in_state" in c) return `after ${c.turns_in_state.gte} turns`;
  if ("counter" in c) return `${c.counter.name} ≥ ${c.counter.gte ?? c.counter.equals ?? c.counter.lte}`;
  if ("slots_filled" in c) return `knows ${c.slots_filled.join(", ")}`;
  if ("slot" in c) return `${c.slot.name} ${c.slot.equals !== undefined ? `= ${c.slot.equals}` : `≠ ${c.slot.not_equals}`}`;
  if ("all" in c) return c.all.map(describe).join(" and ");
  if ("any" in c) return c.any.map(describe).join(" or ");
  if ("not" in c) return `not ${describe(c.not)}`;
  return "";
}

export function* walk(c: Condition): Generator<Condition> {
  yield c;
  if ("all" in c) for (const x of c.all) yield* walk(x);
  if ("any" in c) for (const x of c.any) yield* walk(x);
  if ("not" in c) yield* walk(c.not);
}

/** The colour family of a transition on the map: what moves the conversation. */
export function lineOf(c: Condition): "user" | "model" | "count" | "else" {
  const kinds = [...walk(c)].map(kindOf);
  if (kinds.some((k) => k === "keywords" || k === "intent")) return "user";
  if (kinds.includes("signal")) return "model";
  if (kinds.some((k) => k === "turns" || k === "counter")) return "count";
  return "else";
}

/**
 * A fresh condition of this kind. Turning a condition into a group (all / any / not) keeps
 * the current one inside it, so what the user already chose isn't lost.
 */
export const emptyCondition = (kind: ConditionKind, d: Draft, signals: string[] = [], current?: Condition): Condition => {
  const first = <T,>(o: Record<string, T> | undefined) => Object.keys(o ?? {})[0] ?? "";
  const keep: Condition = current && !("always" in current) ? current : { always: true };
  switch (kind) {
    case "keywords": return { keywords: first(d.keyword_sets) };
    case "intent": return { intent: first(d.intents) };
    case "signal": return signals[0] ? { signal: { name: signals[0] } } : { signal: { name: "", description: "" } };
    case "turns": return { turns_in_state: { gte: 3 } };
    case "counter": return { counter: { name: first(d.counters), gte: 1 } };
    case "filled": return { slots_filled: [first(d.slots)].filter(Boolean) };
    case "slot": return { slot: { name: first(d.slots), equals: true } };
    case "all": return { all: [keep, { always: true }] };
    case "any": return { any: [keep, { always: true }] };
    case "not": return { not: keep };
    default: return { always: true };
  }
};

// ---------------------------------------------------------------------------
// Steps and their ways out
// ---------------------------------------------------------------------------

export const sources = (d: Draft, from: Transition["from"]): string[] =>
  from === "*" ? Object.keys(d.states ?? {}).filter((s) => !d.states[s]?.terminal) : Array.isArray(from) ? from : [from];

export const waysOut = (d: Draft, step: string) =>
  (d.transitions ?? []).filter((t) => t.from !== "*" && sources(d, t.from).includes(step)).sort((a, b) => b.priority - a.priority);

export const globalWays = (d: Draft) => (d.transitions ?? []).filter((t) => t.from === "*");

/** One line in a step's check order: its own way out, or one from any step. */
export interface Checked { t: Transition; global: boolean }

/**
 * The order the engine checks a step's ways out: its own and those from any step together,
 * highest priority first, file order on ties (as the engine does).
 */
export function checkOrder(d: Draft, step: string): Checked[] {
  return (d.transitions ?? [])
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => sources(d, t.from).includes(step))
    .sort((a, b) => b.t.priority - a.t.priority || a.i - b.i)
    .map(({ t }) => ({ t, global: t.from === "*" }));
}

/**
 * When a way out is checked: a model judgement only after the reply; information the model collects
 * ("is known", or the value of information the model fills) both times. Same rule as the engine.
 */
export function phaseOf(c: Condition, d?: Draft): "before" | "after" | "both" {
  const kinds = [...walk(c)];
  if (kinds.some((x) => "signal" in x)) return "after";
  if (kinds.some((x) => "slots_filled" in x)) return "both";
  if (kinds.some((x) => "slot" in x && (d?.slots?.[x.slot.name]?.fill_by ?? "llm") === "llm")) return "both";
  return "before";
}

/** Moves one item in a list. */
export const move = <T,>(list: T[], from: number, to: number): T[] => {
  const out = [...list];
  const [item] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(out.length, to)), 0, item);
  return out;
};

/**
 * Priorities for a step's own ways out so the engine checks them in this order. Ways out
 * from any step keep theirs (changing them would change every step); own ways out get values
 * between them. Returns null when two neighbouring ways from any step leave no room.
 */
export function prioritiesFor(order: Checked[]): Record<string, number> | null {
  const out: Record<string, number> = {};
  for (let i = 0; i < order.length; ) {
    if (order[i].global) { i++; continue; }
    let j = i;
    while (j < order.length && !order[j].global) j++;
    const n = j - i;
    const upper = i > 0 ? order[i - 1].t.priority : null;
    const lower = j < order.length ? order[j].t.priority : null;
    let value: (k: number) => number;
    if (upper === null && lower === null) value = (k) => 10 * (n - k);
    else if (upper === null) value = (k) => lower! + 10 * (n - k);
    else if (lower === null) value = (k) => upper - 10 * (k + 1);
    else {
      const gap = Math.floor((upper - lower) / (n + 1));
      if (gap < 1) return null;
      value = (k) => upper - gap * (k + 1);
    }
    for (let k = 0; k < n; k++) out[order[i + k].t.id] = value(k);
    i = j;
  }
  return out;
}

/**
 * New priorities after moving one way out (its own, or one from any step). Changes only the moved
 * one when it fits between its new neighbours, because ways out shared by several steps would otherwise shift there too;
 * renumbers the step's own ways out only when there's no room.
 */
export function prioritiesAfterMove(order: Checked[], movedId: string): Record<string, number> | null {
  const k = order.findIndex((c) => c.t.id === movedId);
  if (k < 0) return prioritiesFor(order);
  const above = order[k - 1]?.t.priority;
  const below = order[k + 1]?.t.priority;
  if (above === undefined && below === undefined) return {};
  if (above === undefined) return { [movedId]: below! + 10 };
  if (below === undefined) return { [movedId]: above - 10 };
  if (above - below >= 2) return { [movedId]: below + Math.floor((above - below) / 2) };
  // No room: renumber the step's own ways out around the others, the moved one included.
  return prioritiesFor(order.map((c, i) => (i === k ? { ...c, global: false } : c)));
}

/** Priorities for the ways out from any step in a new order: their current values, kept distinct. */
export function globalPriorities(order: Transition[]): Record<string, number> {
  const values = order.map((t) => t.priority).sort((a, b) => b - a);
  for (let k = 1; k < values.length; k++) if (values[k] >= values[k - 1]) values[k] = values[k - 1] - 1;
  return Object.fromEntries(order.map((t, k) => [t.id, values[k]]));
}

export const signalsOf = (d: Draft, step: string) => d.states?.[step]?.signals ?? [];

/** A signal name made from the sentence describing it: "the user is ready to choose" → user_is_ready_to_choose. */
export function signalName(description: string): string {
  const words = description.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
  const skip = new Set(["the", "a", "an", "de", "het", "een"]);
  const kept = words.filter((w, i) => i > 0 || !skip.has(w));
  let name = "";
  for (const w of kept) { if ((name + "_" + w).length > 40) break; name = name ? `${name}_${w}` : w; }
  return /^[a-z]/.test(name) ? name : name ? `s_${name}` : "";
}

/** A short name for new information, from its description: "what the customer wants help with" → what_customer_wants. */
export function slotName(description: string): string {
  const small = new Set(["the", "a", "an", "is", "are", "was", "with", "of", "to", "for", "about", "in", "on", "it", "de", "het", "een", "is", "met", "van", "over", "in", "op"]);
  const words = description.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter((w) => w && !small.has(w));
  const name = words.slice(0, 3).join("_");
  return /^[a-z]/.test(name) ? name : name ? `info_${name}` : "information";
}

/**
 * Each step's signal list is derived: exactly the signals its ways out listen to.
 * The engine needs the list (the model may only send declared signals); people don't.
 */
export function syncSignals(d: Draft): Draft {
  const wanted: Record<string, string[]> = Object.fromEntries(Object.keys(d.states ?? {}).map((s) => [s, []]));
  for (const t of d.transitions ?? []) {
    const names = [...walk(t.when)].flatMap((c) => ("signal" in c && c.signal.name ? [c.signal.name] : []));
    if (!names.length) continue;
    for (const s of sources(d, t.from)) if (wanted[s]) wanted[s].push(...names.filter((n) => !wanted[s].includes(n)));
  }
  let changed = false;
  const states = Object.fromEntries(Object.entries(d.states ?? {}).map(([id, st]) => {
    const now = st.signals ?? [];
    const next = wanted[id];
    if (now.length === next.length && now.every((x, i) => x === next[i])) return [id, st];
    changed = true;
    return [id, { ...st, signals: next }];
  }));
  return changed ? { ...d, states } : d;
}

export function uniqueId(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const clean = base.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "s_$1") || "item";
  let id = clean;
  for (let n = 2; used.has(id); n++) id = `${clean}_${n}`;
  return id;
}

export const ID_PATTERN = /^[a-z][a-z0-9_]*$/;

// ---------------------------------------------------------------------------
// Renaming everywhere a name is used
// ---------------------------------------------------------------------------

type Kind = "state" | "keywords" | "intent" | "slot" | "counter" | "rule" | "signal";

function renameInCondition(c: Condition, kind: Kind, from: string, to: string): Condition {
  if (kind === "keywords" && "keywords" in c && c.keywords === from) return { keywords: to };
  if (kind === "intent" && "intent" in c && c.intent === from) return { intent: to };
  if (kind === "signal" && "signal" in c && c.signal.name === from) return { signal: { ...c.signal, name: to } };
  if (kind === "counter" && "counter" in c && c.counter.name === from) return { counter: { ...c.counter, name: to } };
  if (kind === "slot" && "slots_filled" in c) return { slots_filled: c.slots_filled.map((s) => (s === from ? to : s)) };
  if (kind === "slot" && "slot" in c && c.slot.name === from) return { slot: { ...c.slot, name: to } };
  if ("all" in c) return { all: c.all.map((x) => renameInCondition(x, kind, from, to)) };
  if ("any" in c) return { any: c.any.map((x) => renameInCondition(x, kind, from, to)) };
  if ("not" in c) return { not: renameInCondition(c.not, kind, from, to) };
  return c;
}

const renameKey = <T,>(o: Record<string, T>, from: string, to: string): Record<string, T> =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k === from ? to : k, v]));
const swap = (xs: string[], from: string, to: string) => xs.map((x) => (x === from ? to : x));

export function rename(d: Draft, kind: Kind, from: string, to: string): Draft {
  const n: Draft = structuredClone(d);
  const cond = (c: Condition) => renameInCondition(c, kind, from, to);
  n.transitions = (n.transitions ?? []).map((t) => ({ ...t, when: cond(t.when) }));
  n.triggers = (n.triggers ?? []).map((t) => ({ ...t, detect: cond(t.detect) }));
  n.overlays = Object.fromEntries(Object.entries(n.overlays ?? {}).map(([k, o]) => [k, { ...o, when: cond(o.when) }]));

  if (kind === "state") {
    n.states = renameKey(n.states, from, to);
    if (n.bot.start_state === from) n.bot.start_state = to;
    n.transitions = n.transitions.map((t) => ({
      ...t,
      from: t.from === "*" ? "*" : Array.isArray(t.from) ? swap(t.from, from, to) : t.from === from ? to : t.from,
      to: t.to === from ? to : t.to,
    }));
    n.triggers = n.triggers.map((t) => ({ ...t, except_states: swap(t.except_states ?? [], from, to), action: { ...t.action, goto: t.action.goto === from ? to : t.action.goto } }));
    for (const o of Object.values(n.overlays)) o.applies_to = swap(o.applies_to, from, to);
    for (const t of n.tests ?? []) {
      if (t.start.state === from) t.start.state = to;
      for (const turn of t.turns) if (turn.expect.state === from) turn.expect.state = to;
    }
  }
  if (kind === "state") {
    // Ways out with an automatic name follow the step's new name.
    let m = n;
    for (const t of d.transitions ?? []) {
      const base = wayBase(t);
      if (t.id === base || t.id.startsWith(`${base}_`)) m = renameWay(m, t.id);
    }
    Object.assign(n, m);
  }
  if (kind === "keywords") {
    n.keyword_sets = renameKey(n.keyword_sets, from, to);
    // Checks named after this phrase set follow its new name.
    let m = n;
    for (const t of d.triggers ?? []) {
      if (t.id !== from && !t.id.startsWith(`${from}_`)) continue;
      const now = m.triggers.find((x) => x.id === t.id)!;
      m = renameFired(m, "trigger", t.id, freeName(triggerBase(now), m.triggers.map((x) => x.id), t.id));
    }
    Object.assign(n, m);
  }
  if (kind === "intent") n.intents = renameKey(n.intents, from, to);
  if (kind === "rule") {
    n.rules = renameKey(n.rules, from, to);
    for (const s of Object.values(n.states)) s.override_rules = (s.override_rules ?? []).map((o) => (o.rule === from ? { ...o, rule: to } : o));
  }
  if (kind === "slot" || kind === "counter") {
    if (kind === "slot") n.slots = renameKey(n.slots, from, to);
    else n.counters = renameKey(n.counters, from, to);
    for (const s of Object.values(n.states)) {
      s.collects = swap(s.collects ?? [], from, to);
      s.count = swap(s.count ?? [], from, to);
    }
    n.transitions = n.transitions.map((t) => ({ ...t, reset: swap(t.reset, from, to), set: renameKey(t.set ?? {}, from, to) }));
    n.triggers = n.triggers.map((t) => ({ ...t, action: { ...t.action, reset: swap(t.action.reset ?? [], from, to), set: renameKey(t.action.set ?? {}, from, to) } }));
    for (const t of n.tests ?? []) {
      t.start.slots = renameKey(t.start.slots ?? {}, from, to);
      t.start.counters = renameKey(t.start.counters ?? {}, from, to);
      for (const turn of t.turns) if (turn.expect.slots) turn.expect.slots = renameKey(turn.expect.slots, from, to);
    }
  }
  if (kind === "signal") for (const s of Object.values(n.states)) s.signals = swap(s.signals ?? [], from, to);
  return n;
}

// ---------------------------------------------------------------------------
// Automatic names for things designers never refer to by name
// ---------------------------------------------------------------------------

/** A way out is named after where it goes from and to: intake_to_give_advice, any_step_to_end. */
export function wayBase(t: Pick<Transition, "from" | "to">): string {
  const from = t.from === "*" ? "any_step" : Array.isArray(t.from) ? (t.from.length === 1 ? t.from[0] : "") : t.from;
  return from ? `${from}_to_${t.to}` : `to_${t.to}`;
}

/** A safety or boundary check is named after the phrases it listens for, or its kind. */
export function triggerBase(t: Pick<Trigger, "kind" | "detect">): string {
  const k = [...walk(t.detect)].find((c): c is { keywords: string } => "keywords" in c)?.keywords;
  return k || `${t.kind}_check`;
}

/** Tests and extra instructions are named after their description. */
export function describedBase(description: string | undefined, fallback: string): string {
  const name = slotName(description ?? "");
  return name === "information" || name.startsWith("info_") ? fallback : name;
}

/** A name that's free, ignoring the item's own current name. */
export const freeName = (base: string, taken: string[], own?: string) => uniqueId(base, taken.filter((x) => x !== own));

/** Renames a way out or check, and the tests that expect it. */
export function renameFired(d: Draft, kind: "transition" | "trigger", from: string, to: string): Draft {
  if (from === to) return d;
  const n: Draft = structuredClone(d);
  if (kind === "transition") n.transitions = n.transitions.map((t) => (t.id === from ? { ...t, id: to } : t));
  else n.triggers = n.triggers.map((t) => (t.id === from ? { ...t, id: to } : t));
  for (const t of n.tests ?? []) for (const turn of t.turns) if (turn.expect[kind] === from) turn.expect[kind] = to;
  return n;
}

/** Gives a way out its automatic name after a change (target, source), keeping tests in step. */
export function renameWay(d: Draft, id: string): Draft {
  const t = d.transitions.find((x) => x.id === id);
  if (!t) return d;
  return renameFired(d, "transition", id, freeName(wayBase(t), d.transitions.map((x) => x.id), id));
}

/** Where an id is used, for "can't delete, still used by …" messages. */
export function usages(d: Draft, kind: Kind, id: string): string[] {
  const out: string[] = [];
  const uses = (c: Condition) =>
    [...walk(c)].some((x) =>
      (kind === "keywords" && "keywords" in x && x.keywords === id) ||
      (kind === "intent" && "intent" in x && x.intent === id) ||
      (kind === "slot" && (("slot" in x && x.slot.name === id) || ("slots_filled" in x && x.slots_filled.includes(id)))) ||
      (kind === "counter" && "counter" in x && x.counter.name === id));
  for (const t of d.transitions ?? []) if (uses(t.when) || (kind === "state" && (t.to === id || sources(d, t.from).includes(id) && t.from !== "*"))) out.push(`way out "${t.id}"`);
  for (const t of d.triggers ?? []) if (uses(t.detect) || (kind === "state" && t.action.goto === id)) out.push(`safety or boundary check "${t.id}"`);
  for (const [oid, o] of Object.entries(d.overlays ?? {})) if (uses(o.when)) out.push(`extra instruction "${oid}"`);
  if (kind === "state" && d.bot?.start_state === id) out.push("the start of the conversation");
  return out;
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

export type Section = "bot" | "steps" | "phrases" | "intents" | "information" | "rules" | "safety" | "extras" | "tests" | "try" | "yaml";

export interface Route { section: Section; item?: string }

/** The screen an issue belongs to. Schema errors point at array indexes; those are mapped to ids. */
export function routeOf(issue: Issue, d: Draft): Route {
  const [block, key] = issue.where.split(".");
  const byIndex = <T extends { id: string }>(xs: T[] | undefined) => (/^\d+$/.test(key ?? "") ? xs?.[Number(key)]?.id : key);
  switch (block) {
    case "bot": return { section: "bot" };
    case "states": return { section: "steps", item: key };
    case "transitions": {
      const t = d.transitions?.find((x) => x.id === byIndex(d.transitions));
      if (!t) return { section: "steps" };
      return t.from === "*" ? { section: "steps", item: "*" } : { section: "steps", item: sources(d, t.from)[0] };
    }
    case "keyword_sets": return { section: "phrases", item: key };
    case "intents": return { section: "intents", item: key };
    case "slots": case "counters": return { section: "information" };
    case "rules": return { section: "rules" };
    case "triggers": return { section: "safety", item: byIndex(d.triggers) };
    case "overlays": return { section: "extras", item: key };
    case "tests": return { section: "tests", item: byIndex(d.tests) };
    default: return { section: "bot" };
  }
}

/** Issues that belong to a given place, for badges in the navigation and on cards. */
export function issuesAt(issues: Issue[], d: Draft, route: Route): Issue[] {
  return issues.filter((i) => {
    const r = routeOf(i, d);
    return r.section === route.section && (route.item === undefined || r.item === route.item);
  });
}
