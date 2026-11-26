import type { Spec } from "../schema.js";

export type Scalar = string | number | boolean;
export type SlotValues = Record<string, Scalar | null>;

/** What the engine knows about the user's message before the LLM replies. */
export interface Facts {
  keywordHits: string[];
  /** The intent the classifier settled on, or null. */
  intent: string | null;
  intentConfidence: number;
  /** An intent the classifier was unsure about (0.4–0.6). */
  unsureOf: string | null;
  /** Per confirm-policy trigger: was the keyword hit confirmed as a request? */
  confirmed: Record<string, boolean>;
}

/** Machine context. The engine owns all of it; the LLM never writes here directly. */
export interface EngineContext {
  state: string;
  slots: SlotValues;
  counters: Record<string, number>;
  turnsInState: number;
  /** Set by a trigger with then: return. */
  returnTo: string | null;
  /** What moved the state during the current phase, for the trace. */
  fired: Fired | null;
  /** The step whose counters this turn raised (so a safety or boundary check that takes the turn over can undo it). */
  countedIn?: string | null;
}

export type Fired =
  | { kind: "trigger"; id: string; via: "keywords" | "intent" | "llm_audit" }
  | { kind: "transition"; id: string }
  | { kind: "return"; to: string };

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/** JSON Schema, kept loose on purpose. */
export type JsonSchema = Record<string, unknown>;

export interface LLMRequest {
  /** Why the call is made; adapters may use it to pick a model. */
  purpose: "reply" | "classify" | "confirm";
  system: string;
  messages: ChatMessage[];
  schema: JsonSchema;
}

/** Any model that can return JSON matching a schema. */
export interface LLMClient {
  generate(req: LLMRequest): Promise<unknown>;
}

export interface IntentCandidate {
  id: string;
  description: string;
  examples: string[];
  counter_examples: string[];
}

export interface Classifier {
  classify(input: {
    message: string;
    candidates: IntentCandidate[];
    history: ChatMessage[];
  }): Promise<{ intent: string | null; confidence: number }>;
  /** For confirm-policy triggers: is this a request for the topic, or just context? */
  isRequest(input: { message: string; topic: string; history: ChatMessage[] }): Promise<boolean>;
}

/** What the LLM returned, after the engine validated it. */
export interface ModelOutput {
  reply: string;
  signals: { name: string; confidence: number }[];
  slotUpdates: Record<string, { value: Scalar | null; inferred: boolean }>;
  checklist: Record<string, boolean>;
  checklistConfidence: number | null;
  safetyConcern: boolean;
  /** Fields the model sent that the contract doesn't allow (e.g. "route"). Ignored, but traced. */
  ignoredFields: string[];
}

export type CustomGuard = (text: string) => { ok: boolean; text: string; problem?: string };

export interface EngineOptions {
  llm: LLMClient;
  classifier: Classifier;
  customGuards?: Record<string, CustomGuard>;
  /** Fallback reply when the model output is unusable twice. */
  fallbackReply?: string;
}

export type { Spec };
