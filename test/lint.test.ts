/**
 * The linter's acceptance test: put a known design mistake back into a clean example, one at a
 * time, and the linter must flag it. On the clean examples it must stay (nearly) quiet.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { offlineLLM } from "../src/adapters/offline.js";
import { loadSpec } from "../src/load.js";
import { contradictionCheck } from "../src/lint/contradictions.js";
import { lint, type LintIssue, type Severity } from "../src/lint/lint.js";
import type { Spec } from "../src/schema.js";

const clean = loadSpec("examples/interview-practice.yaml");
const bikeShop = loadSpec("examples/bike-shop.yaml");
const copy = (s: Spec): Spec => structuredClone(s);
const key = (i: LintIssue) => `${i.rule}|${i.where}|${i.message}`;
const atLeast = (s: Severity, min: Severity) => ({ error: 0, warning: 1, note: 2 })[s] <= ({ error: 0, warning: 1, note: 2 })[min];

async function newIssues(mutated: Spec, base: Spec = clean, options = {}) {
  const before = new Set((await lint(base, options)).map(key));
  return (await lint(mutated, options)).filter((i) => !before.has(key(i)));
}

async function expectFlag(name: string, mutate: (s: Spec) => void, rule: string, where: string, min: Severity = "warning", base = clean) {
  const s = copy(base);
  mutate(s);
  const found = await newIssues(s, base);
  const hit = found.find((i) => i.rule === rule && i.where === where);
  assert.ok(hit, `${name}: expected ${rule} at ${where}, got:\n${found.map((i) => `  ${i.severity} ${i.rule} ${i.where}: ${i.message}`).join("\n") || "  nothing"}`);
  assert.ok(atLeast(hit.severity, min), `${name}: ${rule} is only a ${hit.severity}`);
  return hit;
}

// --- false alarms --------------------------------------------------------------------

test("the examples are clean: no errors, warnings or notes", async () => {
  for (const spec of [clean, bikeShop]) {
    const issues = await lint(spec);
    assert.deepEqual(issues.map((i) => `${i.severity} ${i.rule} ${i.where}`), [], spec.bot.name);
  }
});

test("a bare safety step: only the known safety-step problems", async () => {
  const s = copy(clean);
  delete s.states.safety.fixed_text;
  s.states.safety.guards = [];
  s.transitions = s.transitions.filter((t) => t.id !== "safety_to_practice");
  delete s.intents.continue_practice;
  const issues = (await lint(s)).filter((i) => i.severity !== "note");
  assert.deepEqual(issues.map((i) => i.rule).sort(), ["exit-only-by-ending", "safety-no-fixed-text", "safety-numbers-unfiltered"]);
  assert.ok(issues.every((i) => i.where === "states.safety"));
});

// --- known design mistakes, put back one at a time ---------------------------------------

test("no way to stop the roleplay except ending everything (or a counter)", async () => {
  const hit = await expectFlag("stop", (s) => { s.transitions = s.transitions.filter((t) => t.id !== "stop_roleplay"); }, "exit-only-by-ending", "states.roleplay_playing");
  assert.equal(hit.severity, "warning");
});

test("'new topic' goes back to the start and keeps the old role and focus", async () => {
  await expectFlag("restart", (s) => {
    const t = s.transitions.find((x) => x.id === "new_topic")!;
    t.reset = [];
    delete t.note;
  }, "restart-keeps-context", "transitions.new_topic");
});

test("a bare 'done' ends the whole conversation during an exercise", async () => {
  const hit = await expectFlag("done", (s) => {
    const t = s.transitions.find((x) => x.id === "end_conversation")!;
    t.when = { any: [{ intent: "end_conversation" }, { keywords: "only_done" }] };
    t.priority = 120;
  }, "overlap", "transitions.exercise_to_takeaways");
  assert.ok(hit.examples!.some((e) => /^done/i.test(e)), "shows the message that goes wrong");
});

test("rule vs. step instruction (LLM check), only when the override is missing", async () => {
  // A stand-in model that reports the conflict whenever both passages are in the prompt.
  const llm = offlineLLM((req) => {
    const p = req.messages[0]?.content ?? "";
    const both = p.includes("[rule:verify_interpretations]") && p.includes("not a question");
    return {
      conflicts: both
        ? [{ first: "rule:verify_interpretations", first_quote: "Check every interpretation", second: "instruction", second_quote: "A clear statement, not a question", explanation: "One requires a check question, the other forbids it." }]
        : [],
      irrelevant: [],
    };
  });
  const extra = contradictionCheck(llm);
  assert.equal((await lint(clean, { extra })).filter((i) => i.rule === "contradiction").length, 0, "the override removes the rule from that prompt");

  const s = copy(clean);
  s.states.choose_practice.override_rules = [];
  const hit = (await lint(s, { extra })).find((i) => i.rule === "contradiction");
  assert.equal(hit?.where, "states.choose_practice");
  assert.match(hit!.fix, /override_rules/);
});

test("a detector that is defined but never used", async () => {
  await expectFlag("unused", (s) => { s.triggers = s.triggers.filter((t) => t.id !== "out_of_scope_topic"); }, "check", "keyword_sets.out_of_scope_terms");
});

test("an extra instruction applied to the in-character roleplay", async () => {
  await expectFlag("in character", (s) => { s.overlays.safety_aware.applies_to.push("roleplay_playing"); }, "overlay-in-character", "overlays.safety_aware", "note");
});

test("a short word that matches anywhere", async () => {
  await expectFlag("broad", (s) => { s.keyword_sets.out_of_scope_terms.phrases.push("the"); }, "broad-phrase", "keyword_sets.out_of_scope_terms", "note");
});

// --- other design mistakes ---------------------------------------------------------------

test("a catch-all above other transitions makes them unreachable", async () => {
  await expectFlag("shadow", (s) => {
    const t = s.transitions.find((x) => x.id === "to_example_answer")!;
    t.when = { always: true };
    t.priority = 100;
  }, "shadowed", "transitions.to_star_coaching", "error");
});

test("a signal the model is asked for, but nothing listens to", async () => {
  await expectFlag("signal", (s) => { s.states.star_coaching.signals = ["ready_for_next_step"]; }, "unused-signal", "states.star_coaching");
});

test("a counter that nothing counts", async () => {
  await expectFlag("counter", (s) => { s.states.roleplay_playing.count = []; }, "counter-never-counted", "counters.roleplay_exchanges");
});

test("a step nothing leads to", async () => {
  await expectFlag("unreachable", (s) => { s.transitions = s.transitions.filter((t) => t.to !== "reflect_review"); }, "unreachable", "states.reflect_review");
});

test("safety minimums: fixed hotline text, number filter, no skipped steps", async () => {
  await expectFlag("fixed", (s) => { delete s.states.safety.fixed_text; }, "safety-no-fixed-text", "states.safety");
  await expectFlag("filter", (s) => { s.states.safety.guards = []; }, "safety-numbers-unfiltered", "states.safety");
  await expectFlag("except", (s) => { s.triggers.find((t) => t.id === "crisis")!.except_states = ["roleplay_playing"]; }, "safety-skipped", "triggers.crisis");
});

test("an instruction that mentions a field that doesn't exist", async () => {
  await expectFlag("leftover", (s) => { s.states.choose_practice.instruction += "\nThen set decision_route to STEP3A."; }, "unknown-reference", "states.choose_practice", "note");
});

test("intents whose examples look like another intent's", async () => {
  // "Stop the roleplay" is now an example of both: the checker flags the confusion.
  await expectFlag("confusion", (s) => { s.intents.choose_roleplay.examples.push("Stop the roleplay"); }, "intent-confusion", "intents.stop_roleplay", "warning");
});

// --- a small bot like the ones people build in the studio (Sprocket) -----------------------

const sprocket = (intakeWhen: Spec["transitions"][number]["when"]): Spec => ({
  spec_version: "0.1",
  bot: { name: "Sprocket", language: "en", purpose: "Help bike shop customers", audience: "Customers", persona: { tone: "friendly" }, out_of_scope: [], start_state: "intake" },
  rules: {}, counters: {}, intents: {}, overlays: {}, triggers: [], tests: [],
  slots: { what_goal: { type: "text", description: "What the customer wants", fill_by: "llm" } },
  keyword_sets: { wants_to_stop: { description: "Wants to stop", phrases: ["stop"], match: "contains", examples: ["stop"], counter_examples: [] } },
  states: {
    intake: { description: "Find out what they need", instruction: "Ask what they need.", collects: ["what_goal"], signals: [], count: [], checklist: [], guards: [], override_rules: [], suggestions: [], in_character: false, terminal: false },
    give_advice: { description: "Give advice", instruction: "Advise.", collects: [], signals: ["answered"], count: [], checklist: [], guards: [], override_rules: [], suggestions: [], in_character: false, terminal: false },
    end: { description: "End", instruction: "Say goodbye.", collects: [], signals: [], count: [], checklist: [], guards: [], override_rules: [], suggestions: [], in_character: false, terminal: true },
  },
  transitions: [
    { id: "stop", from: "*", to: "end", when: { keywords: "wants_to_stop" }, priority: 100, reset: [], set: {} },
    { id: "give_advice_next", from: "give_advice", to: "end", when: { signal: { name: "answered", min_confidence: 0.7 } }, priority: 50, reset: [], set: {} },
    { id: "intake_next", from: "intake", to: "give_advice", when: intakeWhen, priority: 50, reset: [], set: {} },
  ],
});

test("an always-true condition nested in any counts as a way out (no false exit-only-by-ending)", async () => {
  const issues = await lint(sprocket({ any: [{ slots_filled: ["what_goal"] }, { always: true }] }));
  assert.equal(issues.find((i) => i.where === "states.intake" && i.rule.startsWith("exit")), undefined);
});

test("a start step whose way out is always true never answers", async () => {
  for (const when of [{ always: true as const }, { any: [{ slots_filled: ["what_goal"] }, { always: true as const }] }]) {
    const hit = (await lint(sprocket(when))).find((i) => i.rule === "skipped-step");
    assert.equal(hit?.where, "transitions.intake_next");
    assert.equal(hit?.severity, "warning");
  }
  assert.equal((await lint(sprocket({ slots_filled: ["what_goal"] }))).find((i) => i.rule === "skipped-step"), undefined);
});

test("a closing step the model ends is a note, not a warning", async () => {
  const hit = (await lint(sprocket({ slots_filled: ["what_goal"] }))).find((i) => i.where === "states.give_advice");
  assert.equal(hit?.rule, "exit-only-by-ending");
  assert.equal(hit?.severity, "note");
});

test("a way out that waits for information the model collects counts as the user's way on", async () => {
  const issues = await lint(sprocket({ slots_filled: ["what_goal"] }));
  assert.equal(issues.find((i) => i.where === "states.intake"), undefined);
});

test("a step's own way out above a way out from any step warns, even when it only might catch the message", async () => {
  const s = sprocket({ slots_filled: ["what_goal"] });
  s.keyword_sets.done = { description: "Done", phrases: ["stop", "done"], match: "contains", examples: ["stop"], counter_examples: [] };
  s.slots.has_bike = { type: "boolean", description: "Has a bike", fill_by: "llm" } as never;
  // keyword + a slot condition: only "maybe" catches "stop", which used to be a note
  s.transitions.push({ id: "give_advice_done", from: "give_advice", to: "intake", when: { all: [{ keywords: "done" }, { slot: { name: "has_bike", equals: true } }] }, priority: 120, reset: [], set: {} });
  const hit = (await lint(s)).find((i) => i.rule === "overlap" && i.where === "transitions.give_advice_done");
  assert.equal(hit?.severity, "warning");
  // below "stop" it's fine
  s.transitions.at(-1)!.priority = 10;
  assert.equal((await lint(s)).find((i) => i.rule === "overlap" && i.message.includes('meant for "stop"')), undefined);
});

test("an always-true way out above a way out from any step warns that it never works there", async () => {
  const s = sprocket({ slots_filled: ["what_goal"] });
  s.transitions.push({ id: "give_advice_on", from: "give_advice", to: "intake", when: { always: true }, priority: 120, reset: [], set: {} });
  const hit = (await lint(s)).find((i) => i.rule === "shadowed" && i.where === "transitions.stop" && i.message.includes("give_advice"));
  assert.equal(hit?.severity, "warning");
});

test("comparing free text the model writes with an exact sentence warns; a list of values doesn't", async () => {
  const s = sprocket({ slots_filled: ["what_goal"] });
  s.transitions.push({ id: "intake_to_end", from: "intake", to: "end", when: { slot: { name: "what_goal", equals: "I have a problem with my current bike" } }, priority: 60, reset: [], set: {} });
  const hit = (await lint(s)).find((i) => i.rule === "exact-text");
  assert.equal(hit?.where, "transitions.intake_to_end");
  assert.equal(hit?.severity, "warning");
  s.slots.what_goal = { type: "enum", values: ["buy", "repair"], description: "Goal", fill_by: "llm" } as never;
  (s.transitions.at(-1)!.when as { slot: { equals: string } }).slot.equals = "repair";
  assert.equal((await lint(s)).find((i) => i.rule === "exact-text"), undefined);
});
