/**
 * The turn loop. One call to session.turn(message) runs the seven steps:
 *
 *   1. triggers  2. transitions before the reply  3. prompt assembly  4. LLM call
 *   5. guards    6. transitions after the reply    7. trace
 *
 * Steps 1, 2 and 6 happen inside the XState machine. Everything the model says
 * reaches the machine only as facts (signals, slot values, a safety concern).
 */
import { createActor, type SnapshotFrom } from "xstate";
import type { Spec } from "../schema.js";
import { matchesKeywordSet } from "../check.js";
import { evaluate, intentsIn, llmSlotsOf, phasesOf, usesKeywords } from "./conditions.js";
import { applyGuards } from "./guards.js";
import { compileMachine, sourcesOf, type ShellMachine } from "./machine.js";
import { buildResponseSchema, buildSystemPrompt, parseOutput } from "./prompt.js";
import type { ChatMessage, EngineContext, EngineOptions, Facts, Fired, ModelOutput, Scalar, SlotValues } from "./types.js";

export const INTENT_THRESHOLD = 0.6;
export const UNSURE_THRESHOLD = 0.4;

export interface TurnTrace {
  turn: number;
  user: string;
  stateBefore: string;
  facts: Facts;
  before: Fired | null;
  answeredIn: string;
  clarified: boolean;
  model?: Omit<ModelOutput, "reply"> & { attempts: number; problems: string[] };
  guards: string[];
  after: Fired | null;
  stateAfter: string;
  slots: SlotValues;
  counters: Record<string, number>;
  reply: string;
}

export interface TurnResult {
  reply: string;
  suggestions: string[];
  /** The state that produced this reply. */
  answeredIn: string;
  /** The state the next user message will arrive in. */
  state: string;
  ended: boolean;
  trace: TurnTrace;
  /** Fixed text added around this reply (already part of `reply`), for screens that show it apart. */
  fixed?: { state: string; before?: string; after?: string; once: boolean };
}

export interface SavedSession {
  snapshot: unknown;
  history: ChatMessage[];
  ended: boolean;
  turns: number;
  /** States whose `fixed_text` with once: true was already shown. */
  fixedShown?: string[];
}

export interface StartOptions {
  state?: string;
  slots?: SlotValues;
  counters?: Record<string, number>;
  /** User turns already spent in the start state. */
  turnsInState?: number;
}

export function createEngine(spec: Spec, options: EngineOptions) {
  const custom = options.customGuards ?? {};
  for (const s of Object.values(spec.states))
    for (const g of s.guards) if ("custom" in g && !custom[g.custom]) throw new Error(`custom guard "${g.custom}" is not registered`);

  const machine = compileMachine(spec);

  return {
    spec,
    machine,
    start(init: StartOptions = {}) {
      return new Session(spec, machine, options, init);
    },
    restore(saved: SavedSession) {
      return new Session(spec, machine, options, {}, saved);
    },
  };
}

export type Engine = ReturnType<typeof createEngine>;

export class Session {
  private actor;
  history: ChatMessage[] = [];
  traces: TurnTrace[] = [];
  ended = false;
  private turns = 0;
  private fixedShown = new Set<string>();
  private lastFixed: TurnResult["fixed"];

  constructor(
    private spec: Spec,
    private machine: ShellMachine,
    private options: EngineOptions,
    init: StartOptions,
    saved?: SavedSession,
  ) {
    if (saved) {
      this.actor = createActor(machine, { snapshot: saved.snapshot as SnapshotFrom<ShellMachine>, input: {} });
      this.history = saved.history;
      this.ended = saved.ended;
      this.turns = saved.turns;
      this.fixedShown = new Set(saved.fixedShown ?? []);
    } else if (init.state && init.state !== spec.bot.start_state) {
      if (!spec.states[init.state]) throw new Error(`unknown state "${init.state}"`);
      const base = createActor(machine, { input: init }).getSnapshot().context;
      const snapshot = machine.resolveState({ value: init.state, context: { ...base, state: init.state } });
      this.actor = createActor(machine, { snapshot, input: {} });
    } else {
      this.actor = createActor(machine, { input: init });
    }
    this.actor.start();
    // A fresh conversation at the start step opens with the fixed opening message, if there is one.
    if (!saved && (!init.state || init.state === spec.bot.start_state) && spec.bot.opening) {
      this.history.push({ role: "assistant", content: spec.bot.opening });
    }
  }

  get context(): EngineContext {
    return this.actor.getSnapshot().context;
  }

  save(): SavedSession {
    return {
      snapshot: this.actor.getPersistedSnapshot(),
      history: this.history,
      ended: this.ended,
      turns: this.turns,
      fixedShown: [...this.fixedShown],
    };
  }

  async turn(message: string): Promise<TurnResult> {
    if (this.ended) throw new Error("the conversation has ended");
    const spec = this.spec;
    const stateBefore = this.context.state;
    this.turns++;

    // Counters and turns_in_state move before anything is checked.
    this.actor.send({ type: "TURN_START" });

    // Step 1-2: facts, then triggers and transitions before the reply.
    const facts = await this.computeFacts(message);
    this.actor.send({ type: "USER_MESSAGE", facts });
    const before = this.context.fired;

    // Unsure about an intent that asks: clarify instead of guessing. No model call.
    if (!before && facts.unsureOf && spec.intents[facts.unsureOf]?.on_unsure === "ask") {
      const reply = spec.intents[facts.unsureOf].clarify_question!;
      this.actor.send({ type: "UNCOUNT" });
      this.history.push({ role: "user", content: message }, { role: "assistant", content: reply });
      return this.finish({ message, stateBefore, facts, before, answeredIn: this.context.state, clarified: true, reply, guards: [], after: null });
    }

    // Step 3-5: prompt, model, guards.
    let answeredIn = this.context.state;
    let gen = await this.generate(message);

    // Step 6: slot updates, then transitions after the reply (and the safety audit).
    // The model fills in what this step collects. Other information it may only fill in while still empty:
    // a guess in another step never overwrites what is known (a learner's level, a confirmed choice).
    const collects = new Set(spec.states[answeredIn].collects);
    const updates: Record<string, Scalar | null> = {};
    for (const [k, u] of Object.entries(gen.output?.slotUpdates ?? {})) {
      const current = this.context.slots[k];
      if (collects.has(k) || current === null || current === undefined || current === "") updates[k] = u.value;
      else if (current !== u.value) gen.guardNotes.push(`kept ${k}=${JSON.stringify(current)}: "${answeredIn}" doesn't collect it, so the model can't change it`);
    }
    if (Object.keys(updates).length) this.actor.send({ type: "APPLY_UPDATES", updates });
    const signals = Object.fromEntries((gen.output?.signals ?? []).map((s) => [s.name, s.confidence]));
    let after: Fired | null = null;
    // A terminal state is final in XState: nothing happens after its reply.
    if (!spec.states[answeredIn].terminal) {
      this.actor.send({ type: "AFTER_REPLY", facts, signals, safetyConcern: gen.output?.safetyConcern ?? false });
      after = this.context.fired;
    }

    // The audit moved us into a safety state: that state answers this turn instead.
    if (after?.kind === "trigger" && after.via === "llm_audit") {
      answeredIn = this.context.state;
      const first = gen;
      gen = await this.generate(message);
      gen.guardNotes.unshift(`llm_audit: reply from ${first.answeredIn} replaced by ${answeredIn}`);
      this.actor.send({ type: "AFTER_REPLY", facts, signals: {}, safetyConcern: false });
      // The trace keeps the audit trigger as what happened after the reply; a return is noted.
      const next = this.context.fired;
      if (next?.kind === "return") gen.guardNotes.push(`then returned to ${next.to}`);
      else if (next) after = next;
    }

    // Fixed text goes around the reply after the guards ran, so the model never writes or changes it.
    const reply = this.withFixedText(answeredIn, gen.reply, gen.guardNotes);
    this.history.push({ role: "user", content: message }, { role: "assistant", content: reply });
    return this.finish({ message, stateBefore, facts, before, answeredIn, clarified: false, reply, guards: gen.guardNotes, after, model: gen });
  }

  private withFixedText(stateId: string, reply: string, notes: string[]): string {
    const fixed = this.spec.states[stateId].fixed_text;
    if (!fixed) return reply;
    if (fixed.once && this.fixedShown.has(stateId)) return reply;
    this.fixedShown.add(stateId);
    this.lastFixed = { state: stateId, before: fixed.before, after: fixed.after, once: fixed.once };
    notes.push(`fixed_text of ${stateId} added`);
    // The model sees earlier fixed text as its own words and sometimes copies it: drop such copies.
    let own = reply;
    for (const part of [fixed.before, fixed.after]) {
      if (!part?.trim()) continue;
      const copy = withoutCopy(own, part);
      if (copy !== own) { own = copy; notes.push(`a copy of the fixed text was removed from the model's reply`); }
    }
    return [fixed.before, own.trim() ? own : "", fixed.after].filter((p) => p && p.trim()).join("\n\n");
  }

  private finish(t: {
    message: string;
    stateBefore: string;
    facts: Facts;
    before: Fired | null;
    answeredIn: string;
    clarified: boolean;
    reply: string;
    guards: string[];
    after: Fired | null;
    model?: Awaited<ReturnType<Session["generate"]>>;
  }): TurnResult {
    const ctx = this.context;
    this.ended = this.spec.states[t.answeredIn].terminal || this.spec.states[ctx.state].terminal;
    const trace: TurnTrace = {
      turn: this.turns,
      user: t.message,
      stateBefore: t.stateBefore,
      facts: t.facts,
      before: t.before,
      answeredIn: t.answeredIn,
      clarified: t.clarified,
      model: t.model?.output
        ? (({ reply: _r, ...rest }) => ({ ...rest, attempts: t.model!.attempts, problems: t.model!.problems }))(t.model.output)
        : t.model
          ? { signals: [], slotUpdates: {}, checklist: {}, checklistConfidence: null, safetyConcern: false, ignoredFields: [], attempts: t.model.attempts, problems: t.model.problems }
          : undefined,
      guards: t.guards,
      after: t.after,
      stateAfter: ctx.state,
      slots: { ...ctx.slots },
      counters: { ...ctx.counters },
      reply: t.reply,
    };
    this.traces.push(trace);
    const fixed = this.lastFixed;
    this.lastFixed = undefined;
    return {
      reply: t.reply,
      suggestions: t.clarified ? [] : this.spec.states[t.answeredIn].suggestions,
      answeredIn: t.answeredIn,
      state: ctx.state,
      ended: this.ended,
      trace,
      ...(fixed ? { fixed } : {}),
    };
  }

  /**
   * Intents that matter in the current state: used by its triggers or transitions,
   * in the order they would be checked (triggers, then transitions by priority).
   * A classifier breaks ties in favour of the earlier one.
   */
  private candidateIntents(stateId: string): string[] {
    const ids = new Set<string>();
    const byPrio = <T extends { priority: number }>(xs: T[]) => [...xs].sort((a, b) => b.priority - a.priority);
    for (const t of byPrio(this.spec.triggers)) if (!t.except_states.includes(stateId)) intentsIn(t.detect).forEach((i) => ids.add(i));
    for (const t of byPrio(this.spec.transitions)) if (sourcesOf(this.spec, t.from).includes(stateId)) intentsIn(t.when).forEach((i) => ids.add(i));
    return [...ids];
  }

  private async computeFacts(message: string): Promise<Facts> {
    const spec = this.spec;
    const ctx = this.context;
    const keywordHits = Object.entries(spec.keyword_sets).filter(([, set]) => matchesKeywordSet(set, message)).map(([id]) => id);

    let intent: string | null = null;
    let intentConfidence = 0;
    let unsureOf: string | null = null;
    const candidates = this.candidateIntents(ctx.state);
    if (candidates.length) {
      const result = await this.options.classifier.classify({
        message,
        candidates: candidates.map((id) => ({ id, ...spec.intents[id] })),
        history: this.history,
      });
      if (result.intent && candidates.includes(result.intent)) {
        intentConfidence = result.confidence;
        if (result.confidence >= INTENT_THRESHOLD) intent = result.intent;
        else if (result.confidence >= UNSURE_THRESHOLD) unsureOf = result.intent;
      }
    }

    const facts: Facts = { keywordHits, intent, intentConfidence, unsureOf, confirmed: {} };

    // confirm policy: only ask the classifier when the keywords actually hit.
    for (const t of spec.triggers) {
      if (t.policy !== "confirm" || t.except_states.includes(ctx.state) || !usesKeywords(t.detect)) continue;
      if (!evaluate(t.detect, { ctx, facts, phase: "before" })) continue;
      const topic = [...new Set(spec.keyword_sets && Object.entries(spec.keyword_sets).filter(([id]) => keywordHits.includes(id)).map(([, s]) => s.description))].join(" ");
      facts.confirmed[t.id] = await this.options.classifier.isRequest({ message, topic, history: this.history });
    }
    return facts;
  }

  /** Step 3-5 for the current state: prompt, model call, validation, guards, one retry. */
  private async generate(message: string) {
    const spec = this.spec;
    const ctx = this.context;
    const state = spec.states[ctx.state];
    const custom = this.options.customGuards ?? {};
    const system = buildSystemPrompt(spec, ctx);
    const schema = buildResponseSchema(spec, ctx.state);
    const messages: ChatMessage[] = [...this.history, { role: "user", content: message }];
    const problems: string[] = [];
    const guardNotes: string[] = [];

    // Attempt 1 runs the guards as checks; a rejected reply gets one retry with the problem
    // stated. Whatever is kept last goes through the guards' fallbacks.
    let output: ModelOutput | null = null;
    let finalised = false;
    let attempts = 0;
    let feedback = "";
    while (attempts < 2) {
      attempts++;
      const raw = await this.options.llm.generate({
        purpose: "reply",
        system: feedback ? `${system}\n\n## Your previous reply was rejected\n${feedback}\nWrite a new reply that fixes this.` : system,
        messages,
        schema,
      });
      const parsed = parseOutput(raw, spec, ctx.state);
      problems.push(...parsed.problems);
      if (!parsed.output) { feedback = parsed.problems.join(" "); continue; }
      const g = applyGuards(parsed.output.reply, state.guards, custom, attempts === 2);
      guardNotes.push(...g.notes);
      output = { ...parsed.output, reply: g.text };
      finalised = attempts === 2 || g.problems.length === 0;
      if (finalised) break;
      problems.push(...g.problems);
      feedback = g.problems.join(" ");
    }
    if (output && !finalised) {
      const g = applyGuards(output.reply, state.guards, custom, true);
      guardNotes.push(...g.notes);
      output = { ...output, reply: g.text };
    }

    // Two unusable attempts, or guards emptied the reply.
    let reply = output?.reply ?? "";
    if (!reply.trim()) {
      reply = this.options.fallbackReply ?? "Sorry, could you say that again in other words?";
      guardNotes.push("fallback reply used");
    }
    return { output, reply, attempts, problems, guardNotes, answeredIn: ctx.state };
  }
}

/** Which phase a transition is checked in, for tools and the trace viewer. */
export const transitionPhases = (spec: Spec) => {
  const llm = llmSlotsOf(spec);
  return Object.fromEntries(spec.transitions.map((t) => [t.id, phasesOf(t.when, llm)]));
};

/** The reply without a word-for-word copy of the fixed text (ignoring spaces, line breaks and ** markup). */
export function withoutCopy(reply: string, fixed: string): string {
  const norm = (t: string) => t.replace(/\*\*/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const target = norm(fixed);
  if (!target || !norm(reply).includes(target)) return reply;
  // Find the copy in the original text: match the fixed text's words with any spacing or markup in between.
  const words = target.split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(words.join("[\\s*]+"), "i");
  return reply.replace(re, "").replace(/\n{3,}/g, "\n\n").trim();
}
