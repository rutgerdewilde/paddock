/**
 * Prints a Mermaid state diagram generated from a spec, so the flow can be
 * checked by eye. Paste the output into any Mermaid viewer.
 *
 * Usage: npx tsx src/diagram.ts examples/interview-practice.yaml
 */
import type { Condition } from "./schema.js";
import { loadSpec } from "./load.js";
import { sourcesOf } from "./engine/machine.js";

const label = (c: Condition): string => {
  if ("intent" in c) return c.intent;
  if ("keywords" in c) return `"${c.keywords}"`;
  if ("counter" in c) return `${c.counter.name} ≥ ${c.counter.gte ?? c.counter.equals}`;
  if ("turns_in_state" in c) return `${c.turns_in_state.gte} turns`;
  if ("slots_filled" in c) return `has ${c.slots_filled.join("+")}`;
  if ("slot" in c) return `${c.slot.name}=${c.slot.equals ?? `not ${c.slot.not_equals}`}`;
  if ("signal" in c) return `signal ${c.signal.name}`;
  if ("all" in c) return c.all.map(label).join(" & ");
  if ("any" in c) return c.any.map(label).join(" or ");
  if ("not" in c) return `not ${label(c.not)}`;
  return "always";
};

const file = process.argv[2];
if (!file) { console.error("usage: tsx src/diagram.ts <spec.yaml>"); process.exit(2); }
const spec = loadSpec(file);
const lines = ["stateDiagram-v2", ...Object.keys(spec.states).map((id) => `  ${id}`), `  [*] --> ${spec.bot.start_state}`];
const notes = new Map<string, string[]>();
const note = (state: string, text: string) => notes.set(state, [...(notes.get(state) ?? []), text]);
for (const t of spec.transitions) {
  if (t.from === "*") { note(t.to, `from any step: ${label(t.when)}`); continue; }
  for (const s of sourcesOf(spec, t.from)) lines.push(`  ${s} --> ${t.to}: ${label(t.when).replace(/"/g, "'")}`);
}
for (const t of spec.triggers) note(t.action.goto, `trigger ${t.id} (${t.kind}, ${t.action.then === "return" ? "then back" : "stays"})`);
for (const [id, s] of Object.entries(spec.states)) if (s.terminal) lines.push(`  ${id} --> [*]`);
for (const [state, texts] of notes) lines.push(`  note right of ${state}`, ...texts.map((t) => `    ${t}`), "  end note");
console.log(lines.join("\n"));
