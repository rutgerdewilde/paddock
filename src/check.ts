/**
 * Loads a spec, validates its structure, then checks that every reference
 * points at something that exists. This is the floor the Phase 4 linter builds on.
 *
 * Usage: npx tsx src/check.ts examples/interview-practice.yaml
 */
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { SpecSchema, type Spec, type Condition } from "./schema.js";

type Issue = { level: "error" | "warning"; where: string; message: string };

// Keyword matching lives in match.ts so the browser can use it too.
import { matchesKeywordSet } from "./match.js";
export { matchesKeywordSet };

// --- walking conditions -----------------------------------------------------

function* walk(c: Condition): Generator<Condition> {
  yield c;
  if ("all" in c) for (const x of c.all) yield* walk(x);
  if ("any" in c) for (const x of c.any) yield* walk(x);
  if ("not" in c) yield* walk(c.not);
}

export function check(spec: Spec): Issue[] {
  const issues: Issue[] = [];
  const err = (where: string, message: string) => issues.push({ level: "error", where, message });
  const warn = (where: string, message: string) => issues.push({ level: "warning", where, message });

  const states = new Set(Object.keys(spec.states));
  const slots = new Set(Object.keys(spec.slots));
  const counters = new Set(Object.keys(spec.counters));
  const intents = new Set(Object.keys(spec.intents));
  const kwsets = new Set(Object.keys(spec.keyword_sets));
  const rules = new Set(Object.keys(spec.rules));
  const usedIntents = new Set<string>();
  const usedKw = new Set<string>();

  const stateRef = (where: string, id: string) => { if (!states.has(id)) err(where, `unknown state "${id}"`); };
  const resettable = (where: string, id: string) => {
    if (!slots.has(id) && !counters.has(id)) err(where, `"${id}" is neither a slot nor a counter`);
  };
  const setRef = (where: string, set: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(set)) {
      const slot = spec.slots[k];
      if (!slot) { err(where, `set: unknown slot "${k}"`); continue; }
      if (slot.type === "enum" && v !== null && !slot.values!.includes(String(v))) err(where, `set: "${v}" is not a value of ${k}`);
    }
  };
  // "*" means every state that can be left: terminal states are excluded.
  const fromStates = (from: string | string[]) =>
    from === "*" ? [...states].filter((s) => !spec.states[s].terminal) : Array.isArray(from) ? from : [from];

  const conditionRefs = (where: string, cond: Condition, sources: string[]) => {
    for (const c of walk(cond)) {
      if ("intent" in c) { usedIntents.add(c.intent); if (!intents.has(c.intent)) err(where, `unknown intent "${c.intent}"`); }
      if ("keywords" in c) { usedKw.add(c.keywords); if (!kwsets.has(c.keywords)) err(where, `unknown keyword set "${c.keywords}"`); }
      if ("counter" in c && !counters.has(c.counter.name)) err(where, `unknown counter "${c.counter.name}"`);
      if ("slots_filled" in c) for (const s of c.slots_filled) if (!slots.has(s)) err(where, `unknown slot "${s}"`);
      if ("slot" in c) {
        const slot = spec.slots[c.slot.name];
        if (!slot) err(where, `unknown slot "${c.slot.name}"`);
        else if (slot.type === "enum") {
          const v = c.slot.equals ?? c.slot.not_equals;
          if (!slot.values!.includes(String(v))) err(where, `"${v}" is not a value of ${c.slot.name}`);
        }
      }
      if ("signal" in c) {
        const silent = sources.filter((s) => spec.states[s] && !spec.states[s].signals.includes(c.signal.name));
        if (silent.length) err(where, `signal "${c.signal.name}" is not declared by: ${silent.join(", ")}`);
      }
    }
  };

  // bot
  stateRef("bot.start_state", spec.bot.start_state);

  // states
  for (const [id, s] of Object.entries(spec.states)) {
    const at = `states.${id}`;
    for (const c of s.collects) if (!slots.has(c)) err(at, `collects unknown slot "${c}"`);
    for (const c of s.count) if (!counters.has(c)) err(at, `counts unknown counter "${c}"`);
    for (const g of s.guards)
      if ("custom" in g) warn(at, `custom guard "${g.custom}" needs code registered by the app (customGuards); the studio and the chat can't run this bot without it`);
    for (const o of s.override_rules) {
      if (!rules.has(o.rule)) err(at, `overrides unknown rule "${o.rule}"`);
      else if (!spec.rules[o.rule].overridable) err(at, `rule "${o.rule}" is not overridable`);
    }
    const seen = new Set<string>();
    for (const c of s.checklist) { if (seen.has(c.id)) err(at, `duplicate checklist id "${c.id}"`); seen.add(c.id); }
  }

  // transitions
  const tIds = new Set<string>();
  for (const t of spec.transitions) {
    const at = `transitions.${t.id}`;
    if (tIds.has(t.id)) err(at, "duplicate transition id");
    tIds.add(t.id);
    const sources = fromStates(t.from);
    if (t.from !== "*") for (const s of sources) stateRef(at + ".from", s);
    stateRef(at + ".to", t.to);
    for (const r of t.reset) resettable(at + ".reset", r);
    setRef(at, t.set);
    conditionRefs(at, t.when, sources);
    for (const s of sources) if (spec.states[s]?.terminal) err(at, `leaves terminal state "${s}"`);
  }

  // priority ties: same source state, same priority (the linter will refine this
  // to "and both conditions can be true"; here every tie is reported)
  const byKey = new Map<string, string[]>();
  for (const t of spec.transitions)
    for (const s of fromStates(t.from)) {
      const key = `${s}@${t.priority}`;
      byKey.set(key, [...(byKey.get(key) ?? []), t.id]);
    }
  for (const [key, ids] of byKey)
    if (ids.length > 1) warn(`state ${key.split("@")[0]}`, `transitions ${ids.join(", ")} share priority ${key.split("@")[1]}`);

  // triggers
  for (const tr of spec.triggers) {
    const at = `triggers.${tr.id}`;
    stateRef(at + ".goto", tr.action.goto);
    for (const s of tr.except_states) stateRef(at + ".except_states", s);
    for (const r of tr.action.reset) resettable(at + ".reset", r);
    setRef(at, tr.action.set);
    conditionRefs(at, tr.detect, []);
    const kinds = [...walk(tr.detect)];
    if (tr.policy === "confirm" && !kinds.some((c) => "keywords" in c)) warn(at, "policy confirm only applies to keyword hits");
    if (kinds.some((c) => "signal" in c)) err(at, "triggers run before the reply and cannot use signals");
  }

  // overlays
  for (const [id, o] of Object.entries(spec.overlays)) {
    const at = `overlays.${id}`;
    for (const s of o.applies_to) {
      stateRef(at + ".applies_to", s);
    }
    conditionRefs(at, o.when, []);
  }

  // keyword sets test themselves
  for (const [id, set] of Object.entries(spec.keyword_sets)) {
    for (const ex of set.examples) if (!matchesKeywordSet(set, ex)) err(`keyword_sets.${id}`, `example does not match: "${ex}"`);
    for (const ex of set.counter_examples) if (matchesKeywordSet(set, ex)) err(`keyword_sets.${id}`, `counter-example matches: "${ex}"`);
  }

  // unused definitions
  for (const i of intents) if (!usedIntents.has(i)) warn(`intents.${i}`, "defined but never used");
  for (const k of kwsets) if (!usedKw.has(k)) warn(`keyword_sets.${k}`, "defined but never used");

  // tests
  for (const t of spec.tests) {
    const at = `tests.${t.id}`;
    stateRef(at + ".start", t.start.state);
    for (const s of Object.keys(t.start.slots)) if (!slots.has(s)) err(at, `unknown slot "${s}"`);
    for (const c of Object.keys(t.start.counters)) if (!counters.has(c)) err(at, `unknown counter "${c}"`);
    for (const turn of t.turns) {
      if (turn.expect.state) stateRef(at, turn.expect.state);
      if (turn.expect.transition && !tIds.has(turn.expect.transition)) err(at, `unknown transition "${turn.expect.transition}"`);
      if (turn.expect.trigger && !spec.triggers.some((x) => x.id === turn.expect.trigger)) err(at, `unknown trigger "${turn.expect.trigger}"`);
    }
  }

  return issues;
}

// --- CLI ----------------------------------------------------------------------

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) {
  const file = process.argv[2];
  if (!file) { console.error("usage: tsx src/check.ts <spec.yaml>"); process.exit(2); }
  const parsed = SpecSchema.safeParse(parse(readFileSync(file, "utf8")));
  if (!parsed.success) {
    for (const i of parsed.error.issues) console.log(`error  ${i.path.join(".")}: ${i.message}`);
    process.exit(1);
  }
  const issues = check(parsed.data);
  for (const i of issues) console.log(`${i.level.padEnd(9)}${i.where}: ${i.message}`);
  const errors = issues.filter((i) => i.level === "error").length;
  const s = parsed.data;
  console.log(
    `\n${file}: ${Object.keys(s.states).length} states, ${s.transitions.length} transitions, ` +
      `${s.triggers.length} triggers, ${Object.keys(s.intents).length} intents, ${s.tests.length} tests — ` +
      `${errors} errors, ${issues.length - errors} warnings`,
  );
  process.exit(errors ? 1 : 0);
}
