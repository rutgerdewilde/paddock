/** Conversations in the studio: fixed text apart, going back, a failing model, the message cap. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { offlineClassifier, offlineLLM } from "../src/adapters/offline.js";
import { playground, providerFromEnv, type Model } from "../src/studio/playground.js";
import { SpecSchema, type Spec } from "../src/schema.js";
import type { LLMClient } from "../src/engine/types.js";

const spec: Spec = SpecSchema.parse({
  spec_version: "0.1",
  bot: { name: "Mini", purpose: "Test", audience: "Testers", persona: { tone: "plain" }, start_state: "intake" },
  keyword_sets: { help: { description: "Needs help", phrases: ["help"], examples: ["help"] } },
  states: {
    intake: { description: "Start", instruction: "Ask.", suggestions: ["I need help"] },
    safety: { description: "Safety", instruction: "Be kind.", fixed_text: { after: "Call 112.", once: true } },
  },
  transitions: [{ id: "intake_to_safety", from: "intake", to: "safety", when: { keywords: "help" }, priority: 10, reset: [] }],
});
const offline = (llm: LLMClient = offlineLLM()): Model => ({ provider: "offline", label: "offline", llm, classifier: offlineClassifier() });

test("fixed text comes back apart from the reply, once", async () => {
  const p = playground(() => offline());
  const c = p.start("mini", spec);
  assert.deepEqual(c.suggestions, ["I need help"]);
  const r = await p.send(c.id, "help");
  assert.equal(r.answeredIn, "safety");
  assert.deepEqual(r.fixed, { state: "safety", before: undefined, after: "Call 112.", once: true });
  assert.match(r.reply, /Call 112\.$/);
  const r2 = await p.send(c.id, "thanks");
  assert.equal(r2.fixed, undefined);
});

test("going back restores the conversation, including fixed text not shown yet", async () => {
  const p = playground(() => offline());
  const c = p.start("mini", spec);
  await p.send(c.id, "hello");
  await p.send(c.id, "help");
  const back = p.rewind(c.id, 2);
  assert.deepEqual(back, { turn: 1, state: "intake", suggestions: ["I need help"] });
  const again = await p.send(c.id, "help");
  assert.equal(again.turn, 2);
  assert.ok(again.fixed, "fixed text shows again after going back to before it");
});

test("a failing model leaves the conversation as it was", async () => {
  let fail = true;
  const base = offlineLLM();
  const llm: LLMClient = { generate: async (req) => { if (fail) throw new Error("proxy down"); return base.generate(req); } };
  const p = playground(() => offline(llm));
  const c = p.start("mini", spec);
  await assert.rejects(p.send(c.id, "hello"), /didn't answer: proxy down/);
  fail = false;
  const r = await p.send(c.id, "hello");
  assert.equal(r.turn, 1);
});

test("a conversation stops at the message cap", async () => {
  process.env.SHELL_MAX_TURNS = "2";
  const p = playground(() => offline());
  delete process.env.SHELL_MAX_TURNS;
  const c = p.start("mini", spec);
  await p.send(c.id, "a");
  await p.send(c.id, "b");
  await assert.rejects(p.send(c.id, "c"), /limit of 2 messages/);
});

test("the model: a proxy URL wins over an Anthropic key that happens to be in the shell", () => {
  assert.equal(providerFromEnv({ ANTHROPIC_API_KEY: "k", SHELL_BASE_URL: "https://proxy", SHELL_MODEL: "gpt-x" }), "openai");
  assert.equal(providerFromEnv({ ANTHROPIC_API_KEY: "k", SHELL_MODEL: "claude-x" }), "anthropic");
  assert.equal(providerFromEnv({ SHELL_MODEL: "gpt-x" }), "openai");
  assert.equal(providerFromEnv({}), "offline");
  assert.equal(providerFromEnv({ SHELL_PROVIDER: "anthropic", SHELL_BASE_URL: "https://proxy" }), "anthropic");
});

test("an opening message comes with the start, is part of what the model sees, and survives going back", async () => {
  const withOpening = SpecSchema.parse({ ...spec, bot: { ...spec.bot, opening: "Hi! What brings you here?" } });
  const llm = offlineLLM();
  const p = playground(() => offline(llm));
  const c = p.start("mini", withOpening);
  assert.equal(c.opening, "Hi! What brings you here?");
  await p.send(c.id, "hello");
  const last = llm.calls.filter((r) => r.purpose === "reply").at(-1)!;
  assert.deepEqual(last.messages.slice(0, 2), [{ role: "assistant", content: "Hi! What brings you here?" }, { role: "user", content: "hello" }]);
  p.rewind(c.id, 1);
  await p.send(c.id, "hi again");
  const again = llm.calls.filter((r) => r.purpose === "reply").at(-1)!;
  assert.equal(again.messages[0].content, "Hi! What brings you here?");
  assert.equal(p.start("mini", spec).opening, null);
});

test("Claude gets a stand-in user turn before a bot-first conversation", async () => {
  const { userFirst } = await import("../src/adapters/anthropic.js");
  assert.deepEqual(userFirst([{ role: "assistant", content: "Hi" }, { role: "user", content: "hey" }]).map((m) => m.role), ["user", "assistant", "user"]);
  assert.deepEqual(userFirst([{ role: "user", content: "hey" }]), [{ role: "user", content: "hey" }]);
});

test("a value the model chooses while replying moves the conversation on right after that reply", async () => {
  const goals = SpecSchema.parse({
    spec_version: "0.1",
    bot: { name: "Shop", purpose: "Test", audience: "Testers", persona: { tone: "plain" }, start_state: "intake" },
    slots: { goal: { type: "enum", values: ["buy_a_bike", "problem_with_bike"], description: "What they want" } },
    states: {
      intake: { description: "Start", instruction: "Ask.", collects: ["goal"] },
      repair: { description: "Repair", instruction: "Ask about the bike." },
      advice: { description: "Advice", instruction: "Advise." },
    },
    transitions: [
      { id: "intake_to_repair", from: "intake", to: "repair", when: { slot: { name: "goal", equals: "problem_with_bike" } }, priority: 30, reset: [] },
      { id: "intake_to_advice", from: "intake", to: "advice", when: { slots_filled: ["goal"] }, priority: 20, reset: [] },
    ],
  });
  const llm = offlineLLM((req) => (req.purpose === "reply" ? { slot_updates: { goal: { value: "problem_with_bike", inferred: false } } } : undefined));
  const p = playground(() => offline(llm));
  const c = p.start("shop", goals);
  const r = await p.send(c.id, "my brakes squeak");
  assert.equal(r.answeredIn, "intake");
  assert.deepEqual(r.trace.after, { kind: "transition", id: "intake_to_repair" });
  assert.equal(r.state, "repair");
});

test("the safety audit asks about people in danger, not about unsafe things", async () => {
  const { SAFETY_AUDIT } = await import("../src/engine/prompt.js");
  const audited = SpecSchema.parse({
    ...spec,
    keyword_sets: { ...spec.keyword_sets, danger: { description: "Danger", phrases: ["suicide"], examples: ["suicide"] } },
    triggers: [{ id: "safety_first", kind: "safety", detect: { keywords: "danger" }, policy: "fail_safe", llm_audit: true, action: { goto: "safety", then: "return" }, priority: 100 }],
  });
  const llm = offlineLLM();
  const p = playground(() => offline(llm));
  const c = p.start("mini", audited);
  await p.send(c.id, "my gears don't shift");
  const req = llm.calls.find((r) => r.purpose === "reply")!;
  assert.ok(req.system.includes(SAFETY_AUDIT));
  assert.match(SAFETY_AUDIT, /a person is in danger/);
  assert.match(SAFETY_AUDIT, /faulty brake/);
  assert.equal((req.schema.properties as Record<string, { description?: string }>).safety_concern.description, SAFETY_AUDIT);
});
