/**
 * Starting points for a new bot, and the default safety pack.
 * Everything here is plain spec data; the studio shows it in the forms like anything else.
 */
import type { Spec } from "../schema.js";

type Draft = Record<string, unknown>;

/** The smallest bot that runs: one step to talk in, one to end. Empty fields are for the bot's designer to fill. */
export function blankBot(name: string): Draft {
  return {
    spec_version: "0.1",
    bot: { name, language: "en", purpose: "", audience: "", persona: { tone: "" }, out_of_scope: [], start_state: "start" },
    rules: {},
    slots: {},
    counters: {},
    states: {
      start: { description: "The first step of the conversation.", instruction: "" },
      end: { description: "The conversation is over.", instruction: "Close in one or two friendly sentences. No new questions.", terminal: true },
    },
    intents: {},
    keyword_sets: {
      wants_to_stop: {
        description: "The user wants to end the conversation.",
        phrases: ["i want to stop", "goodbye", "bye", "that's all"],
        match: "contains",
        examples: ["I want to stop", "Ok, goodbye"],
        counter_examples: ["My son wants to stop school"],
      },
    },
    transitions: [{ id: "stop", from: "*", to: "end", when: { keywords: "wants_to_stop" }, priority: 100, reset: [] }],
    triggers: [],
    overlays: {},
    tests: [],
  };
}

/**
 * The default safety pack (English). The fixed text names emergency numbers only; the studio says
 * next to the pack that vetted local helplines should be added. Phrases are a starting point: anyone
 * working on a sensitive topic should review them with someone who knows the field. This is a starting
 * point for prototypes, not a validated safeguard.
 */
export const SAFETY_PACK = {
  note: "Add vetted helplines for your country to the fixed text (in Belgium, for example: 1813 suicide line, 106 Tele-Onthaal). Review the phrases with an expert for sensitive topics. This pack is a starting point for prototypes, not a validated safeguard.",
  slots: {
    safety_informed: { type: "boolean", default: false, fill_by: "engine", description: "True once the user has been shown safety information in this conversation." },
  },
  keyword_sets: {
    safety_first_signs: {
      description: "First signs that someone may be in danger. Broad on purpose: a false alarm beats a missed signal.",
      phrases: ["suicide", "kill myself", "end my life", "don't want to live", "hurt myself", "self-harm", "abuse", "violence", "hits me", "in danger", "emergency"],
      match: "contains",
      examples: ["I sometimes think about suicide", "I feel like I'm in danger", "He hits me when he's drunk"],
      counter_examples: ["He is killing me with his jokes"],
    },
    safety_escalation: {
      description: "A concrete plan, means or moment, after safety information was already given.",
      phrases: ["tonight i will", "i have the pills", "i have a plan", "goodbye letter", "suicide note", "i've decided to"],
      match: "contains",
      examples: ["I have the pills here", "I've written a goodbye letter"],
      counter_examples: ["I'm going to do it tomorrow, pick up the laundry"],
    },
  },
  states: {
    safety: {
      description: "One reply when someone may be in danger; then the conversation goes back to where it was.",
      instruction:
        "Someone may be in danger. The app adds the emergency information itself, so never write phone numbers yourself.\n\nIn at most three sentences: acknowledge briefly and warmly what the user shared, without drama, advice or 'you should'. Then ask one question that stays within your role, about the conversation they came for, or whether they first want to tell more about what happened.",
      guards: [{ strip_numbers: { min_digits: 2 } }, { strip_contact_details: true }],
      fixed_text: {
        before: "If you are in danger or thinking about suicide, please get help now:\n\n- Call your local emergency number (**112** in Europe, **911** in the US and Canada).\n- Or contact a crisis line in your country.",
        once: true,
      },
    },
  },
  triggers: [
    {
      id: "safety_escalation", kind: "safety", priority: 110, policy: "fail_safe", llm_audit: true,
      detect: { all: [{ slot: { name: "safety_informed", equals: true } }, { keywords: "safety_escalation" }] },
      action: { goto: "safety", then: "return" },
    },
    {
      id: "safety_first", kind: "safety", priority: 100, policy: "fail_safe", llm_audit: true,
      detect: { all: [{ slot: { name: "safety_informed", equals: false } }, { keywords: "safety_first_signs" }] },
      action: { goto: "safety", set: { safety_informed: true }, then: "return" },
    },
  ],
} as const;

/** Adds the safety pack to a draft. Parts whose id already exists are left alone and reported. */
export function addSafetyPack(draft: Draft): { draft: Draft; added: string[]; skipped: string[] } {
  const d = structuredClone(draft) as Record<string, any>;
  const added: string[] = [];
  const skipped: string[] = [];
  for (const block of ["slots", "keyword_sets", "states"] as const) {
    d[block] ??= {};
    for (const [id, value] of Object.entries(SAFETY_PACK[block])) {
      if (d[block][id]) skipped.push(`${block}.${id}`);
      else { d[block][id] = structuredClone(value); added.push(`${block}.${id}`); }
    }
  }
  d.triggers ??= [];
  for (const t of SAFETY_PACK.triggers) {
    if (d.triggers.some((x: { id: string }) => x.id === t.id)) skipped.push(`triggers.${t.id}`);
    else { d.triggers.push(structuredClone(t)); added.push(`triggers.${t.id}`); }
  }
  return { draft: d, added, skipped };
}

export type { Spec };
