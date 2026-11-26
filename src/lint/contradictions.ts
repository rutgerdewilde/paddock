/**
 * LLM-assisted lint: instructions that can't all be followed in the same step (T3), and
 * overlay text about things a step doesn't have (R5). One model call per step.
 *
 * These are judgement calls, so they are warnings, never errors, and each one quotes the
 * two passages so a person can decide.
 */
import type { Spec } from "../schema.js";
import type { LLMClient } from "../engine/types.js";
import { activeRules } from "../engine/prompt.js";
import type { LintIssue } from "./lint.js";

const SCHEMA = {
  type: "object",
  properties: {
    conflicts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          first: { type: "string", description: "Source id of the first passage, e.g. rule:verify, instruction, overlay:calm" },
          first_quote: { type: "string" },
          second: { type: "string" },
          second_quote: { type: "string" },
          explanation: { type: "string", description: "One sentence: why both can't be followed in the same reply." },
        },
        required: ["first", "first_quote", "second", "second_quote", "explanation"],
        additionalProperties: false,
      },
    },
    irrelevant: {
      type: "array",
      items: {
        type: "object",
        properties: {
          overlay: { type: "string" },
          quote: { type: "string" },
          explanation: { type: "string" },
        },
        required: ["overlay", "quote", "explanation"],
        additionalProperties: false,
      },
    },
  },
  required: ["conflicts", "irrelevant"],
  additionalProperties: false,
};

const SYSTEM = `You review the instructions of one step of a chatbot. They are given as labelled passages.

Report a conflict only when two passages cannot both be followed in the same reply (one requires what the other forbids). Different emphasis, overlap or repetition is not a conflict. A passage that explicitly makes an exception for the other is not a conflict.

Report an overlay as irrelevant when it refers to something this step doesn't do or have (a question, phase or field that only exists in another step).

Quote the exact words. Return empty lists when there is nothing to report.`;

export function contradictionCheck(llm: LLMClient) {
  return async (spec: Spec): Promise<LintIssue[]> => {
    const issues: LintIssue[] = [];
    for (const [id, state] of Object.entries(spec.states)) {
      const passages = [
        ...activeRules(spec, id).map(([rid, r]) => `[rule:${rid}]\n${r.text}`),
        `[instruction]\n${state.instruction}`,
        ...Object.entries(spec.overlays)
          .filter(([, o]) => o.applies_to.includes(id))
          .map(([oid, o]) => `[overlay:${oid}] (only active when its condition holds)\n${o.instruction}`),
      ];
      const raw = (await llm.generate({
        purpose: "classify",
        system: SYSTEM,
        messages: [{ role: "user", content: `Step "${id}": ${state.description}\n\n${passages.join("\n\n")}` }],
        schema: SCHEMA,
      })) as { conflicts?: { first: string; first_quote: string; second: string; second_quote: string; explanation: string }[]; irrelevant?: { overlay: string; quote: string; explanation: string }[] };

      for (const c of raw.conflicts ?? []) {
        const rule = [c.first, c.second].find((s) => s.startsWith("rule:"))?.slice(5);
        issues.push({
          rule: "contradiction",
          severity: "warning",
          where: `states.${id}`,
          message: `In "${id}", ${c.first} and ${c.second} contradict each other: ${c.explanation}`,
          why: "The model gets both instructions in the same prompt and has to guess which one wins.",
          fix: rule && spec.rules[rule]?.overridable
            ? `If the step should win, add override_rules: [{ rule: ${rule}, reason: ... }] to "${id}". Otherwise change one of the two texts.`
            : "Change one of the two texts so they agree.",
          examples: [c.first_quote, c.second_quote],
        });
      }
      for (const r of raw.irrelevant ?? []) {
        issues.push({
          rule: "overlay-irrelevant",
          severity: "warning",
          where: `overlays.${r.overlay.replace(/^overlay:/, "")}`,
          message: `In "${id}", the overlay refers to something this step doesn't have: ${r.explanation}`,
          why: "The model gets instructions about a question or phase that doesn't exist here.",
          fix: `Remove "${id}" from the overlay's applies_to, or split the overlay.`,
          examples: [r.quote],
        });
      }
    }
    return issues;
  };
}
