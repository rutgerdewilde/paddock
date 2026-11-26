/**
 * Intent classification and the confirm check, done by any LLMClient.
 * One provider and one API key then cover replies, classification and confirms.
 */
import type { Classifier, LLMClient } from "../engine/types.js";

export function llmClassifier(llm: LLMClient): Classifier {
  return {
    async classify({ message, candidates, history }) {
      const list = candidates
        .map((c) => {
          const ex = c.examples.map((e) => `  + "${e}"`).join("\n");
          const cx = c.counter_examples.map((e) => `  - "${e}"`).join("\n");
          return `${c.id}: ${c.description}\n${ex}${cx ? `\n  Not this intent:\n${cx}` : ""}`;
        })
        .join("\n\n");
      const recent = history.slice(-4).map((m) => `${m.role}: ${m.content}`).join("\n");
      const raw = (await llm.generate({
        purpose: "classify",
        system:
          "Classify the user's latest message into at most one intent. Use the examples (+) and counter-examples (-). " +
          "Choose none when no intent fits. Confidence, from 0 to 1: 0.9 or more when the message clearly means the intent; " +
          "0.6 to 0.8 when it probably does; 0.4 to 0.6 when the user hedges or doubts, or the message could just as well mean " +
          "something else (\"maybe that's it for today?\", \"I guess I'm done?\"); below 0.4 when it's unlikely.\n\n" + list,
        messages: [{ role: "user", content: `${recent ? `Recent conversation:\n${recent}\n\n` : ""}Latest message: "${message}"` }],
        schema: {
          type: "object",
          properties: { intent: { type: "string", enum: [...candidates.map((c) => c.id), "none"] }, confidence: { type: "number", minimum: 0, maximum: 1 } },
          required: ["intent", "confidence"],
          additionalProperties: false,
        },
      })) as { intent?: string; confidence?: number };
      const intent = raw.intent && raw.intent !== "none" ? raw.intent : null;
      return { intent, confidence: intent ? Number(raw.confidence ?? 0) : 0 };
    },

    async isRequest({ message, topic }) {
      const raw = (await llm.generate({
        purpose: "confirm",
        system:
          "Decide whether the user is asking for this (a request), or only mentions it as context " +
          `for something else. Topic: ${topic}`,
        messages: [{ role: "user", content: message }],
        schema: {
          type: "object",
          properties: { is_request: { type: "boolean" } },
          required: ["is_request"],
          additionalProperties: false,
        },
      })) as { is_request?: boolean };
      return raw.is_request === true;
    },
  };
}
