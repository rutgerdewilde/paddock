import type { Spec } from "../../src/schema.js";

/** Same shape as LintIssue in src/lint/lint.ts (kept here so the browser build has no Node imports). */
export interface LintIssue {
  rule: string;
  severity: "error" | "warning" | "note";
  where: string;
  message: string;
  why: string;
  fix: string;
  examples?: string[];
}

/** A bot as the forms see it: a spec that may still be incomplete. */
export type Draft = Spec;
export type Issue = LintIssue;

export interface BotSummary { id: string; name: string; updated: number }
export interface Loaded { id: string; yaml: string; draft: Draft; valid: boolean; issues: Issue[] }
export interface Saved { id: string; draft: Draft; valid: boolean; issues: Issue[] }
export interface ScenarioResult { id: string; description: string; passed: boolean; failures: string[] }

// Chat: same shapes as src/studio/playground.ts and src/engine/engine.ts.
type Scalar = string | number | boolean;
export type Fired = { kind: "trigger"; id: string; via: "keywords" | "intent" | "llm_audit" } | { kind: "transition"; id: string } | { kind: "return"; to: string };
export interface TurnTrace {
  turn: number;
  user: string;
  stateBefore: string;
  facts: { keywordHits: string[]; intent: string | null; intentConfidence: number; unsureOf: string | null; confirmed: Record<string, boolean> };
  before: Fired | null;
  answeredIn: string;
  clarified: boolean;
  model?: {
    signals: { name: string; confidence: number }[];
    slotUpdates: Record<string, { value: Scalar | null; inferred: boolean }>;
    checklist: Record<string, boolean>;
    safetyConcern: boolean;
    ignoredFields: string[];
    attempts: number;
    problems: string[];
  };
  guards: string[];
  after: Fired | null;
  stateAfter: string;
  slots: Record<string, Scalar | null>;
  counters: Record<string, number>;
  reply: string;
}
export interface Reply {
  turn: number;
  reply: string;
  suggestions: string[];
  answeredIn: string;
  state: string;
  ended: boolean;
  trace: TurnTrace;
  fixed?: { state: string; before?: string; after?: string; once: boolean };
}
export interface ChatStart {
  id: string;
  bot: { id: string; name: string; purpose: string };
  /** The bot's fixed opening message, shown before the user says anything. */
  opening: string | null;
  model: { provider: "anthropic" | "openai" | "offline"; label: string };
  state: string;
  suggestions: string[];
  maxTurns: number;
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `The studio server answered ${res.status}.`);
  return data as T;
}

export const api = {
  list: () => call<BotSummary[]>("GET", "/api/bots"),
  create: (name: string, template: string) => call<{ id: string }>("POST", "/api/bots", { name, template }),
  load: (id: string) => call<Loaded>("GET", `/api/bots/${id}`),
  save: (id: string, draft: Draft) => call<Saved>("PUT", `/api/bots/${id}`, { draft }),
  saveYaml: (id: string, yaml: string) => call<Saved>("PUT", `/api/bots/${id}`, { yaml }),
  runTests: (id: string) => call<ScenarioResult[]>("POST", `/api/bots/${id}/tests`),
  startChat: (botId: string) => call<ChatStart>("POST", `/api/bots/${botId}/chat`),
  send: (chatId: string, message: string) => call<Reply>("POST", `/api/chat/${chatId}`, { message }),
  rewind: (chatId: string, turn: number) => call<{ turn: number; state: string; suggestions: string[] }>("POST", `/api/chat/${chatId}/rewind`, { turn }),
  stopChat: (chatId: string) => call<object>("DELETE", `/api/chat/${chatId}`),
  addSafetyPack: (draft: Draft) => call<{ draft: Draft; added: string[]; skipped: string[]; note: string }>("POST", "/api/packs/safety", { draft }),
};
