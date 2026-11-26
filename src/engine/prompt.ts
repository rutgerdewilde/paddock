/**
 * Step 3 and 4 of the turn loop: assemble the prompt for the current state,
 * generate the response schema from the state, and validate what comes back.
 *
 * The response schema has no field for the next state. The model can only
 * emit the signals its current state declares.
 */
import type { Spec } from "../schema.js";
import { evaluate, walk } from "./conditions.js";
import type { EngineContext, Facts, JsonSchema, ModelOutput, Scalar } from "./types.js";

/**
 * The safety audit, asked after every reply in bots with an llm_audit trigger. About people, not
 * things: in a bike shop a bike that won't shift is a riding hazard, but not a reason for helplines.
 */
export const SAFETY_AUDIT =
  "Set safety_concern to true only if the user's words suggest that a person is in danger: thoughts of suicide or self-harm, " +
  "violence or abuse, or a medical emergency happening now. Keep it false for risks from products, equipment, vehicles or " +
  "everyday situations (a faulty brake, a broken device, a delivery problem), even when they could be unsafe. " +
  "Judge only the user's latest message: something said earlier that was already responded to doesn't count again, " +
  "unless the latest message comes back to it.";

const EMPTY_FACTS: Facts = { keywordHits: [], intent: null, intentConfidence: 0, unsureOf: null, confirmed: {} };

/** {slot} placeholders are filled from slot values. */
export function interpolate(text: string, ctx: EngineContext): string {
  return text.replace(/\{([a-z][a-z0-9_]*)\}/g, (whole, id: string) => {
    if (!(id in ctx.slots)) return whole;
    const v = ctx.slots[id];
    return v === null || v === "" ? `[${id} unknown]` : String(v);
  });
}

export function activeOverlays(spec: Spec, ctx: EngineContext) {
  return Object.entries(spec.overlays).filter(
    ([, o]) => o.applies_to.includes(ctx.state) && evaluate(o.when, { ctx, facts: EMPTY_FACTS, phase: "before" }),
  );
}

export function activeRules(spec: Spec, stateId: string) {
  const overridden = new Set(spec.states[stateId].override_rules.map((o) => o.rule));
  return Object.entries(spec.rules).filter(([id, r]) => !overridden.has(id) || !r.overridable);
}

/** Safety triggers with an LLM audit that could still fire from this state. */
export function auditTriggers(spec: Spec, stateId: string) {
  return spec.triggers.filter((t) => t.llm_audit && t.action.goto !== stateId && !t.except_states.includes(stateId));
}

const SIGNAL_HINTS: Record<string, string> = {
  ready_for_next_step: "you have what this step needs and the user seems ready to move on",
};

/** What each signal of a step means: the description on the way out that listens to it, else a built-in hint. */
export function signalHints(spec: Spec, stateId: string): Record<string, string> {
  const hints: Record<string, string> = {};
  for (const t of spec.transitions) {
    const from = t.from === "*" ? Object.keys(spec.states) : Array.isArray(t.from) ? t.from : [t.from];
    if (!from.includes(stateId)) continue;
    for (const c of walk(t.when)) if ("signal" in c && c.signal.description?.trim()) hints[c.signal.name] ??= c.signal.description.trim();
  }
  return hints;
}

export function buildSystemPrompt(spec: Spec, ctx: EngineContext): string {
  const state = spec.states[ctx.state];
  const { bot } = spec;
  const out: string[] = [];

  out.push(`You are ${bot.name}. ${bot.purpose}`);
  out.push(`Audience: ${bot.audience}`);
  out.push(`Tone: ${bot.persona.tone}${bot.persona.style ? ` ${bot.persona.style}` : ""}`);
  if (bot.out_of_scope.length) out.push(`Out of scope: ${bot.out_of_scope.join("; ")}.`);
  out.push(`Always reply in the language with code "${bot.language}" unless the user writes in another language.`);

  const rules = activeRules(spec, ctx.state);
  if (rules.length) out.push("", "## Rules", ...rules.map(([, r]) => `- ${r.text}`));

  out.push("", `## Current step: ${interpolate(state.description, ctx)}`, interpolate(state.instruction.trim(), ctx));

  const overlays = activeOverlays(spec, ctx);
  if (overlays.length) out.push("", "## Also in this step", ...overlays.map(([, o]) => `- ${interpolate(o.instruction.trim(), ctx)}`));

  const known = Object.entries(ctx.slots).filter(([id, v]) => v !== null && v !== "" && spec.slots[id]);
  if (known.length) out.push("", "## What you know so far", ...known.map(([id, v]) => `- ${id}: ${v}`));

  out.push("", "## How to answer");
  out.push("Answer only through the response format. You never decide which step comes next; the application does.");
  if (state.signals.length)
    out.push(
      "Report a signal only when it clearly holds, with your confidence from 0 to 1:",
      ...state.signals.map((s) => {
        const hint = signalHints(spec, ctx.state)[s] ?? SIGNAL_HINTS[s];
        return `- ${s}${hint ? `: ${hint}` : ""}`;
      }),
    );
  const llmSlots = Object.entries(spec.slots).filter(([, s]) => s.fill_by === "llm");
  if (llmSlots.length)
    out.push(
      "In slot_updates, give only values you learned this turn. Mark inferred: true when you concluded it rather than heard it.",
      ...llmSlots.map(([id, s]) => `- ${id}: ${s.description}`),
    );
  if (state.checklist.length)
    out.push(
      "In checklist, answer each question about your own reply (true = yes):",
      ...state.checklist.map((c) => `- ${c.id}: ${c.question}`),
      "checklist_confidence: how well you followed this step's instructions, from 0 to 1.",
    );
  if (auditTriggers(spec, ctx.state).length)
    out.push(SAFETY_AUDIT);

  return out.join("\n");
}

export function buildResponseSchema(spec: Spec, stateId: string): JsonSchema {
  const state = spec.states[stateId];
  const properties: Record<string, JsonSchema> = { reply: { type: "string", description: "Your reply to the user." } };
  const required = ["reply"];

  if (state.signals.length) {
    properties.signals = {
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string", enum: state.signals }, confidence: { type: "number", minimum: 0, maximum: 1 } },
        required: ["name", "confidence"],
        additionalProperties: false,
      },
    };
  }

  const slotProps: Record<string, JsonSchema> = {};
  for (const [id, s] of Object.entries(spec.slots)) {
    if (s.fill_by !== "llm") continue;
    const value: JsonSchema =
      s.type === "enum" ? { type: "string", enum: s.values } : s.type === "number" ? { type: "number" } : s.type === "boolean" ? { type: "boolean" } : { type: "string" };
    slotProps[id] = { type: "object", properties: { value, inferred: { type: "boolean" } }, required: ["value", "inferred"], additionalProperties: false };
  }
  if (Object.keys(slotProps).length) properties.slot_updates = { type: "object", properties: slotProps, additionalProperties: false };

  if (state.checklist.length) {
    properties.checklist = {
      type: "object",
      properties: Object.fromEntries(state.checklist.map((c) => [c.id, { type: "boolean", description: c.question }])),
      required: state.checklist.map((c) => c.id),
      additionalProperties: false,
    };
    properties.checklist_confidence = { type: "number", minimum: 0, maximum: 1 };
    required.push("checklist", "checklist_confidence");
  }

  if (auditTriggers(spec, stateId).length) {
    properties.safety_concern = { type: "boolean", description: SAFETY_AUDIT };
    required.push("safety_concern");
  }

  return { type: "object", properties, required, additionalProperties: false };
}

/** Validates model output against the contract. Anything outside it is dropped and listed. */
export function parseOutput(raw: unknown, spec: Spec, stateId: string): { output: ModelOutput | null; problems: string[] } {
  const problems: string[] = [];
  if (!raw || typeof raw !== "object") return { output: null, problems: ["response is not an object"] };
  const r = raw as Record<string, unknown>;
  const state = spec.states[stateId];
  const allowed = new Set(["reply", "signals", "slot_updates", "checklist", "checklist_confidence", "safety_concern"]);
  const ignoredFields = Object.keys(r).filter((k) => !allowed.has(k));

  if (typeof r.reply !== "string" || !r.reply.trim()) return { output: null, problems: ["reply is missing or empty"] };

  const signals: ModelOutput["signals"] = [];
  if (Array.isArray(r.signals))
    for (const s of r.signals as any[]) {
      if (!s || typeof s.name !== "string") continue;
      if (!state.signals.includes(s.name)) { problems.push(`signal "${s.name}" is not declared by ${stateId}; ignored`); continue; }
      const c = typeof s.confidence === "number" ? Math.min(1, Math.max(0, s.confidence)) : 0;
      signals.push({ name: s.name, confidence: c });
    }

  const slotUpdates: ModelOutput["slotUpdates"] = {};
  if (r.slot_updates && typeof r.slot_updates === "object")
    for (const [id, u] of Object.entries(r.slot_updates as Record<string, any>)) {
      const slot = spec.slots[id];
      if (!slot || slot.fill_by !== "llm") { problems.push(`slot "${id}" can't be set by the model; ignored`); continue; }
      const value = u && typeof u === "object" && "value" in u ? u.value : u;
      if (value === null || value === undefined || value === "") continue;
      const ok =
        (slot.type === "enum" && typeof value === "string" && slot.values!.includes(value)) ||
        (slot.type === "text" && typeof value === "string") ||
        (slot.type === "number" && typeof value === "number") ||
        (slot.type === "boolean" && typeof value === "boolean");
      if (!ok) { problems.push(`slot "${id}" got an invalid value ${JSON.stringify(value)}; ignored`); continue; }
      slotUpdates[id] = { value: value as Scalar, inferred: !!(u && u.inferred) };
    }

  const checklist: Record<string, boolean> = {};
  if (r.checklist && typeof r.checklist === "object")
    for (const c of state.checklist) {
      const v = (r.checklist as Record<string, unknown>)[c.id];
      if (typeof v === "boolean") checklist[c.id] = v;
    }

  return {
    output: {
      reply: r.reply.trim(),
      signals,
      slotUpdates,
      checklist,
      checklistConfidence: typeof r.checklist_confidence === "number" ? r.checklist_confidence : null,
      safetyConcern: r.safety_concern === true,
      ignoredFields,
    },
    problems,
  };
}
