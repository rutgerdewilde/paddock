/**
 * Offline adapters: no network, no API key, fully deterministic.
 * Used by the scenario runner and for dry runs without a model. The classifier
 * compares the message with each intent's examples by word overlap, so the
 * quality of the examples you write directly shows.
 */
import type { Classifier, IntentCandidate, LLMClient, LLMRequest } from "../engine/types.js";

const STOPWORDS = new Set(
  ("a an the i i'd i'm i've me my mine you your he him his she her it its we us our they them their " +
    "to of in on at for with about and or but so is am are was were be been do does did " +
    "this that these those there here want wanna would like could can will just please some").split(" "),
);

export const tokens = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/[‘’]/g, "'")
      .replace(/[^\p{L}\p{N}'\s]/gu, " ")
      .split(/\s+/)
      .filter((w) => w && !STOPWORDS.has(w)),
  );

/** Half "how much of the example is in the message", half Jaccard overlap. 1 = same words. */
export function similarity(message: string, example: string): number {
  const m = tokens(message);
  const e = tokens(example);
  if (!m.size || !e.size) return 0;
  let shared = 0;
  for (const w of e) if (m.has(w)) shared++;
  const containment = shared / e.size;
  const jaccard = shared / (m.size + e.size - shared);
  return 0.5 * containment + 0.5 * jaccard;
}

export function scoreIntent(message: string, c: IntentCandidate): number {
  const pos = Math.max(0, ...c.examples.map((e) => similarity(message, e)));
  const neg = Math.max(0, ...c.counter_examples.map((e) => similarity(message, e)));
  // A message closer to a counter-example than to any example is not this intent.
  return neg >= pos ? 0 : pos;
}

const REQUEST = /^(which|what should|what can|should i|should we|can you|could you|give me|tell me|recommend|advise|how do i|how should i)\b/i;

export function offlineClassifier(): Classifier {
  return {
    async classify({ message, candidates }) {
      let best: { intent: string | null; confidence: number } = { intent: null, confidence: 0 };
      for (const c of candidates) {
        const s = scoreIntent(message, c);
        if (s > best.confidence) best = { intent: c.id, confidence: s };
      }
      return best;
    },
    async isRequest({ message }) {
      const m = message.trim();
      return m.endsWith("?") || REQUEST.test(m);
    },
  };
}

/** Builds a minimal valid response for any reply schema. */
export function placeholderResponse(req: LLMRequest): Record<string, unknown> {
  const props = (req.schema.properties ?? {}) as Record<string, any>;
  const step = /## Current step: (.*)/.exec(req.system)?.[1] ?? "reply";
  const out: Record<string, unknown> = { reply: `(offline) ${step}` };
  if (props.checklist) out.checklist = Object.fromEntries(Object.keys(props.checklist.properties).map((k) => [k, true]));
  if (props.checklist_confidence) out.checklist_confidence = 1;
  if (props.safety_concern) out.safety_concern = false;
  return out;
}

/**
 * An LLM that answers from a script. `respond` may return a full or partial
 * response; partial ones are merged over a valid placeholder.
 */
export function offlineLLM(respond?: (req: LLMRequest, call: number) => Record<string, unknown> | undefined): LLMClient & { calls: LLMRequest[] } {
  const calls: LLMRequest[] = [];
  return {
    calls,
    async generate(req) {
      calls.push(req);
      const scripted = respond?.(req, calls.length);
      return { ...placeholderResponse(req), ...(scripted ?? {}) };
    },
  };
}
