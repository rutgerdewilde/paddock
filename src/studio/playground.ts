/**
 * Chatting with a bot from the studio: one engine session per conversation, kept in memory.
 *
 * The model is chosen from .env (or the shell):
 *   SHELL_PROVIDER=anthropic | openai | offline   (optional, always wins)
 *   otherwise: an OpenAI-compatible API (a proxy) when SHELL_BASE_URL is set, Claude when
 *   ANTHROPIC_API_KEY is set, an OpenAI-compatible API when SHELL_MODEL is set, else offline mode.
 *   A base URL wins over an Anthropic key because it's the more specific choice: the key may be
 *   in the shell for something else.
 *
 * Conversations disappear when the server restarts. A conversation is capped at SHELL_MAX_TURNS
 * user messages (default 100) so a shared chat link can't run up the model bill.
 */
import { randomUUID } from "node:crypto";
import { anthropicLLM } from "../adapters/anthropic.js";
import { llmClassifier } from "../adapters/llm-classifier.js";
import { offlineClassifier, offlineLLM } from "../adapters/offline.js";
import { openAICompatibleFromEnv } from "../adapters/openai-compatible.js";
import { createEngine, type SavedSession, type Session, type TurnResult } from "../engine/engine.js";
import type { Classifier, LLMClient } from "../engine/types.js";
import type { Spec } from "../schema.js";

export type Provider = "anthropic" | "openai" | "offline";

export interface Model {
  provider: Provider;
  /** Shown in the chat screen, so testers know whether replies are real. */
  label: string;
  llm: LLMClient;
  classifier: Classifier;
}

export function providerFromEnv(env: Record<string, string | undefined> = process.env): Provider {
  if (env.SHELL_PROVIDER) return env.SHELL_PROVIDER as Provider;
  if (env.SHELL_BASE_URL) return "openai";
  if (env.ANTHROPIC_API_KEY) return "anthropic";
  return env.SHELL_MODEL ? "openai" : "offline";
}

export function modelFromEnv(env = process.env): Model {
  const provider = providerFromEnv(env);
  if (provider === "anthropic") {
    const llm = anthropicLLM();
    return { provider, label: `Claude (${env.SHELL_MODEL ?? "claude-sonnet-5-5"})`, llm, classifier: llmClassifier(llm) };
  }
  if (provider === "openai") {
    const llm = openAICompatibleFromEnv();
    return { provider, label: `${env.SHELL_MODEL}`, llm, classifier: llmClassifier(llm) };
  }
  if (provider === "offline") return { provider, label: "offline mode: placeholder replies", llm: offlineLLM(), classifier: offlineClassifier() };
  throw new Error(`SHELL_PROVIDER "${provider}" is unknown: use anthropic, openai or offline.`);
}

interface Conversation {
  bot: string;
  session: Session;
  engine: ReturnType<typeof createEngine>;
  /** The session as it was before each user message, for going back. */
  before: SavedSession[];
  busy: boolean;
  touched: number;
}

export class ChatError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const MAX_CONVERSATIONS = 300;
const IDLE_MS = 3 * 60 * 60 * 1000;

export function playground(getModel: () => Model = modelFromEnv) {
  const conversations = new Map<string, Conversation>();
  let model: Model | undefined;
  const maxTurns = Number(process.env.SHELL_MAX_TURNS ?? 100);

  const tidy = () => {
    const now = Date.now();
    for (const [id, c] of conversations) if (now - c.touched > IDLE_MS) conversations.delete(id);
    while (conversations.size >= MAX_CONVERSATIONS) conversations.delete(conversations.keys().next().value!);
  };
  const get = (id: string) => {
    const c = conversations.get(id);
    if (!c) throw new ChatError(404, "This conversation has expired. Start a new one.");
    c.touched = Date.now();
    return c;
  };
  const opening = (spec: Spec) => ({
    state: spec.bot.start_state,
    suggestions: spec.states[spec.bot.start_state]?.suggestions ?? [],
  });

  return {
    model() {
      model ??= getModel();
      return { provider: model.provider, label: model.label };
    },

    start(bot: string, spec: Spec) {
      tidy();
      model ??= getModel();
      const engine = createEngine(spec, { llm: model.llm, classifier: model.classifier });
      const id = randomUUID();
      conversations.set(id, { bot, engine, session: engine.start(), before: [], busy: false, touched: Date.now() });
      return {
        id,
        bot: { id: bot, name: spec.bot.name, purpose: spec.bot.purpose },
        opening: spec.bot.opening ?? null,
        model: { provider: model.provider, label: model.label },
        ...opening(spec),
        maxTurns,
      };
    },

    async send(id: string, message: string): Promise<TurnResult & { turn: number }> {
      const c = get(id);
      const text = message.trim();
      if (!text) throw new ChatError(400, "Type a message first.");
      if (c.session.ended) throw new ChatError(409, "This conversation has ended. Go back to an earlier message or start a new one.");
      if (c.before.length >= maxTurns) throw new ChatError(429, `This conversation has reached its limit of ${maxTurns} messages. Start a new one.`);
      if (c.busy) throw new ChatError(409, "The bot is still answering the previous message.");
      c.busy = true;
      const saved = structuredClone(c.session.save());
      try {
        const result = await c.session.turn(text);
        c.before.push(saved);
        return { ...result, turn: c.before.length };
      } catch (e) {
        // A failed turn leaves the conversation as it was.
        c.session = c.engine.restore(saved);
        throw new ChatError(502, `The model didn't answer: ${(e as Error).message}`);
      } finally {
        c.busy = false;
      }
    },

    /** Goes back to just before user message `turn` (1 = the first), forgetting it and what came after. */
    rewind(id: string, turn: number) {
      const c = get(id);
      if (c.busy) throw new ChatError(409, "The bot is still answering.");
      if (!Number.isInteger(turn) || turn < 1 || turn > c.before.length) throw new ChatError(400, "There's no such message.");
      const saved = c.before[turn - 1];
      c.session = c.engine.restore(structuredClone(saved));
      c.before = c.before.slice(0, turn - 1);
      const state = c.session.context.state;
      return { turn: c.before.length, state, suggestions: c.engine.spec.states[state]?.suggestions ?? [] };
    },

    stop(id: string) {
      conversations.delete(id);
    },

    get size() {
      return conversations.size;
    },
  };
}
