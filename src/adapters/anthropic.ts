/**
 * Claude API adapter. Structured output via a forced tool call: the response
 * schema becomes the tool's input_schema, so the reply is always JSON.
 */
import type { LLMClient, LLMRequest } from "../engine/types.js";

export interface AnthropicOptions {
  apiKey?: string;
  /** Model for replies. */
  model?: string;
  /** Cheaper, faster model for classify and confirm calls. */
  classifierModel?: string;
  maxTokens?: number;
  baseUrl?: string;
}

export function anthropicLLM(opts: AnthropicOptions = {}): LLMClient {
  const apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
  const model = opts.model ?? process.env.SHELL_MODEL ?? "claude-sonnet-5-5";
  const classifierModel = opts.classifierModel ?? process.env.SHELL_CLASSIFIER_MODEL ?? "claude-haiku-5-5";
  const baseUrl = opts.baseUrl ?? "https://api.anthropic.com";

  return {
    async generate(req: LLMRequest) {
      const res = await fetch(`${baseUrl}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model: req.purpose === "reply" ? model : classifierModel,
          max_tokens: opts.maxTokens ?? 1024,
          system: req.system,
          messages: userFirst(req.messages),
          tools: [{ name: "respond", description: "Give your response in this format.", input_schema: req.schema }],
          tool_choice: { type: "tool", name: "respond" },
        }),
      });
      if (!res.ok) throw new Error(`Claude API ${res.status}: ${await res.text()}`);
      const body = (await res.json()) as { content: { type: string; input?: unknown }[] };
      const call = body.content.find((c) => c.type === "tool_use");
      if (!call) throw new Error("Claude API returned no tool call");
      return call.input;
    },
  };
}

/**
 * The Claude API wants a conversation to start with the user. A bot's fixed opening message puts the
 * bot first, so a short stand-in user turn goes before it.
 */
export function userFirst(messages: LLMRequest["messages"]): LLMRequest["messages"] {
  if (!messages.length) return [{ role: "user", content: "(start)" }];
  return messages[0].role === "user" ? messages : [{ role: "user", content: "(The conversation starts.)" }, ...messages];
}

// The classifier works with any LLMClient; kept importable from here for convenience.
export { llmClassifier } from "./llm-classifier.js";
