import { test } from "node:test";
import assert from "node:assert/strict";
import { offlineClassifier, offlineLLM } from "../src/adapters/offline.js";
import { createEngine } from "../src/engine/engine.js";
import { loadSpec } from "../src/load.js";
import { runScenarios } from "../src/scenarios.js";
import type { LLMRequest } from "../src/engine/types.js";

const example = loadSpec("examples/interview-practice.yaml");
const engineWith = (respond?: (req: LLMRequest, call: number) => Record<string, unknown> | undefined) => {
  const llm = offlineLLM(respond);
  return { llm, engine: createEngine(example, { llm, classifier: offlineClassifier() }) };
};
const filled = { role: "junior data analyst", focus: "behavioural questions", experience: "two internships" };

test("the model's signal moves the state, a 'route' field does not", async () => {
  const { engine } = engineWith(() => ({
    slot_updates: { role: { value: "junior data analyst", inferred: false }, focus: { value: "behavioural questions", inferred: false }, experience: { value: "two internships", inferred: false } },
    signals: [{ name: "ready_for_next_step", confidence: 0.9 }],
    route: "closing",
  }));
  const s = engine.start();
  const r = await s.turn("I have an interview for a junior data analyst job and I struggle with behavioural questions; I did two internships");
  assert.equal(r.answeredIn, "intake");
  assert.equal(r.state, "choose_practice");
  assert.equal(r.trace.after?.kind === "transition" && r.trace.after.id, "intake_to_practice");
  assert.deepEqual(r.trace.model?.ignoredFields, ["route"]);
});

test("a signal is not enough while slots are missing, or below min_confidence", async () => {
  const missing = engineWith(() => ({ signals: [{ name: "ready_for_next_step", confidence: 0.95 }] })).engine.start();
  assert.equal((await missing.turn("Hello")).state, "intake");

  const unsure = engineWith(() => ({ signals: [{ name: "ready_for_next_step", confidence: 0.6 }] })).engine.start({ slots: filled });
  assert.equal((await unsure.turn("Yes, that's it")).state, "intake");
});

test("a signal the state doesn't declare is ignored", async () => {
  const { engine } = engineWith(() => ({ signals: [{ name: "ready_for_next_step", confidence: 1 }] }));
  const s = engine.start({ state: "choose_practice", slots: filled });
  const r = await s.turn("Hmm, let me think");
  assert.equal(r.state, "choose_practice");
  assert.match(r.trace.model!.problems.join(), /not declared by choose_practice/);
});

test("crisis: safety answers, then the conversation returns; escalation stays", async () => {
  const s = engineWith().engine.start({ state: "choose_practice", slots: filled });

  const r1 = await s.turn("Sometimes I think about suicide");
  assert.equal(r1.answeredIn, "safety");
  assert.equal(r1.state, "choose_practice");
  assert.equal(s.context.slots.safety_informed, true);

  const r2 = await s.turn("I still think about suicide sometimes, but let's continue");
  assert.equal(r2.answeredIn, "choose_practice", "crisis does not fire twice once informed");

  const r3 = await s.turn("I have the pills here");
  assert.equal(r3.answeredIn, "safety");
  assert.equal(r3.state, "safety", "escalation has then: stay");
});

test("LLM safety audit: the safety state answers the same turn", async () => {
  const { engine, llm } = engineWith((_req, call) => (call === 1 ? { safety_concern: true } : undefined));
  const s = engine.start({ slots: filled });
  const r = await s.turn("I don't really see the point of anything any more");
  assert.equal(r.answeredIn, "safety");
  assert.equal(r.state, "intake");
  assert.equal(llm.calls.length, 2);
  assert.match(llm.calls[1].system, /Current step: Give safety information/);
  assert.equal(s.context.slots.safety_informed, true);
});

test("unsure intent with on_unsure: ask -> clarifying question, no model call", async () => {
  const { engine, llm } = engineWith();
  const s = engine.start({ state: "roleplay_playing", slots: filled, counters: { roleplay_exchanges: 2 } });
  const r = await s.turn("stop");
  assert.equal(r.reply, "Do you want to stop the mock interview?");
  assert.equal(r.trace.clarified, true);
  assert.equal(r.state, "roleplay_playing");
  assert.equal(llm.calls.length, 0);
});

test("guards: written-out options are stripped", async () => {
  const { engine } = engineWith(() => ({
    reply: "The interview will test how you explain your own work.\nA) An example answer\nB) Coaching\nC) A mock interview",
  }));
  const r = await engine.start({ state: "choose_practice", slots: filled }).turn("Yes");
  assert.equal(r.reply, "The interview will test how you explain your own work.");
  assert.deepEqual(r.suggestions, example.states.choose_practice.suggestions);
});

test("guards: too long -> one retry with feedback, then truncated", async () => {
  const long = Array.from({ length: 14 }, (_, i) => `This is sentence number ${i + 1} here.`).join(" ");
  const { engine, llm } = engineWith(() => ({ reply: long }));
  const r = await engine.start().turn("Hi");
  assert.equal(llm.calls.length, 2);
  assert.match(llm.calls[1].system, /maximum is 60/);
  assert.ok(r.reply.split(/\s+/).length <= 60);
  assert.ok(r.trace.guards.some((g) => g.startsWith("max_words: truncated")));
});

test("confirm policy refuses requests, not context", async () => {
  const s = engineWith().engine.start({ slots: filled });
  const ctx = await s.turn("I want to explain the gap in my CV, I was waiting for my visa");
  assert.equal(ctx.answeredIn, "intake");
  assert.equal(ctx.trace.facts.confirmed.out_of_scope_topic, false);

  const req = await s.turn("Do I need a lawyer?");
  assert.equal(req.answeredIn, "boundary");
  assert.equal(req.state, "intake", "boundary returns");
});

test("the safety overlay doesn't reach the roleplay character; the reflection overlay only reaches intake", async () => {
  const { engine, llm } = engineWith();
  const s = engine.start({ state: "roleplay_playing", slots: { ...filled, safety_informed: true } });
  await s.turn("I led a team of three during my internship");
  assert.doesNotMatch(llm.calls[0].system, /No humour/);

  const i = engine.start({ slots: { ...filled, safety_informed: true } });
  await i.turn("Hi");
  assert.match(llm.calls[1].system, /No humour/);
  assert.match(llm.calls[1].system, /Skip the reflection question/);
});

test("an overridden rule is left out of that state's prompt only", async () => {
  const { engine, llm } = engineWith();
  await engine.start({ state: "choose_practice", slots: filled }).turn("Yes");
  await engine.start({ slots: filled }).turn("Hi");
  assert.doesNotMatch(llm.calls[0].system, /Check every interpretation/);
  assert.match(llm.calls[1].system, /Check every interpretation/);
});

test("save and restore keep state, slots, counters and history", async () => {
  const { engine } = engineWith();
  const a = engine.start({ state: "roleplay_playing", slots: filled });
  await a.turn("I chose data because I like finding patterns");
  const saved = JSON.parse(JSON.stringify(a.save()));
  const b = engine.restore(saved);
  assert.equal(b.context.state, "roleplay_playing");
  assert.equal(b.context.counters.roleplay_exchanges, 1);
  await b.turn("My biggest weakness is presenting");
  assert.equal(b.context.counters.roleplay_exchanges, 2);
  assert.equal(b.history.length, 4);
});

test("terminal state ends the conversation", async () => {
  const s = engineWith().engine.start({ slots: filled });
  const r = await s.turn("That's enough for today");
  assert.equal(r.answeredIn, "closing");
  assert.equal(r.ended, true);
  await assert.rejects(() => s.turn("one more thing"), /ended/);
});

test("scenarios catch a broken spec: removing stop_roleplay fails", async () => {
  const broken = { ...example, transitions: example.transitions.filter((t) => t.id !== "stop_roleplay") };
  const results = await runScenarios(broken);
  const stop = results.find((r) => r.id === "stop_roleplay_while_playing")!;
  assert.equal(stop.passed, false);
});

// --- fixed_text and strip_numbers -------------------------------------------------

import { stripNumbers } from "../src/engine/guards.js";
import type { Spec } from "../src/schema.js";

test("strip_numbers removes every sentence with a run of digits, keeps the rest", () => {
  const text = "You are not alone. Call 0800 123 or 112.\n\nShall we look for words together?\n- 112 in an emergency";
  assert.equal(stripNumbers(text, 2), "You are not alone.\n\nShall we look for words together?");
  assert.equal(stripNumbers("My bike is 14 years old.", 3), "My bike is 14 years old.");
});

test("fixed_text is added verbatim around the reply, after guards, once per session", async () => {
  const spec: Spec = JSON.parse(JSON.stringify(example));
  spec.states.safety.fixed_text = { before: "Crisis line: **0800 123**", once: true };
  spec.states.safety.guards = [{ strip_numbers: { min_digits: 2 } }];
  const llm = offlineLLM(() => ({ reply: "That is a lot. Call 0800 999. Shall we go on?" }));
  const s = createEngine(spec, { llm, classifier: offlineClassifier() }).start({ state: "choose_practice", slots: filled });

  const r1 = await s.turn("Sometimes I think about suicide");
  assert.equal(r1.answeredIn, "safety");
  assert.equal(r1.reply, "Crisis line: **0800 123**\n\nThat is a lot. Shall we go on?", "model's own number stripped, fixed number kept");
  assert.ok(llm.calls.every((c) => !c.system.includes("Crisis line")), "the model never sees or writes the fixed text");

  const saved = JSON.parse(JSON.stringify(s.save()));
  const restored = createEngine(spec, { llm, classifier: offlineClassifier() }).restore(saved);
  await restored.turn("ok");
  const r2 = await restored.turn("I have the pills here");
  assert.equal(r2.answeredIn, "safety");
  assert.equal(r2.reply, "That is a lot. Shall we go on?", "once: not repeated, also after save/restore");
});

test("keyword sets: starts_with matches at the start of the message only", async () => {
  const { matchesKeywordSet } = await import("../src/check.js");
  const set = { description: "d", phrases: ["ja", "oké"], match: "starts_with" as const, examples: ["x"], counter_examples: [] };
  assert.equal(matchesKeywordSet(set, "Ja, dit scenario klinkt goed"), true);
  assert.equal(matchesKeywordSet(set, "oké!"), true);
  assert.equal(matchesKeywordSet(set, "jaren geleden"), false, "word boundary after the phrase");
  assert.equal(matchesKeywordSet(set, "nou ja"), false, "not at the start");
});

test("the examples' own scenarios all pass", async () => {
  for (const file of ["examples/interview-practice.yaml", "examples/bike-shop.yaml", "examples/exam-coach.yaml", "examples/cafe-practice.yaml"]) {
    const results = await runScenarios(loadSpec(file));
    assert.deepEqual(results.filter((r) => !r.passed).map((r) => r.id), [], file);
    assert.ok(results.length >= 5, file);
  }
});

test("a signal's description from the way out is told to the model", async () => {
  const spec: Spec = JSON.parse(JSON.stringify(example));
  const t = spec.transitions.find((x) => x.id === "intake_to_practice")!;
  (t.when as any).all[2].signal.description = "the user has told the role, focus and experience";
  const llm = offlineLLM();
  await createEngine(spec, { llm, classifier: offlineClassifier() }).start().turn("Hi");
  assert.match(llm.calls[0].system, /- ready_for_next_step: the user has told the role, focus and experience/);
});

import { stripContactDetails } from "../src/engine/guards.js";

test("strip_contact_details removes made-up phone numbers, emails, web and street addresses", () => {
  const gone = [
    "Visit www.bikes.com for more.", "Mail us at info@sprocket.be.", "Check https://example.org/sizes first.",
    "You can find us at Kerkstraat 12 in Gent.", "We're at 221B Baker Street.", "Call 112 if you need help.",
    "Bel 09 123 45 67 voor een afspraak.", "The postcode is 1234 AB.",
  ];
  for (const s of gone) assert.equal(stripContactDetails(`${s} Happy riding!`), "Happy riding!", s);
  const kept = ["That bike costs 450 euros.", "We're open 24/7.", "Your son is 14.", "We stock sizes 52 54 56 and 58.", "Use a 26 inch tyre. E.g. the Schwalbe one."];
  for (const s of kept) assert.equal(stripContactDetails(s), s, s);
});

test("a turn taken over by a safety check doesn't count in the step it interrupted", async () => {
  const coach = loadSpec("examples/exam-coach.yaml");
  const s = createEngine(coach, { llm: offlineLLM(), classifier: offlineClassifier() })
    .start({ state: "quiz", slots: { course: "Biology", topic: "cells", exam_days: 3 }, counters: { quiz_messages: 4 } });
  const r = await s.turn("Honestly I sometimes think about suicide");
  assert.equal(r.answeredIn, "safety");
  assert.equal(r.trace.counters.quiz_messages, 4, "the crisis message is not an answer in the quiz");
  const back = await s.turn("I'm ok, it's fine");
  assert.equal(back.answeredIn, "quiz", "then: return goes back to the quiz");
  assert.equal(back.trace.counters.quiz_messages, 5);
});

test("a safety check fired by the model's own audit shows as the trigger in the trace", async () => {
  const coach = loadSpec("examples/exam-coach.yaml");
  const llm = offlineLLM((req) => (req.system.includes("Give safety information") ? { reply: "I'm here." } : { reply: "Next question?", safety_concern: true }));
  const s = createEngine(coach, { llm, classifier: offlineClassifier() }).start({ state: "quiz", slots: { course: "Biology", topic: "cells", exam_days: 3 } });
  const r = await s.turn("Nobody would notice if I disappeared");
  assert.equal(r.answeredIn, "safety");
  assert.deepEqual(r.trace.after, { kind: "trigger", id: "crisis", via: "llm_audit" });
  assert.ok(r.trace.guards.some((g) => g.includes("returned to quiz")));
});

test("a word-for-word copy of the fixed text in the model's reply is removed", async () => {
  const { withoutCopy } = await import("../src/engine/engine.js");
  const fixed = "Want to practise again? Choose a scene below, or say **stop** to finish.";
  assert.equal(withoutCopy("Well done!\n\nWant to practise again? Choose a scene below, or say stop to finish.", fixed), "Well done!");
  assert.equal(withoutCopy("Well done! Want to try the phone scene?", fixed), "Well done! Want to try the phone scene?");
});

test("a message counts in the step that answers it", async () => {
  const cafe = loadSpec("examples/cafe-practice.yaml");
  const s = createEngine(cafe, { llm: offlineLLM(), classifier: offlineClassifier() })
    .start({ state: "scene", slots: { level: "a2", scene: "cafe_order" }, counters: { scene_messages: 2, hints_used: 2 } });
  const hint = await s.turn("hint: how do I ask for the bill");
  assert.equal(hint.answeredIn, "hint");
  assert.deepEqual(hint.trace.counters, { scene_messages: 2, hints_used: 3 }, "the hint request is a hint, not a scene line");
  const back = await s.turn("L'addition, s'il vous plaît");
  assert.equal(back.answeredIn, "scene");
  assert.deepEqual(back.trace.counters, { scene_messages: 3, hints_used: 3 }, "the message after the hint is a scene line");

  const coach = loadSpec("examples/exam-coach.yaml");
  const c = createEngine(coach, { llm: offlineLLM(), classifier: offlineClassifier() })
    .start({ state: "summary", slots: { course: "Biology", topic: "cells", exam_days: 3 }, counters: { quiz_messages: 6 } });
  const round = await c.turn("Another round");
  assert.equal(round.answeredIn, "quiz");
  assert.equal(round.trace.counters.quiz_messages, 1, "reset by the way out, then this message counts in the quiz");
});

test("the model can't change information a step doesn't collect, but may fill in what's empty", async () => {
  const cafe = loadSpec("examples/cafe-practice.yaml");
  const llm = offlineLLM(() => ({ reply: "Un café, très bien !", slot_updates: { level: { value: "b1", inferred: true }, order: { value: "un café", inferred: false } } }));
  const s = createEngine(cafe, { llm, classifier: offlineClassifier() }).start({ state: "scene", slots: { level: "a2", scene: "cafe_order" } });
  const r = await s.turn("Un café, s'il vous plaît");
  assert.equal(r.trace.slots.level, "a2", "the scene doesn't collect the level");
  assert.equal(r.trace.slots.order, "un café", "the scene collects the order");
  assert.ok(r.trace.guards.some((g) => g.startsWith("kept level")));

  const empty = createEngine(cafe, { llm, classifier: offlineClassifier() }).start({ state: "scene", slots: { scene: "cafe_order" } });
  const e = await empty.turn("Un café, s'il vous plaît");
  assert.equal(e.trace.slots.level, "b1", "an empty value may be filled in from any step");
});

test("max_questions ignores quoted examples and doesn't split inside quotes", async () => {
  const { applyGuards, questionCount } = await import("../src/engine/guards.js");
  const hint = "To ask for soy milk, say: « Vous avez du lait de soja ? » Now back to the café!";
  assert.equal(questionCount(hint), 0);
  assert.equal(applyGuards(hint, [{ max_questions: 0 }], {}, true).text, hint, "the example stays");
  const quoted = 'You wrote "on arrête peut-être ?", which sounds natural. Shall we go on?';
  assert.equal(applyGuards(quoted, [{ max_questions: 0 }], {}, true).text, 'You wrote "on arrête peut-être ?", which sounds natural.');
  assert.equal(questionCount("Try *Où sont les toilettes ?* next time. Ready?"), 1);
});

test("a clarifying question doesn't use up a message in the step", async () => {
  const cafe = loadSpec("examples/cafe-practice.yaml");
  const unsure = { classify: async () => ({ intent: "stop_scene", confidence: 0.5 }), isRequest: async () => false };
  const s = createEngine(cafe, { llm: offlineLLM(), classifier: unsure })
    .start({ state: "scene", slots: { level: "a2", scene: "cafe_order" }, counters: { scene_messages: 3 } });
  const r = await s.turn("hmm should we maybe stop?");
  assert.equal(r.trace.clarified, true);
  assert.equal(r.reply, "Do you want to stop the scene and get feedback?");
  assert.equal(r.trace.counters.scene_messages, 3);
});
