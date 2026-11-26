/**
 * The linter: design mistakes in a spec that is technically valid.
 *
 * check.ts answers "does this spec make sense to the engine?" (names exist, fields valid).
 * The linter answers "will this bot behave the way its designers think?" — design mistakes
 * found before anyone talks to the bot.
 *
 * Every issue is written for a non-technical reader: what is wrong, why it matters, how to fix it.
 * Severity: error = the bot can't work as written; warning = very likely a bug; note = check that this is intended.
 */
import type { Condition, Spec } from "../schema.js";
import { check, matchesKeywordSet } from "../check.js";
import { offlineClassifier } from "../adapters/offline.js";
import { llmSlotsOf, phasesOf, walk } from "../engine/conditions.js";
import { sourcesOf } from "../engine/machine.js";

export type Severity = "error" | "warning" | "note";

export interface LintIssue {
  rule: string;
  severity: Severity;
  /** Where in the spec, e.g. "states.intake" or "transitions.stop". */
  where: string;
  /** What is wrong, in one sentence. */
  message: string;
  /** Why it matters for the people using the bot. */
  why: string;
  /** What to change. */
  fix: string;
  /** Sample messages that show the problem. */
  examples?: string[];
}

type Transition = Spec["transitions"][number];

// ---------------------------------------------------------------------------
// Probes: messages that are meant to fire a transition, and what each condition does with them
// ---------------------------------------------------------------------------

type Tri = "yes" | "no" | "maybe";

interface Probe {
  message: string;
  keywordHits: Set<string>;
  intent: string | null;
}

/** Keyword sets and intents a condition needs to be true (not those under a `not`). */
function positiveRefs(c: Condition, negated = false, out = { keywords: new Set<string>(), intents: new Set<string>() }) {
  if ("keywords" in c && !negated) out.keywords.add(c.keywords);
  if ("intent" in c && !negated) out.intents.add(c.intent);
  if ("all" in c) c.all.forEach((x) => positiveRefs(x, negated, out));
  if ("any" in c) c.any.forEach((x) => positiveRefs(x, negated, out));
  if ("not" in c) positiveRefs(c.not, !negated, out);
  return out;
}

/** True whatever happens: `always`, or any/all built so that it can't be false. */
export const alwaysTrue = (c: Condition): boolean =>
  "always" in c || ("any" in c && c.any.some(alwaysTrue)) || ("all" in c && c.all.every(alwaysTrue));

/** Does this condition depend on what the user says? */
export const messageDriven = (c: Condition) => [...walk(c)].some((x) => "keywords" in x || "intent" in x);

/**
 * Three-valued evaluation for a probe message: keywords and intents are decided by the
 * message; slots, counters, turns and signals depend on the conversation, so they are "maybe".
 */
function evalTri(c: Condition, p: Probe): Tri {
  if ("always" in c) return "yes";
  if ("keywords" in c) return p.keywordHits.has(c.keywords) ? "yes" : "no";
  if ("intent" in c) return p.intent === c.intent ? "yes" : "no";
  if ("all" in c) {
    const r = c.all.map((x) => evalTri(x, p));
    return r.includes("no") ? "no" : r.every((x) => x === "yes") ? "yes" : "maybe";
  }
  if ("any" in c) {
    const r = c.any.map((x) => evalTri(x, p));
    return r.includes("yes") ? "yes" : r.every((x) => x === "no") ? "no" : "maybe";
  }
  if ("not" in c) {
    const r = evalTri(c.not, p);
    return r === "yes" ? "no" : r === "no" ? "yes" : "maybe";
  }
  return "maybe";
}

async function makeProbe(spec: Spec, message: string, intents: string[]): Promise<Probe> {
  const keywordHits = new Set(Object.entries(spec.keyword_sets).filter(([, s]) => matchesKeywordSet(s, message)).map(([id]) => id));
  let intent: string | null = null;
  if (intents.length) {
    // The offline classifier stands in for the real one: it decides by the examples written in the spec.
    const r = await offlineClassifier().classify({ message, candidates: intents.map((id) => ({ id, ...spec.intents[id] })), history: [] });
    if (r.intent && r.confidence >= 0.6) intent = r.intent;
  }
  return { message, keywordHits, intent };
}

/** Messages meant to fire a transition: its keyword phrases and examples, its intents' examples. */
function probeMessages(spec: Spec, t: { when: Condition }): string[] {
  const refs = positiveRefs(t.when);
  const out = new Set<string>();
  for (const k of refs.keywords) for (const m of [...(spec.keyword_sets[k]?.phrases ?? []), ...(spec.keyword_sets[k]?.examples ?? [])]) out.add(m);
  for (const i of refs.intents) for (const m of spec.intents[i]?.examples ?? []) out.add(m);
  return [...out];
}

// ---------------------------------------------------------------------------
// Graph helpers
// ---------------------------------------------------------------------------

const outgoing = (spec: Spec, state: string) =>
  spec.transitions.filter((t) => sourcesOf(spec, t.from).includes(state));

/** Ordered as the engine checks them before the reply: highest priority first, file order on ties. */
const beforeReply = (spec: Spec, state: string) =>
  outgoing(spec, state)
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => phasesOf(t.when, llmSlotsOf(spec)).includes("before"))
    .sort((a, b) => b.t.priority - a.t.priority || a.i - b.i)
    .map(({ t }) => t);

/** States that only ever answer once and hand back: reached only by triggers with then: return. */
function oneShotStates(spec: Spec): Set<string> {
  const out = new Set<string>();
  for (const id of Object.keys(spec.states)) {
    const triggers = spec.triggers.filter((t) => t.action.goto === id);
    if (!triggers.length || triggers.some((t) => t.action.then !== "return")) continue;
    if (spec.transitions.some((t) => t.to === id) || spec.bot.start_state === id) continue;
    out.add(id);
  }
  return out;
}

const stateList = (ids: string[]) => ids.map((s) => `"${s}"`).join(", ");

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

/** Every step needs a way out that the user can trigger, other than ending the conversation. (T2) */
function exits(spec: Spec, issues: LintIssue[]) {
  const oneShot = oneShotStates(spec);
  for (const [id, state] of Object.entries(spec.states)) {
    if (state.terminal || oneShot.has(id)) continue;
    const away = outgoing(spec, id).filter((t) => t.to !== id);
    // Information the model collects comes from what the user says, so giving it is the user's way on.
    const fromUser = (c: Condition) =>
      ("slots_filled" in c && c.slots_filled.some((n) => spec.slots[n]?.fill_by === "llm")) ||
      ("slot" in c && spec.slots[c.slot.name]?.fill_by === "llm");
    const byUser = away.filter((t) => messageDriven(t.when) || alwaysTrue(t.when) || [...walk(t.when)].some(fromUser));
    // A signal is the model passing on what the user asked for; a counter or turn limit is not.
    const bySignal = away.filter((t) => [...walk(t.when)].some((c) => "signal" in c) && !spec.states[t.to]?.terminal);
    const where = `states.${id}`;

    if (!away.length) {
      issues.push({ rule: "no-exit", severity: "error", where, message: `Once the conversation is in "${id}", nothing can move it anywhere else.`,
        why: "The conversation gets stuck in this step for good.", fix: `Add a transition from "${id}" to the step that should come next.` });
    } else if (!byUser.length) {
      issues.push({ rule: "no-user-exit", severity: "warning", where,
        message: `Only the model's signal or a counter can move the conversation out of "${id}"; nothing the user says can.`,
        why: "If the model never sends the signal, the user can't get out by asking.", fix: `Add a transition from "${id}" on what users say when they want to move on (an intent or keyword set).` });
    } else if (away.every((t) => spec.states[t.to]?.terminal) && away.some((t) => [...walk(t.when)].some((c) => "signal" in c))) {
      // Every way out ends the conversation and the model decides when it's done: a closing step.
      issues.push({ rule: "exit-only-by-ending", severity: "note", where,
        message: `Every way out of "${id}" ends the conversation.`,
        why: `That's right for a closing step. If users should be able to go back or start something new from here, they can't.`,
        fix: `If this isn't meant to be the last step, add a transition from "${id}" to another step (for example back to "${spec.bot.start_state}").` });
    } else if (byUser.every((t) => spec.states[t.to]?.terminal)) {
      issues.push({ rule: "exit-only-by-ending", severity: bySignal.length ? "note" : "warning", where,
        message: `The only thing users can say to leave "${id}" ends the whole conversation.`,
        why: `Someone who wants to stop this step, but not the conversation, has no way to say so.`,
        fix: bySignal.length
          ? `The model can still move on via ${stateList(bySignal.map((t) => t.id))}. If users should also be able to ask for it directly, add a transition on their words.`
          : `Add a transition from "${id}" for "stop this part" (for example back to feedback or an overview), separate from ending the conversation.` });
    }
  }
}

/**
 * The start step with a way out that's always true before the reply never answers anyone.
 * (Other steps answer once on the turn they're entered, so there it's a deliberate one-shot step.)
 */
function skippedSteps(spec: Spec, issues: LintIssue[]) {
  {
    const id = spec.bot.start_state;
    const state = spec.states[id];
    if (!state || state.terminal) return;
    const first = beforeReply(spec, id).find((t) => t.to !== id && alwaysTrue(t.when) && sourcesOf(spec, t.from).includes(id) && t.from !== "*");
    if (!first) return;
    const nested = !("always" in first.when);
    issues.push({ rule: "skipped-step", severity: "warning", where: `transitions.${first.id}`,
      message: `The start step "${id}" never answers: its way out to "${first.to}" ("${first.id}") is always true, so the user's first message moves straight on to "${first.to}".`,
      why: nested
        ? `Its condition has "Always (anything else)" inside "One of these is true", which makes the whole condition true before the model has replied or collected anything.`
        : `An unconditional transition is checked before the reply, so this step's instruction is never used.`,
      fix: nested
        ? `Remove the "Always" part, so the way out waits for the rest of its condition (for example the information being collected).`
        : `Give "${first.id}" a real condition, or remove "${id}" if it isn't needed.` });
  }
}

/**
 * "is <exact text>" on text the model writes in its own words almost never matches. A list of
 * values ("One of a list") makes the model choose, so the code can compare.
 */
function exactText(spec: Spec, issues: LintIssue[]) {
  const check = (c: Condition, where: string) => {
    for (const x of walk(c)) {
      if (!("slot" in x)) continue;
      const slot = spec.slots[x.slot.name];
      if (!slot || slot.type !== "text" || slot.fill_by !== "llm") continue;
      const value = x.slot.equals ?? x.slot.not_equals;
      if (typeof value !== "string" || value === "") continue;
      issues.push({ rule: "exact-text", severity: "warning", where,
        message: `This checks whether "${x.slot.name}" is exactly "${value}", but the model writes "${x.slot.name}" in its own words.`,
        why: `The model might write "${value.toLowerCase()}", or "problem with their bike", or anything else that means the same. The code compares the text letter by letter, so it will rarely match.`,
        fix: `Make "${x.slot.name}" "One of a list" (an enum) with the values you need, so the model has to choose one, and compare with that value. Or use "The model judges that…" instead.` });
    }
  };
  for (const t of spec.transitions) check(t.when, `transitions.${t.id}`);
  for (const t of spec.triggers) check(t.detect, `triggers.${t.id}`);
  for (const [id, o] of Object.entries(spec.overlays)) check(o.when, `overlays.${id}`);
}

/** Every step should be reachable from the start. */
function reachability(spec: Spec, issues: LintIssue[]) {
  const seen = new Set([spec.bot.start_state]);
  const queue = [spec.bot.start_state];
  while (queue.length) {
    const s = queue.shift()!;
    const next = [
      ...outgoing(spec, s).map((t) => t.to),
      ...spec.triggers.filter((t) => !t.except_states.includes(s)).map((t) => t.action.goto),
    ];
    for (const n of next) if (!seen.has(n)) { seen.add(n); queue.push(n); }
  }
  for (const id of Object.keys(spec.states))
    if (!seen.has(id))
      issues.push({ rule: "unreachable", severity: "warning", where: `states.${id}`, message: `No transition or trigger ever leads to "${id}".`,
        why: "This step is designed but no user will ever see it.", fix: `Add a transition to "${id}", or remove the step.` });
}

/** A message meant for one transition is caught by a higher-priority one that goes elsewhere. (T9, T10) */
async function overlaps(spec: Spec, issues: LintIssue[]) {
  const reported = new Set<string>();
  for (const state of Object.keys(spec.states)) {
    if (spec.states[state].terminal) continue;
    const ordered = beforeReply(spec, state);
    const intents = [...new Set(ordered.flatMap((t) => [...positiveRefs(t.when).intents]))];
    for (const [bi, b] of ordered.entries()) {
      if (!messageDriven(b.when)) continue;
      for (const message of probeMessages(spec, b)) {
        const probe = await makeProbe(spec, message, intents);
        if (evalTri(b.when, probe) === "no") continue; // not actually a message for b
        for (const a of ordered.slice(0, bi)) {
          if (a.to === b.to || !messageDriven(a.when)) continue;
          const r = evalTri(a.when, probe);
          if (r === "no") continue;
          const key = `${state}|${a.id}|${b.id}|${r}`;
          const existing = issues.find((x) => x.rule === "overlap" && (x as LintIssue & { key?: string }).key === key);
          if (existing) { if (existing.examples!.length < 3) existing.examples!.push(message); continue; }
          if (reported.has(key)) continue;
          reported.add(key);
          // A step's own way out placed above one from any step (like stopping) deserves a warning even
          // when it only might catch the message: in this step, that general way out stops working.
          const overGeneral = b.from === "*" && a.from !== "*";
          const issue: LintIssue & { key: string } = {
            key,
            rule: "overlap",
            severity: r === "yes" || overGeneral ? "warning" : "note",
            where: `transitions.${overGeneral ? a.id : b.id}`,
            message:
              r === "yes"
                ? `In "${state}", a message meant for "${b.id}" (to "${b.to}") is caught first by "${a.id}" (to "${a.to}").`
                : `In "${state}", a message meant for "${b.id}" (to "${b.to}") can be caught by "${a.id}" (to "${a.to}") when its other conditions hold.`,
            why: overGeneral
              ? `"${a.id}" is checked before "${b.id}", which works in every step. In "${state}", users who say this end up in "${a.to}" instead of "${b.to}".`
              : `"${a.id}" has a higher priority, so the user ends up in "${a.to}" instead of "${b.to}".`,
            fix: overGeneral
              ? `If that's not what you want: move "${a.id}" below "${b.id}" in the ways out of "${state}", or make its phrases more specific.`
              : `If that's wrong: raise the priority of "${b.id}", add a counter-example or "not" to "${a.id}", or make the phrases more specific.`,
            examples: [message],
          };
          issues.push(issue);
        }
      }
    }
  }
  for (const i of issues) delete (i as { key?: string }).key;
}

/** A transition that can never fire, because an unconditional one above it always wins. */
function shadowed(spec: Spec, issues: LintIssue[]) {
  for (const state of Object.keys(spec.states)) {
    const ordered = beforeReply(spec, state);
    const always = ordered.findIndex((t) => alwaysTrue(t.when));
    if (always < 0) continue;
    for (const t of ordered.slice(always + 1)) {
      if (!sourcesOf(spec, t.from).includes(state)) continue;
      issues.push({ rule: "shadowed", severity: t.from === "*" ? "warning" : "error", where: `transitions.${t.id}`,
        message: t.from === "*"
          ? `In "${state}", "${t.id}" (from any step) never works: "${ordered[always].id}" is always true and is checked first.`
          : `In "${state}", "${t.id}" can never fire before the reply: "${ordered[always].id}" (always) has a higher priority.`,
        why: "Whatever the user says, the conversation takes the unconditional transition.",
        fix: `Give "${ordered[always].id}" the lowest priority of the transitions from "${state}".` });
    }
  }
}

/** Going back to the start without deciding what to forget. (T6) */
function restartResets(spec: Spec, issues: LintIssue[]) {
  const start = spec.bot.start_state;
  const collected = spec.states[start].collects;
  if (!collected.length) return;
  for (const t of spec.transitions) {
    if (t.to !== start || t.from === start || (Array.isArray(t.from) && t.from.includes(start))) continue;
    const kept = collected.filter((s) => !t.reset.includes(s));
    if (!kept.length || t.note) continue;
    issues.push({ rule: "restart-keeps-context", severity: t.reset.length ? "note" : "warning", where: `transitions.${t.id}`,
      message: `"${t.id}" goes back to the start ("${start}") but keeps ${stateList(kept)}.`,
      why: "If this is a new topic, the bot will think it already knows who and what it's about, and skip questions it should ask.",
      fix: `Add the slots to forget to "reset", or add a "note" saying why they are kept (for example: same person, new format).` });
  }
}

/** Signals, counters and slots that are declared but never do anything. (R3, A6) */
function deadParts(spec: Spec, issues: LintIssue[]) {
  for (const [id, state] of Object.entries(spec.states)) {
    const used = new Set(outgoing(spec, id).flatMap((t) => [...walk(t.when)].flatMap((c) => ("signal" in c ? [c.signal.name] : []))));
    for (const s of state.signals)
      if (!used.has(s))
        issues.push({ rule: "unused-signal", severity: "warning", where: `states.${id}`, message: `"${id}" asks the model for the signal "${s}", but no transition from "${id}" listens to it.`,
          why: "The model is told to report something that changes nothing.", fix: `Add a transition from "${id}" on signal "${s}", or remove it from signals.` });
    if (state.max_turns !== undefined && !outgoing(spec, id).some((t) => [...walk(t.when)].some((c) => "turns_in_state" in c)))
      issues.push({ rule: "max-turns-not-enforced", severity: "warning", where: `states.${id}`, message: `"${id}" has max_turns: ${state.max_turns}, but no transition uses turns_in_state.`,
        why: "max_turns alone doesn't move the conversation on; the step can go on forever.", fix: `Add a transition from "${id}" with when: { turns_in_state: { gte: ${state.max_turns} } }.` });
  }

  const allConds = [...spec.transitions.map((t) => t.when), ...spec.triggers.map((t) => t.detect), ...Object.values(spec.overlays).map((o) => o.when)];
  const usedCounters = new Set(allConds.flatMap((c) => [...walk(c)].flatMap((x) => ("counter" in x ? [x.counter.name] : []))));
  const countedCounters = new Set(Object.values(spec.states).flatMap((s) => s.count));
  for (const c of Object.keys(spec.counters)) {
    if (usedCounters.has(c) && !countedCounters.has(c))
      issues.push({ rule: "counter-never-counted", severity: "warning", where: `counters.${c}`, message: `"${c}" is checked by a condition, but no step counts it.`,
        why: "It stays 0, so the condition never changes.", fix: `Add "${c}" to the count list of the step it should count.` });
    if (!usedCounters.has(c))
      issues.push({ rule: "counter-unused", severity: "note", where: `counters.${c}`, message: `"${c}" is never checked by a condition.`, why: "It is counted but changes nothing.", fix: "Use it in a transition, or remove it." });
  }

  const setSomewhere = new Set([
    ...spec.transitions.flatMap((t) => Object.keys(t.set)),
    ...spec.triggers.flatMap((t) => Object.keys(t.action.set)),
  ]);
  for (const [id, slot] of Object.entries(spec.slots))
    if (slot.fill_by === "engine" && (slot.default === undefined || slot.default === null) && !setSomewhere.has(id))
      issues.push({ rule: "slot-never-set", severity: "warning", where: `slots.${id}`, message: `"${id}" is filled by the engine, but no transition or trigger ever sets it.`,
        why: "It stays empty for the whole conversation.", fix: `Set it in a transition's "set", or change fill_by to llm.` });
}

const SHORT_WORDS: Record<string, string[]> = {
  en: ["yes", "no", "ok", "okay", "a", "b", "c", "the", "it", "so", "go", "do"],
  nl: ["ja", "nee", "ok", "oké", "a", "b", "c", "de", "het", "dat", "doe", "goed", "dag", "top", "prima"],
};

/** Phrases that match far more than intended, and intents whose examples look like another intent's. (A3) */
async function keywordQuality(spec: Spec, issues: LintIssue[]) {
  const shortWords = new Set(SHORT_WORDS[spec.bot.language] ?? SHORT_WORDS.en);
  for (const [id, set] of Object.entries(spec.keyword_sets)) {
    if (set.match !== "contains") continue;
    const broad = set.phrases.filter((p) => p.trim().length <= 2 || shortWords.has(p.trim().toLowerCase()));
    if (broad.length)
      issues.push({ rule: "broad-phrase", severity: "note", where: `keyword_sets.${id}`,
        message: `${stateList(broad)} in "${id}" matches anywhere in a message.`,
        why: `A message like "${broad[0]}, but …" or one that only mentions the word in passing also matches.`,
        fix: `Use match: whole_message or starts_with for short answers, or use longer phrases.`, examples: broad });
  }

  const intentIds = Object.keys(spec.intents);
  if (intentIds.length < 2) return;
  for (const id of intentIds) {
    for (const ex of spec.intents[id].examples) {
      const r = await offlineClassifier().classify({ message: ex, candidates: intentIds.map((i) => ({ id: i, ...spec.intents[i] })), history: [] });
      if (r.intent && r.intent !== id && r.confidence >= 0.6)
        issues.push({ rule: "intent-confusion", severity: "warning", where: `intents.${id}`,
          message: `The example "${ex}" of "${id}" looks more like intent "${r.intent}".`,
          why: "The classifier may pick the other intent for messages like this.",
          fix: `Make the examples more distinct, or add "${ex}" as a counter-example to "${r.intent}".`, examples: [ex] });
    }
  }
}

/** Instructions that mention fields or ids the spec doesn't have. */
function promptLeftovers(spec: Spec, issues: LintIssue[]) {
  const known = new Set<string>([
    ...Object.keys(spec.slots), ...Object.keys(spec.counters), ...Object.keys(spec.states), ...Object.keys(spec.rules),
    ...Object.keys(spec.intents), ...Object.keys(spec.keyword_sets), ...Object.keys(spec.overlays),
    ...Object.values(spec.slots).flatMap((s) => s.values ?? []),
    ...Object.values(spec.states).flatMap((s) => [...s.signals, ...s.checklist.map((c) => c.id)]),
    "safety_concern", "slot_updates", "checklist_confidence", "turns_in_state", "max_turns", "fill_in",
  ]);
  const idLike = /\b[a-z]+(?:_[a-z0-9]+)+\b/g;
  const texts: [string, string][] = [
    ...Object.entries(spec.states).map(([id, s]) => [`states.${id}`, `${s.description}\n${s.instruction}`] as [string, string]),
    ...Object.entries(spec.rules).map(([id, r]) => [`rules.${id}`, r.text] as [string, string]),
    ...Object.entries(spec.overlays).map(([id, o]) => [`overlays.${id}`, o.instruction] as [string, string]),
  ];
  for (const [where, text] of texts) {
    const unknown = [...new Set(text.match(idLike) ?? [])].filter((w) => !known.has(w));
    if (unknown.length)
      issues.push({ rule: "unknown-reference", severity: "note", where, message: `The text mentions ${stateList(unknown)}, which ${unknown.length > 1 ? "are" : "is"} not a slot, signal or step in this spec.`,
        why: "The model may look for a field that doesn't exist, or follow an instruction meant for another setup.", fix: "Rename it to the slot or signal it refers to, or remove the sentence.", examples: unknown });
  }
}

/** Minimums for bots that can meet people in distress. */
function safetyMinimums(spec: Spec, issues: LintIssue[]) {
  const safety = spec.triggers.filter((t) => t.kind === "safety");
  if (!safety.length) {
    issues.push({ rule: "no-safety-trigger", severity: "warning", where: "triggers", message: "The bot has no safety trigger.",
      why: "If someone shares that they or someone else is in danger, nothing makes the bot respond differently.",
      fix: "Add the default safety pack for this language, or a safety trigger with a keyword set and llm_audit: true." });
    return;
  }
  // An extra instruction reaches a character too. Often that's the point (setting the scene), so a note.
  for (const [id, o] of Object.entries(spec.overlays)) {
    const characters = o.applies_to.filter((s) => spec.states[s]?.in_character);
    if (characters.length)
      issues.push({ rule: "overlay-in-character", severity: "note", where: `overlays.${id}`,
        message: `"${id}" also applies to ${stateList(characters)}, where the bot speaks as a character.`,
        why: "The character follows this instruction too, which can break the role (a crisis tone in a mock interview, for example).",
        fix: `Keep it if it's meant for the scene; otherwise remove ${stateList(characters)} from applies_to.` });
  }
  const checkedTargets = new Set<string>();
  // The model's own audit only needs to be on one safety check: it fires the first one that has it.
  const audited = safety.some((t) => t.llm_audit);
  for (const t of safety) {
    const where = `triggers.${t.id}`;
    if (!t.llm_audit && !audited)
      issues.push({ rule: "safety-without-audit", severity: "note", where, message: `Safety trigger "${t.id}" relies on keywords only.`,
        why: "Indirect signals (\"I can't do this anymore\") rarely match a keyword list.", fix: "Set llm_audit: true so the model's own safety check can also fire it." });
    if (t.except_states.length)
      issues.push({ rule: "safety-skipped", severity: "warning", where, message: `Safety trigger "${t.id}" is switched off in ${stateList(t.except_states)}.`,
        why: "A safety signal in those steps gets no safety response.", fix: "Remove except_states from safety triggers, unless there is a documented reason." });
    const target = spec.states[t.action.goto];
    if (!target || checkedTargets.has(t.action.goto)) continue;
    checkedTargets.add(t.action.goto);
    if (!target.guards.some((g) => "strip_numbers" in g || "strip_phone_numbers" in g))
      issues.push({ rule: "safety-numbers-unfiltered", severity: "warning", where: `states.${t.action.goto}`,
        message: `The safety step "${t.action.goto}" doesn't filter numbers out of the model's reply.`,
        why: "Models often add hotline numbers of their own, which can be wrong or for another country.", fix: "Add the guard strip_numbers: { min_digits: 2 } and give the vetted numbers as fixed_text." });
    if (!target.fixed_text)
      issues.push({ rule: "safety-no-fixed-text", severity: "warning", where: `states.${t.action.goto}`,
        message: `The safety step "${t.action.goto}" has no fixed_text.`,
        why: "Vetted crisis information should never depend on what the model writes.", fix: "Add fixed_text with the hotlines for your audience, shown before the reply." });
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export interface LintOptions {
  /** Extra checks that need a model, e.g. contradictions between rules and instructions. */
  extra?: (spec: Spec) => Promise<LintIssue[]>;
}

export async function lint(spec: Spec, options: LintOptions = {}): Promise<LintIssue[]> {
  const issues: LintIssue[] = check(spec).map((i) => ({
    rule: "check",
    severity: i.level,
    where: i.where,
    message: i.message,
    why: i.level === "error"
      ? "The bot won't start until this is fixed."
      : "It works, but something is defined that has no effect, or behaves differently than it looks.",
    fix: i.level === "error"
      ? "Correct the name or value mentioned above, or add what it refers to."
      : "Use it, remove it, or check that this is what you meant.",
  }));
  exits(spec, issues);
  reachability(spec, issues);
  await overlaps(spec, issues);
  shadowed(spec, issues);
  skippedSteps(spec, issues);
  restartResets(spec, issues);
  deadParts(spec, issues);
  await keywordQuality(spec, issues);
  promptLeftovers(spec, issues);
  exactText(spec, issues);
  safetyMinimums(spec, issues);
  if (options.extra) issues.push(...(await options.extra(spec)));
  const order: Record<Severity, number> = { error: 0, warning: 1, note: 2 };
  return issues.sort((a, b) => order[a.severity] - order[b.severity]);
}

export type { Transition };
