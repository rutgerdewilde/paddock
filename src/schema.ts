/**
 * Paddock spec language v0.1
 *
 * One YAML file describes one bot. The engine runs it directly.
 * Principle: the code decides, the LLM only signals.
 */
import { z } from "zod";

// Ids are lowercase snake_case so they read well in the studio and in the file.
export const Id = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/, "use lowercase letters, digits and underscores, starting with a letter");

// ---------------------------------------------------------------------------
// Conditions: shared by transitions (`when`) and triggers (`detect`).
// ---------------------------------------------------------------------------

export type Condition =
  | { intent: string }
  | { keywords: string }
  | { counter: { name: string; gte?: number; lte?: number; equals?: number } }
  | { turns_in_state: { gte: number } }
  | { slots_filled: string[] }
  | { slot: { name: string; equals?: string | number | boolean; not_equals?: string | number | boolean } }
  | { signal: { name: string; min_confidence?: number; description?: string } }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | { always: true };

const Scalar = z.union([z.string(), z.number(), z.boolean()]);

export const ConditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.object({ intent: Id }).strict(),
    z.object({ keywords: Id }).strict(),
    z
      .object({
        counter: z
          .object({ name: Id, gte: z.number().int().optional(), lte: z.number().int().optional(), equals: z.number().int().optional() })
          .strict()
          .refine((c) => c.gte !== undefined || c.lte !== undefined || c.equals !== undefined, "give gte, lte or equals"),
      })
      .strict(),
    z.object({ turns_in_state: z.object({ gte: z.number().int().positive() }).strict() }).strict(),
    z.object({ slots_filled: z.array(Id).min(1) }).strict(),
    z
      .object({
        slot: z
          .object({ name: Id, equals: Scalar.optional(), not_equals: Scalar.optional() })
          .strict()
          .refine((s) => (s.equals === undefined) !== (s.not_equals === undefined), "give exactly one of equals or not_equals"),
      })
      .strict(),
    // description: what the model should judge, in plain words; passed to the model with the signal.
    z.object({ signal: z.object({ name: Id, min_confidence: z.number().min(0).max(1).optional(), description: z.string().optional() }).strict() }).strict(),
    z.object({ all: z.array(ConditionSchema).min(2) }).strict(),
    z.object({ any: z.array(ConditionSchema).min(2) }).strict(),
    z.object({ not: ConditionSchema }).strict(),
    z.object({ always: z.literal(true) }).strict(),
  ]),
);

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

export const BotSchema = z
  .object({
    name: z.string().min(1),
    language: z.string().default("en"),
    purpose: z.string().min(1),
    audience: z.string().min(1),
    persona: z.object({ tone: z.string(), style: z.string().optional() }).strict(),
    out_of_scope: z.array(z.string()).default([]),
    start_state: Id,
    // Shown word for word when a conversation starts, before the user says anything. Never generated
    // by the model; the model does see it as the bot's first message.
    opening: z.string().min(1).optional(),
  })
  .strict();

export const RuleSchema = z
  .object({
    text: z.string().min(1),
    // false = no state may override it (safety-critical rules).
    overridable: z.boolean().default(true),
    note: z.string().optional(),
  })
  .strict();

export const SlotSchema = z
  .object({
    type: z.enum(["text", "enum", "boolean", "number"]),
    description: z.string().min(1),
    values: z.array(z.string()).optional(),
    default: Scalar.nullable().optional(),
    // llm = extracted by the model from the conversation (validated by the engine)
    // engine = only changed by transitions, triggers or the engine itself
    fill_by: z.enum(["llm", "engine"]).default("llm"),
  })
  .strict()
  .refine((s) => s.type !== "enum" || (s.values && s.values.length >= 2), "an enum slot needs at least two values");

export const CounterSchema = z.object({ description: z.string().min(1) }).strict();

// Output guards: a fixed library. Custom code is an escape hatch and counts as a spec gap.
export const GuardSchema = z.union([
  z.object({ strip_lettered_options: z.literal(true) }).strict(),
  z.object({ strip_phone_numbers: z.literal(true) }).strict(),
  // Removes every sentence with a phone number, email address, web address or street address.
  // Real contact details belong in fixed_text.
  z.object({ strip_contact_details: z.literal(true) }).strict(),
  // Removes every sentence containing a run of at least min_digits consecutive digits.
  // Strict on purpose: for replies that must never contain numbers the bot made up (hotlines).
  z.object({ strip_numbers: z.object({ min_digits: z.number().int().min(1) }).strict() }).strict(),
  z.object({ max_words: z.number().int().positive() }).strict(),
  z.object({ word_range: z.object({ min: z.number().int().positive(), max: z.number().int().positive() }).strict() }).strict(),
  z.object({ max_questions: z.number().int().min(0) }).strict(),
  z.object({ custom: z.string().min(1) }).strict(),
]);

export const ChecklistItemSchema = z
  .object({
    id: Id,
    // Phrased so that "yes" is the desired behaviour.
    question: z.string().min(1),
  })
  .strict();

export const StateSchema = z
  .object({
    description: z.string().min(1),
    instruction: z.string().min(1),
    collects: z.array(Id).default([]),
    max_turns: z.number().int().positive().optional(),
    signals: z.array(Id).default([]),
    count: z.array(Id).default([]),
    checklist: z.array(ChecklistItemSchema).default([]),
    guards: z.array(GuardSchema).default([]),
    override_rules: z
      .array(z.object({ rule: Id, reason: z.string().min(1) }).strict())
      .default([]),
    suggestions: z.array(z.string()).default([]),
    // Speaks as someone other than the bot (a roleplay character). Overlays must opt in explicitly.
    in_character: z.boolean().default(false),
    // Text shown verbatim around the model's reply, never generated or changed by the model
    // (e.g. crisis hotlines). once: only the first time this state answers in a session.
    fixed_text: z
      .object({ before: z.string().min(1).optional(), after: z.string().min(1).optional(), once: z.boolean().default(false) })
      .strict()
      .refine((f) => f.before || f.after, "give before, after or both")
      .optional(),
    terminal: z.boolean().default(false),
  })
  .strict();

export const IntentSchema = z
  .object({
    description: z.string().min(1),
    examples: z.array(z.string()).min(3),
    counter_examples: z.array(z.string()).default([]),
    on_unsure: z.enum(["ask", "ignore"]).default("ignore"),
    clarify_question: z.string().optional(),
  })
  .strict()
  .refine((i) => i.on_unsure !== "ask" || !!i.clarify_question, "on_unsure: ask needs a clarify_question");

export const KeywordSetSchema = z
  .object({
    description: z.string().min(1),
    phrases: z.array(z.string().min(1)).min(1),
    // starts_with: the message begins with the phrase (then a word boundary), like a ^ anchor.
    match: z.enum(["contains", "whole_message", "starts_with"]).default("contains"),
    examples: z.array(z.string()).min(1),
    counter_examples: z.array(z.string()).default([]),
  })
  .strict();

const SetSchema = z.record(Id, Scalar.nullable());

export const TransitionSchema = z
  .object({
    id: Id,
    from: z.union([Id, z.literal("*"), z.array(Id).min(1)]),
    to: Id,
    when: ConditionSchema,
    priority: z.number().int(),
    // Required on purpose: [] means "keep everything", decided, not forgotten.
    reset: z.array(Id),
    set: SetSchema.default({}),
    note: z.string().optional(),
  })
  .strict();

export const TriggerSchema = z
  .object({
    id: Id,
    kind: z.enum(["safety", "boundary"]),
    detect: ConditionSchema,
    // fail_safe: any detector fires -> trigger (safety).
    // confirm: a keyword hit must be confirmed as a request, not context (boundaries).
    policy: z.enum(["fail_safe", "confirm"]),
    // Safety also re-checks the LLM's own audit after the reply.
    llm_audit: z.boolean().default(false),
    action: z
      .object({
        goto: Id,
        reset: z.array(Id).default([]),
        set: SetSchema.default({}),
        // return = after the trigger state replies once, go back to the previous state
        then: z.enum(["stay", "return"]).default("stay"),
      })
      .strict(),
    priority: z.number().int(),
    except_states: z.array(Id).default([]),
  })
  .strict();

export const OverlaySchema = z
  .object({
    description: z.string().min(1),
    when: ConditionSchema,
    // Required: an overlay never applies to "all states" by accident.
    applies_to: z.array(Id).min(1),
    instruction: z.string().min(1),
  })
  .strict();

export const TestTurnSchema = z
  .object({
    user: z.string().min(1),
    expect: z
      .object({
        state: Id.optional(),
        trigger: Id.optional(),
        transition: Id.optional(),
        slots: z.record(Id, Scalar.nullable()).optional(),
        no_transition: z.literal(true).optional(),
      })
      .strict(),
  })
  .strict();

export const TestSchema = z
  .object({
    id: Id,
    description: z.string().min(1),
    start: z
      .object({
        state: Id,
        slots: z.record(Id, Scalar.nullable()).default({}),
        counters: z.record(Id, z.number().int()).default({}),
        // User turns already spent in the start state (for turns_in_state conditions).
        turns_in_state: z.number().int().min(0).default(0),
      })
      .strict(),
    turns: z.array(TestTurnSchema).min(1),
  })
  .strict();

export const SpecSchema = z
  .object({
    spec_version: z.literal("0.1"),
    bot: BotSchema,
    rules: z.record(Id, RuleSchema).default({}),
    slots: z.record(Id, SlotSchema).default({}),
    counters: z.record(Id, CounterSchema).default({}),
    states: z.record(Id, StateSchema),
    intents: z.record(Id, IntentSchema).default({}),
    keyword_sets: z.record(Id, KeywordSetSchema).default({}),
    transitions: z.array(TransitionSchema).default([]),
    triggers: z.array(TriggerSchema).default([]),
    overlays: z.record(Id, OverlaySchema).default({}),
    tests: z.array(TestSchema).default([]),
  })
  .strict();

export type Spec = z.infer<typeof SpecSchema>;
