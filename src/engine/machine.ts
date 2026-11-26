/**
 * Compiles a spec into an XState v5 machine.
 *
 * The machine is the single place where state changes happen. The engine
 * computes facts about the user's message and the model's reply, then sends
 * them as events; the machine's guards decide, in a fixed order:
 *
 *   USER_MESSAGE: triggers (by priority) -> transitions before the reply (by priority)
 *   AFTER_REPLY:  return after a trigger -> LLM safety audit -> transitions after the reply
 *
 * Each XState transition array is evaluated top to bottom and the first passing
 * guard wins, which is exactly the spec's "highest priority first, first match wins".
 */
import { assign, setup } from "xstate";
import type { Condition, Spec } from "../schema.js";
import { evaluate, initialCounters, initialSlots, llmSlotsOf, phasesOf, usesKeywords } from "./conditions.js";
import type { EngineContext, Facts, SlotValues } from "./types.js";

export type EngineEvent =
  | { type: "TURN_START" }
  | { type: "UNCOUNT" }
  | { type: "USER_MESSAGE"; facts: Facts }
  | { type: "APPLY_UPDATES"; updates: SlotValues }
  | { type: "AFTER_REPLY"; facts: Facts; signals: Record<string, number>; safetyConcern: boolean };

const byPriority = <T extends { priority: number }>(items: T[]) =>
  items.map((item, i) => ({ item, i })).sort((a, b) => b.item.priority - a.item.priority || a.i - b.i).map((x) => x.item);

export function sourcesOf(spec: Spec, from: string | string[]): string[] {
  if (from === "*") return Object.keys(spec.states).filter((s) => !spec.states[s].terminal);
  return Array.isArray(from) ? from : [from];
}

function resetValues(spec: Spec, ids: string[], ctx: EngineContext) {
  const slots = { ...ctx.slots };
  const counters = { ...ctx.counters };
  for (const id of ids) {
    if (id in spec.slots) slots[id] = spec.slots[id].default ?? null;
    else if (id in spec.counters) counters[id] = 0;
  }
  return { slots, counters };
}

export function compileMachine(spec: Spec) {
  /** Context without this turn's count in the current step, when the message is answered elsewhere (`to`). */
  const uncount = (ctx: EngineContext, to: string): EngineContext => {
    if (ctx.countedIn !== ctx.state || ctx.state === to) return ctx;
    const counters = { ...ctx.counters };
    for (const c of spec.states[ctx.state]?.count ?? []) counters[c] = Math.max(0, (counters[c] ?? 0) - 1);
    return { ...ctx, counters };
  };
  const count = (counters: Record<string, number>, stateId: string) => {
    for (const c of spec.states[stateId]?.count ?? []) counters[c] = (counters[c] ?? 0) + 1;
  };
  const triggers = new Map(spec.triggers.map((t) => [t.id, t]));
  const transitions = new Map(spec.transitions.map((t) => [t.id, t]));
  const stateIds = Object.keys(spec.states);
  const llmSlots = llmSlotsOf(spec);
  const live = stateIds.filter((s) => !spec.states[s].terminal);
  const returnTargets = new Set(spec.triggers.filter((t) => t.action.then === "return").map((t) => t.action.goto));

  const machineSetup = setup({
    types: {
      context: {} as EngineContext,
      events: {} as EngineEvent,
      input: {} as Partial<Pick<EngineContext, "state" | "slots" | "counters" | "turnsInState">> | undefined,
    },
    guards: {
      trigger: ({ context, event }, params: { id: string }) => {
        if (event.type !== "USER_MESSAGE") return false;
        const t = triggers.get(params.id)!;
        if (!evaluate(t.detect, { ctx: context, facts: event.facts, phase: "before" })) return false;
        // confirm: a keyword hit only counts once the classifier says it's a request, not context
        if (t.policy === "confirm" && usesKeywords(t.detect)) return event.facts.confirmed[t.id] === true;
        return true;
      },
      audit: ({ context, event }, params: { id: string }) => {
        if (event.type !== "AFTER_REPLY" || !event.safetyConcern) return false;
        const t = triggers.get(params.id)!;
        return evaluate(t.detect, { ctx: context, facts: event.facts, phase: "before", assumeKeywords: true });
      },
      when: ({ context, event }, params: { when: Condition; phase: "before" | "after" }) => {
        if (event.type !== "USER_MESSAGE" && event.type !== "AFTER_REPLY") return false;
        return evaluate(params.when, {
          ctx: context,
          facts: event.facts,
          phase: params.phase,
          signals: event.type === "AFTER_REPLY" ? event.signals : undefined,
        });
      },
      returnTo: ({ context }, params: { to: string }) => context.returnTo === params.to,
    },
    actions: {
      turnStart: assign(({ context }) => {
        const counters = { ...context.counters };
        for (const c of spec.states[context.state]?.count ?? []) counters[c] = (counters[c] ?? 0) + 1;
        return { counters, turnsInState: context.turnsInState + 1, fired: null, countedIn: context.state };
      }),
      clearFired: assign({ fired: null }),
      // The engine answered with a clarifying question: the step didn't answer, so the message doesn't count there.
      uncountTurn: assign(({ context }) => ({ counters: uncount(context, "").counters, countedIn: null })),
      applyUpdates: assign(({ context, event }) =>
        event.type === "APPLY_UPDATES" ? { slots: { ...context.slots, ...event.updates } } : {},
      ),
      fireTrigger: assign(({ context }, params: { id: string; via: "keywords" | "intent" | "llm_audit" }) => {
        const t = triggers.get(params.id)!;
        const moving = context.state !== t.action.goto;
        // A message counts in the step that answers it: a crisis message is not the next answer in a quiz.
        const { slots, counters } = resetValues(spec, t.action.reset, uncount(context, t.action.goto));
        Object.assign(slots, t.action.set);
        if (moving) count(counters, t.action.goto);
        return {
          slots,
          counters,
          state: t.action.goto,
          turnsInState: moving ? 0 : context.turnsInState,
          // Already in the trigger state (e.g. a second safety signal): keep where we came from.
          returnTo: t.action.then === "return" ? (moving ? context.state : context.returnTo) : null,
          fired: { kind: "trigger" as const, id: t.id, via: params.via },
          countedIn: moving ? t.action.goto : context.countedIn,
        };
      }),
      fireTransition: assign(({ context }, params: { id: string; phase: "before" | "after" }) => {
        const t = transitions.get(params.id)!;
        // Before the reply, the step we move to answers this message, so the message counts there.
        const recount = params.phase === "before" && context.state !== t.to;
        const { slots, counters } = resetValues(spec, t.reset, recount ? uncount(context, t.to) : context);
        Object.assign(slots, t.set);
        if (recount) count(counters, t.to);
        return {
          slots,
          counters,
          state: t.to,
          turnsInState: context.state !== t.to ? 0 : context.turnsInState,
          fired: { kind: "transition" as const, id: t.id },
          countedIn: recount ? t.to : context.countedIn,
        };
      }),
      returnBack: assign((_, params: { to: string }) => ({
        state: params.to,
        returnTo: null,
        turnsInState: 0,
        fired: { kind: "return" as const, to: params.to },
      })),
    },
  });

  const statesConfig: Record<string, any> = {};
  for (const id of stateIds) {
    if (spec.states[id].terminal) {
      statesConfig[id] = { type: "final" };
      continue;
    }

    const userMessage = [
      ...byPriority(spec.triggers)
        .filter((t) => !t.except_states.includes(id))
        .map((t) => ({
          target: t.action.goto,
          guard: { type: "trigger", params: { id: t.id } },
          actions: [{ type: "fireTrigger", params: { id: t.id, via: usesKeywords(t.detect) ? "keywords" : "intent" } }],
        })),
      ...byPriority(spec.transitions)
        .filter((t) => sourcesOf(spec, t.from).includes(id) && phasesOf(t.when, llmSlots).includes("before"))
        .map((t) => ({
          target: t.to,
          guard: { type: "when", params: { when: t.when, phase: "before" } },
          actions: [{ type: "fireTransition", params: { id: t.id, phase: "before" } }],
        })),
    ];

    const afterReply = [
      ...(returnTargets.has(id)
        ? live
            .filter((s) => s !== id)
            .map((s) => ({ target: s, guard: { type: "returnTo", params: { to: s } }, actions: [{ type: "returnBack", params: { to: s } }] }))
        : []),
      ...byPriority(spec.triggers)
        .filter((t) => t.llm_audit && t.action.goto !== id && !t.except_states.includes(id))
        .map((t) => ({
          target: t.action.goto,
          guard: { type: "audit", params: { id: t.id } },
          actions: [{ type: "fireTrigger", params: { id: t.id, via: "llm_audit" } }],
        })),
      ...byPriority(spec.transitions)
        .filter((t) => sourcesOf(spec, t.from).includes(id) && phasesOf(t.when, llmSlots).includes("after"))
        .map((t) => ({
          target: t.to,
          guard: { type: "when", params: { when: t.when, phase: "after" } },
          actions: [{ type: "fireTransition", params: { id: t.id, phase: "after" } }],
        })),
    ];

    statesConfig[id] = {
      on: {
        USER_MESSAGE: [...userMessage, { actions: "clearFired" }],
        AFTER_REPLY: [...afterReply, { actions: "clearFired" }],
      },
    };
  }

  return machineSetup.createMachine({
    id: spec.bot.name.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
    initial: spec.bot.start_state,
    context: ({ input }) => ({
      state: input?.state ?? spec.bot.start_state,
      slots: { ...initialSlots(spec), ...(input?.slots ?? {}) },
      counters: { ...initialCounters(spec), ...(input?.counters ?? {}) },
      turnsInState: input?.turnsInState ?? 0,
      returnTo: null,
      fired: null,
      countedIn: null,
    }),
    on: {
      TURN_START: { actions: "turnStart" },
      UNCOUNT: { actions: "uncountTurn" },
      APPLY_UPDATES: { actions: "applyUpdates" },
    },
    states: statesConfig,
  });
}

export type ShellMachine = ReturnType<typeof compileMachine>;
