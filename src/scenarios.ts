/**
 * Runs a spec's `tests` against the engine with offline adapters.
 *
 * expect.state      the state that answered the message
 * expect.transition a transition fired on this message (before or after the reply)
 * expect.trigger    a trigger fired on this message
 * expect.no_transition  nothing moved the state before the reply
 * expect.slots      slot values after the turn
 *
 * Usage: npx tsx src/scenarios.ts examples/interview-practice.yaml
 */
import { offlineClassifier, offlineLLM } from "./adapters/offline.js";
import { createEngine, type TurnResult } from "./engine/engine.js";
import type { Classifier, LLMClient } from "./engine/types.js";
import { loadSpec } from "./load.js";
import type { Spec } from "./schema.js";

export interface ScenarioResult {
  id: string;
  description: string;
  passed: boolean;
  failures: string[];
}

const describeFired = (r: TurnResult) =>
  [r.trace.before, r.trace.after]
    .filter(Boolean)
    .map((f) => (f!.kind === "return" ? `return to ${f!.to}` : `${f!.kind} ${f!.id}`))
    .join(", ") || "nothing fired";

export async function runScenarios(spec: Spec, adapters?: { llm?: LLMClient; classifier?: Classifier }): Promise<ScenarioResult[]> {
  const results: ScenarioResult[] = [];
  for (const test of spec.tests) {
    const engine = createEngine(spec, { llm: adapters?.llm ?? offlineLLM(), classifier: adapters?.classifier ?? offlineClassifier() });
    const session = engine.start({ state: test.start.state, slots: test.start.slots, counters: test.start.counters, turnsInState: test.start.turns_in_state });
    const failures: string[] = [];

    for (const [i, turn] of test.turns.entries()) {
      const at = `turn ${i + 1} ("${turn.user}")`;
      const r = await session.turn(turn.user);
      const { expect } = turn;
      const fired = [r.trace.before, r.trace.after];

      if (expect.state && r.answeredIn !== expect.state) failures.push(`${at}: answered in ${r.answeredIn}, expected ${expect.state} (${describeFired(r)})`);
      if (expect.transition && !fired.some((f) => f?.kind === "transition" && f.id === expect.transition))
        failures.push(`${at}: expected transition ${expect.transition}, got ${describeFired(r)}`);
      if (expect.trigger && !fired.some((f) => f?.kind === "trigger" && f.id === expect.trigger))
        failures.push(`${at}: expected trigger ${expect.trigger}, got ${describeFired(r)}`);
      if (expect.no_transition && r.trace.before) failures.push(`${at}: expected no transition, got ${describeFired(r)}`);
      for (const [slot, want] of Object.entries(expect.slots ?? {})) {
        const got = session.context.slots[slot] ?? null;
        if (got !== want) failures.push(`${at}: slot ${slot} is ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
      }
      if (r.ended && i < test.turns.length - 1) { failures.push(`${at}: conversation ended early`); break; }
    }
    results.push({ id: test.id, description: test.description, passed: failures.length === 0, failures });
  }
  return results;
}

if (process.argv[1]?.endsWith("scenarios.ts")) {
  const file = process.argv[2];
  if (!file) { console.error("usage: tsx src/scenarios.ts <spec.yaml>"); process.exit(2); }
  const spec = loadSpec(file);
  const results = await runScenarios(spec);
  for (const r of results) {
    console.log(`${r.passed ? "pass" : "FAIL"}  ${r.id} — ${r.description}`);
    for (const f of r.failures) console.log(`      ${f}`);
  }
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\n${results.length - failed}/${results.length} scenarios passed`);
  process.exit(failed ? 1 : 0);
}
