/** The studio's own rules for keeping a draft consistent: derived signal lists and signal names. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkOrder, describedBase, rename, renameWay, triggerBase, wayBase, emptyCondition, globalPriorities, move, prioritiesAfterMove, prioritiesFor, signalName, slotName, syncSignals } from "../studio/src/model.js";
import { blankBot } from "../src/studio/packs.js";
import type { Spec } from "../src/schema.js";

test("signal names are made from the sentence", () => {
  assert.equal(signalName("The user is ready to choose how to practise"), "user_is_ready_to_choose_how_to_practise");
  assert.equal(signalName("De klant wil een nieuwe fiets"), "klant_wil_een_nieuwe_fiets");
  assert.equal(signalName("  "), "");
  assert.ok(signalName("a very long sentence about everything the user might say before moving on").length <= 40);
});

test("each step declares exactly the signals its ways out listen to", () => {
  const d = blankBot("x") as unknown as Spec;
  d.states.start.signals = ["old_signal_nobody_uses"];
  d.transitions.push({ id: "go", from: "start", to: "end", priority: 50, reset: [], set: {}, when: { all: [{ signal: { name: "user_is_ready", description: "the user is ready" } }, { turns_in_state: { gte: 2 } }] } } as never);
  const synced = syncSignals(d);
  assert.deepEqual(synced.states.start.signals, ["user_is_ready"]);
  assert.deepEqual(synced.states.end.signals ?? [], []);
  assert.equal(syncSignals(synced), synced, "no change when already in sync");
});

test("names for new information skip the small words", () => {
  assert.equal(slotName("what the customer wants help with"), "what_customer_wants");
  assert.equal(slotName("Het merk van de fiets"), "merk_fiets");
  assert.equal(slotName("the"), "information");
});

test("turning a condition into a group keeps it, instead of two 'always' placeholders", () => {
  const d = { slots: { what_goal: {} } } as unknown as Parameters<typeof emptyCondition>[1];
  assert.deepEqual(emptyCondition("any", d, [], { slots_filled: ["what_goal"] }), { any: [{ slots_filled: ["what_goal"] }, { always: true }] });
  assert.deepEqual(emptyCondition("not", d, [], { slots_filled: ["what_goal"] }), { not: { slots_filled: ["what_goal"] } });
  assert.deepEqual(emptyCondition("any", d, [], { always: true }), { any: [{ always: true }, { always: true }] });
});

// --- the order ways out are checked in -------------------------------------------------

const way = (id: string, from: string, priority: number, when: object = { always: true }) => ({ id, from, to: "end", when, priority, reset: [], set: {} });
const orderDraft = () => ({
  states: { a: { terminal: false }, end: { terminal: true } },
  transitions: [way("stop", "*", 100), way("next", "a", 50), way("other", "a", 50), way("help", "*", 80)],
}) as unknown as Parameters<typeof checkOrder>[0];

test("a step's check order mixes in ways out from any step, ties in file order", () => {
  assert.deepEqual(checkOrder(orderDraft(), "a").map((c) => c.t.id), ["stop", "help", "next", "other"]);
});

test("dragging an own way out above one from any step gives it room, the global keeps its number", () => {
  const d = orderDraft();
  const order = move(checkOrder(d, "a"), 3, 0); // other, stop, help, next
  const p = prioritiesFor(order)!;
  assert.equal(p.stop, undefined);
  const after = { ...d, transitions: d.transitions.map((t) => ({ ...t, priority: p[t.id] ?? t.priority })) };
  assert.deepEqual(checkOrder(after, "a").map((c) => c.t.id), ["other", "stop", "help", "next"]);
  // between two ways from any step
  const between = prioritiesFor(move(checkOrder(d, "a"), 2, 1))!; // stop, next, help, other
  const after2 = { ...d, transitions: d.transitions.map((t) => ({ ...t, priority: between[t.id] ?? t.priority })) };
  assert.deepEqual(checkOrder(after2, "a").map((c) => c.t.id), ["stop", "next", "help", "other"]);
});

test("no room between two ways from any step with neighbouring numbers", () => {
  const d = orderDraft();
  d.transitions[3].priority = 99;
  assert.equal(prioritiesFor(move(checkOrder(d, "a"), 2, 1)), null);
});

test("reordering ways out from any step keeps their numbers, made distinct", () => {
  const [a, b] = [way("a", "*", 100), way("b", "*", 100)] as unknown as Parameters<typeof globalPriorities>[0];
  assert.deepEqual(globalPriorities([b, a] as never), { b: 100, a: 99 });
});

test("moving one way out only changes that one when it fits, so shared ways out keep their order elsewhere", () => {
  const d = orderDraft();
  d.transitions[2].priority = 40; // stop 100, help 80, next 50, other 40
  assert.deepEqual(prioritiesAfterMove(move(checkOrder(d, "a"), 3, 2), "other"), { other: 65 }); // between help 80 and next 50
  assert.deepEqual(prioritiesAfterMove(move(checkOrder(d, "a"), 3, 0), "other"), { other: 110 });
  // no room (two ways with neighbouring numbers): the step's own ways out are renumbered
  const tight = orderDraft(); // next 50 and other 50 tie
  const p = prioritiesAfterMove(move(checkOrder(tight, "a"), 3, 2), "other")!;
  const after = { ...tight, transitions: tight.transitions.map((t) => ({ ...t, priority: p[t.id] ?? t.priority })) };
  assert.deepEqual(checkOrder(after, "a").map((c) => c.t.id), ["stop", "help", "other", "next"]);
});

// --- automatic names -------------------------------------------------------------------

test("ways out are named after where they go from and to, and follow changes", () => {
  assert.equal(wayBase({ from: "intake", to: "give_advice" }), "intake_to_give_advice");
  assert.equal(wayBase({ from: "*", to: "end" }), "any_step_to_end");
  assert.equal(wayBase({ from: ["a", "b"], to: "end" }), "to_end");
  const d = {
    states: { intake: {}, give_advice: {}, end: {} },
    transitions: [{ id: "intake_to_give_advice", from: "intake", to: "end", when: { always: true }, priority: 50, reset: [], set: {} },
      { id: "intake_to_end", from: "intake", to: "end", when: { always: true }, priority: 40, reset: [], set: {} }],
    triggers: [], overlays: {}, bot: { start_state: "intake" },
    tests: [{ id: "t", description: "", start: { state: "intake" }, turns: [{ user: "x", expect: { transition: "intake_to_give_advice" } }] }],
  } as unknown as Parameters<typeof renameWay>[0];
  // target changed to end: the name intake_to_end is taken, so it gets a suffix; the test follows
  const r = renameWay(d, "intake_to_give_advice");
  assert.deepEqual(r.transitions.map((t) => t.id), ["intake_to_end_2", "intake_to_end"]);
  assert.equal(r.tests[0].turns[0].expect.transition, "intake_to_end_2");
  // renaming a step renames the automatic names that contain it
  const s = rename(r, "state", "intake", "welcome");
  assert.deepEqual(s.transitions.map((t) => t.id).sort(), ["welcome_to_end", "welcome_to_end_2"]);
  assert.ok(s.tests[0].turns[0].expect.transition?.startsWith("welcome_to_end"));
});

test("checks, tests and extra instructions get names from what they are", () => {
  assert.equal(triggerBase({ kind: "safety", detect: { any: [{ keywords: "safety_first_signs" }, { intent: "x" }] } } as never), "safety_first_signs");
  assert.equal(triggerBase({ kind: "boundary", detect: { always: true } } as never), "boundary_check");
  assert.equal(describedBase("Saying stop ends the conversation", "test"), "saying_stop_ends");
  assert.equal(describedBase("", "test"), "test");
  assert.equal(describedBase("123", "extra"), "extra");
});

test("a way out from any step can be moved within a step's list too", () => {
  const d = orderDraft(); // stop 100, help 80, next 50, other 50
  const p = prioritiesAfterMove(move(checkOrder(d, "a"), 0, 3), "stop")!; // stop to the bottom
  const after = { ...d, transitions: d.transitions.map((t) => ({ ...t, priority: p[t.id] ?? t.priority })) };
  assert.deepEqual(checkOrder(after, "a").map((c) => c.t.id), ["help", "next", "other", "stop"]);
});
