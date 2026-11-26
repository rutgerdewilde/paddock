/**
 * Adapter for APIs in OpenAI's formats: OpenAI itself, Azure OpenAI, Mistral,
 * Groq, Together, OpenRouter, local servers such as Ollama or LM Studio, and
 * proxies in front of any of them.
 *
 * Two request formats (`api`):
 * - "chat" (default): POST <baseUrl>/chat/completions, JSON via response_format.
 * - "responses": POST <baseUrl>/responses, OpenAI's Responses API, JSON via text.format.
 *   Sent with store: false, so OpenAI doesn't keep the conversation.
 * If a "chat" request is answered with OpenAI's "this parameter has moved to text.format"
 * error (a proxy forwarding to the Responses API), the adapter switches to "responses"
 * on the same URL and remembers that for the rest of the session.
 *
 * Two JSON modes (`jsonMode`):
 * - "json_schema" (default): the response schema is sent with the request. strict is
 *   off, because the engine's schema has optional fields.
 * - "json_object": for servers without schema support. The schema goes into the
 *   system prompt and the server is only asked for valid JSON.
 *
 * Whatever comes back is validated by the engine; anything outside the
 * contract is dropped and traced.
 */
import type { LLMClient, LLMRequest } from "../engine/types.js";

export type ApiFormat = "chat" | "responses";

export interface OpenAICompatibleOptions {
  /** e.g. https://api.openai.com/v1, https://api.mistral.ai/v1, http://localhost:11434/v1, or a proxy. */
  baseUrl: string;
  /** Not needed for most local servers or for a proxy that adds the key itself. */
  apiKey?: string;
  /** Model for replies. */
  model: string;
  /** Model for intent classification and confirm checks. Defaults to `model`. */
  classifierModel?: string;
  /** Request format. Default "chat"; switches to "responses" automatically when the server asks for it. */
  api?: ApiFormat;
  /**
   * Path appended to baseUrl. Default "/chat/completions" for chat, "/responses" for responses.
   * Use "" to post to baseUrl exactly (a proxy that routes everything itself).
   */
  path?: string;
  jsonMode?: "json_schema" | "json_object";
  maxTokens?: number;
  temperature?: number;
  /** Extra headers, e.g. for Azure (`api-key`) or OpenRouter. */
  headers?: Record<string, string>;
}

/** Pulls a JSON object out of a reply, tolerating ```json fences or text around it. */
export function extractJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error(`model did not return JSON: ${text.slice(0, 200)}`);
  }
}

/** OpenAI's error when chat-completions parameters reach the Responses API. */
const RESPONSES_HINT = /Responses API|text\.format/;

const DEFAULT_PATH: Record<ApiFormat, string> = { chat: "/chat/completions", responses: "/responses" };

type ResponsesBody = {
  output_text?: string;
  output?: { type?: string; content?: { type?: string; text?: string; refusal?: string }[] }[];
};

/** Text of a Responses API result: output_text if present, else the message parts joined. */
export function responsesText(data: ResponsesBody): string {
  if (typeof data.output_text === "string" && data.output_text) return data.output_text;
  const parts = (data.output ?? []).filter((o) => o.type === "message").flatMap((o) => o.content ?? []);
  const refusal = parts.find((p) => p.type === "refusal");
  if (refusal) throw new Error(`model refused: ${refusal.refusal ?? ""}`);
  const text = parts.filter((p) => p.type === "output_text").map((p) => p.text ?? "").join("");
  if (!text) throw new Error("model returned no text");
  return text;
}

export function openAICompatibleLLM(opts: OpenAICompatibleOptions): LLMClient & { readonly api: ApiFormat } {
  const baseUrl = opts.baseUrl.replace(/\/+$/, "");
  const mode = opts.jsonMode ?? "json_schema";
  let api: ApiFormat = opts.api ?? "chat";
  // An explicit path stays fixed; after an automatic switch the URL that reached the server is kept.
  let url = baseUrl + (opts.path ?? DEFAULT_PATH[api]);

  function buildBody(req: LLMRequest, format: ApiFormat): Record<string, unknown> {
    const model = req.purpose === "reply" ? opts.model : (opts.classifierModel ?? opts.model);
    const system =
      mode === "json_object"
        ? `${req.system}\n\nRespond with one JSON object only, matching this JSON Schema:\n${JSON.stringify(req.schema)}`
        : req.system;
    const body: Record<string, unknown> =
      format === "chat"
        ? {
            model,
            messages: [{ role: "system", content: system }, ...req.messages],
            response_format:
              mode === "json_object"
                ? { type: "json_object" }
                : { type: "json_schema", json_schema: { name: "respond", schema: req.schema, strict: false } },
            ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
          }
        : {
            model,
            instructions: system,
            input: req.messages.length ? req.messages : [{ role: "user", content: "(start)" }],
            text: {
              format: mode === "json_object" ? { type: "json_object" } : { type: "json_schema", name: "respond", schema: req.schema, strict: false },
            },
            store: false,
            ...(opts.maxTokens ? { max_output_tokens: opts.maxTokens } : {}),
          };
    if (opts.temperature !== undefined) body.temperature = opts.temperature;
    return body;
  }

  async function post(body: Record<string, unknown>) {
    return fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}),
        ...(opts.headers ?? {}),
      },
      body: JSON.stringify(body),
    });
  }

  return {
    get api() {
      return api;
    },
    async generate(req: LLMRequest) {
      let res = await post(buildBody(req, api));
      if (!res.ok) {
        const text = await res.text();
        if (api === "chat" && res.status === 400 && RESPONSES_HINT.test(text)) {
          api = "responses";
          res = await post(buildBody(req, api));
          if (!res.ok) throw new Error(`${url} (Responses API) ${res.status}: ${await res.text()}`);
        } else {
          throw new Error(`${url} ${res.status}: ${text}`);
        }
      }

      if (api === "responses") return extractJson(responsesText((await res.json()) as ResponsesBody));

      const data = (await res.json()) as { choices?: { message?: { content?: string | null; refusal?: string | null } }[] };
      const message = data.choices?.[0]?.message;
      if (message?.refusal) throw new Error(`model refused: ${message.refusal}`);
      if (!message?.content) throw new Error("model returned no content");
      return extractJson(message.content);
    },
  };
}

/**
 * Builds the adapter from environment variables:
 *   SHELL_BASE_URL (default https://api.openai.com/v1)
 *   SHELL_API_KEY or OPENAI_API_KEY (optional)
 *   SHELL_MODEL (required), SHELL_CLASSIFIER_MODEL (optional)
 *   SHELL_API = chat | responses (optional; chat switches to responses automatically when needed)
 *   SHELL_PATH (optional; "" posts to SHELL_BASE_URL exactly)
 *   SHELL_JSON_MODE = json_schema | json_object
 */
export function openAICompatibleFromEnv(env: NodeJS.ProcessEnv = process.env) {
  const model = env.SHELL_MODEL;
  if (!model) throw new Error("set SHELL_MODEL to the model name your provider uses");
  const jsonMode = env.SHELL_JSON_MODE || undefined;
  if (jsonMode && jsonMode !== "json_schema" && jsonMode !== "json_object") throw new Error("SHELL_JSON_MODE must be json_schema or json_object");
  const api = env.SHELL_API || undefined;
  if (api && api !== "chat" && api !== "responses") throw new Error("SHELL_API must be chat or responses");
  return openAICompatibleLLM({
    baseUrl: env.SHELL_BASE_URL || "https://api.openai.com/v1",
    apiKey: env.SHELL_API_KEY || env.OPENAI_API_KEY || undefined,
    model,
    classifierModel: env.SHELL_CLASSIFIER_MODEL || undefined,
    api: api as ApiFormat | undefined,
    path: env.SHELL_PATH,
    jsonMode: jsonMode as "json_schema" | "json_object" | undefined,
  });
}
