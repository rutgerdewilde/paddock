/**
 * Talk to a bot in the terminal and watch what the engine decides.
 *
 *   npx tsx src/chat.ts examples/interview-practice.yaml                     # Claude if ANTHROPIC_API_KEY is set, else offline
 *   npx tsx src/chat.ts examples/interview-practice.yaml --provider anthropic
 *   npx tsx src/chat.ts examples/interview-practice.yaml --provider openai   # any OpenAI-compatible API, see README
 *   npx tsx src/chat.ts examples/interview-practice.yaml --offline           # no network: example-based classifier, placeholder replies
 *   npx tsx src/chat.ts examples/interview-practice.yaml --state roleplay_playing --slot role="junior data analyst"
 *
 * API keys and settings can go in a .env file in the project folder (see .env.example).
 *
 * Commands: /state  /slots  /trace  /save <file>  /quit
 */
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { anthropicLLM } from "./adapters/anthropic.js";
import { llmClassifier } from "./adapters/llm-classifier.js";
import { offlineClassifier, offlineLLM } from "./adapters/offline.js";
import { openAICompatibleFromEnv } from "./adapters/openai-compatible.js";
import { createEngine, type TurnTrace } from "./engine/engine.js";
import { loadEnvFile } from "./env.js";
import type { Fired } from "./engine/types.js";
import { loadSpec } from "./load.js";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--") && a.endsWith(".yaml"));
if (!file) { console.error("usage: tsx src/chat.ts <spec.yaml> [--provider anthropic|openai|offline] [--offline] [--state <id>] [--slot name=value]"); process.exit(2); }
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const slots = Object.fromEntries(
  args.flatMap((a, i) => (args[i - 1] === "--slot" ? [a.split("=")] : [])).map(([k, ...v]) => [k, v.join("=").replace(/^"|"$/g, "")]),
);

loadEnvFile();
const spec = loadSpec(file);
const provider = args.includes("--offline") ? "offline" : (flag("--provider") ?? (process.env.ANTHROPIC_API_KEY ? "anthropic" : "offline"));
if (!["anthropic", "openai", "offline"].includes(provider)) { console.error(`unknown provider "${provider}": use anthropic, openai or offline`); process.exit(2); }
const online = provider !== "offline";
let llm;
try {
  llm = provider === "anthropic" ? anthropicLLM() : provider === "openai" ? openAICompatibleFromEnv() : offlineLLM();
} catch (e) {
  console.error(`${provider}: ${(e as Error).message}`);
  process.exit(2);
}
const engine = createEngine(spec, { llm, classifier: online ? llmClassifier(llm) : offlineClassifier() });
const providerLabel =
  provider === "anthropic" ? `Claude API (${process.env.SHELL_MODEL ?? "claude-sonnet-5-5"})`
  : provider === "openai" ? `${process.env.SHELL_BASE_URL ?? "https://api.openai.com/v1"} (${process.env.SHELL_MODEL})`
  : "offline mode (placeholder replies)";
const session = engine.start({ state: flag("--state"), slots });

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const describe = (f: Fired | null) => (!f ? "" : f.kind === "return" ? `return to ${f.to}` : `${f.kind} ${f.id}${f.kind === "trigger" ? ` (${f.via})` : ""}`);
function traceLine(t: TurnTrace) {
  const parts = [`${t.stateBefore} → answered in ${t.answeredIn} → next ${t.stateAfter}`];
  if (t.before) parts.push(`before: ${describe(t.before)}`);
  if (t.after) parts.push(`after: ${describe(t.after)}`);
  if (t.facts.intent) parts.push(`intent ${t.facts.intent} ${t.facts.intentConfidence.toFixed(2)}`);
  if (t.facts.unsureOf) parts.push(`unsure: ${t.facts.unsureOf}`);
  if (t.facts.keywordHits.length) parts.push(`keywords ${t.facts.keywordHits.join(",")}`);
  if (t.model?.signals.length) parts.push(`signals ${t.model.signals.map((s) => `${s.name}=${s.confidence}`).join(",")}`);
  if (t.model?.ignoredFields.length) parts.push(`ignored ${t.model.ignoredFields.join(",")}`);
  if (t.guards.length) parts.push(`guards: ${t.guards.join("; ")}`);
  // Self-check questions: only a "no" is worth reading (the model tends to grade itself yes).
  const misses = Object.entries(t.model?.checklist ?? {}).filter(([, ok]) => !ok).map(([id]) => id);
  if (misses.length) parts.push(`self-check no: ${misses.join(",")}`);
  return dim(`  [${parts.join(" | ")}]`);
}

console.log(dim(`${spec.bot.name} — ${providerLabel} — starting in ${session.context.state}`));
if (session.history[0]?.role === "assistant") {
  console.log(`\n${spec.bot.name.toLowerCase()}> ${session.history[0].content}`);
  const opening = spec.states[session.context.state]?.suggestions ?? [];
  if (opening.length) console.log(dim(`  suggestions: ${opening.map((s) => `[${s}]`).join(" ")}`));
}
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
const prompt = () => process.stdout.write("\nyou> ");
prompt();
for await (const raw of rl) {
  const line = raw.trim();
  if (!process.stdin.isTTY) console.log(line);
  if (!line) { prompt(); continue; }
  if (line === "/quit") break;
  if (line === "/state") { console.log(session.context.state); prompt(); continue; }
  if (line === "/slots") { console.log({ ...session.context.slots, ...session.context.counters }); prompt(); continue; }
  if (line === "/trace") { console.log(JSON.stringify(session.traces.at(-1), null, 2)); prompt(); continue; }
  if (line.startsWith("/save")) { const out = line.split(/\s+/)[1] ?? "session.json"; writeFileSync(out, JSON.stringify(session.save(), null, 2)); console.log(`saved to ${out}`); prompt(); continue; }
  try {
    const r = await session.turn(line);
    console.log(`\n${spec.bot.name.toLowerCase()}> ${r.reply}`);
    if (r.suggestions.length) console.log(dim(`  suggestions: ${r.suggestions.map((s) => `[${s}]`).join(" ")}`));
    console.log(traceLine(r.trace));
    if (r.ended) { console.log(dim("\n(conversation ended)")); break; }
  } catch (e) {
    console.error(`error: ${(e as Error).message}`);
  }
  prompt();
}
rl.close();
