/**
 * Talk to a bot one message at a time, with the conversation kept in a file between calls.
 * Made for automated testers (scripts, or AI agents playing a user): each call is one turn.
 *
 *   npx tsx scripts/converse.ts start examples/exam-coach.yaml run.json [--state quiz] [--slot topic=cells] [--counter quiz_messages=3]
 *   npx tsx scripts/converse.ts say run.json "I don't know"
 *   npx tsx scripts/converse.ts show run.json
 *
 * Model: --provider claude-cli (default: the local `claude` command, Claude Code), anthropic, openai or offline.
 * Each turn prints the bot's reply, the suggestion buttons and what the engine decided.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anthropicLLM } from "../src/adapters/anthropic.js";
import { llmClassifier } from "../src/adapters/llm-classifier.js";
import { offlineClassifier, offlineLLM } from "../src/adapters/offline.js";
import { openAICompatibleFromEnv } from "../src/adapters/openai-compatible.js";
import { createEngine, type SavedSession, type TurnResult } from "../src/engine/engine.js";
import type { LLMClient, LLMRequest } from "../src/engine/types.js";
import { loadEnvFile } from "../src/env.js";
import { loadSpec } from "../src/load.js";

interface RunFile {
  spec: string;
  provider: string;
  saved: SavedSession;
  log: { user: string; reply: string; answeredIn: string; state: string; decided: string }[];
}

/** The local Claude Code command as the bot's model: one `claude -p` call per request, no tools. */
function claudeCliLLM(): LLMClient {
  const cwd = mkdtempSync(join(tmpdir(), "paddock-llm-")); // empty folder: no project files or settings to pick up
  const run = (args: string[], input: string) =>
    new Promise<string>((resolve, reject) => {
      const p = spawn("claude", args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
      let out = "", err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`claude exited ${code}: ${err || out}`))));
      p.stdin.end(input);
    });
  return {
    async generate(req: LLMRequest) {
      const transcript = req.messages.map((m) => `${m.role === "user" ? "USER" : "ASSISTANT (you)"}: ${m.content}`).join("\n\n");
      const prompt = `Conversation so far:\n\n${transcript || "(no messages yet)"}\n\nRespond now, as the assistant, to the last USER message. Answer only with JSON that matches the schema.`;
      const model = req.purpose === "reply" ? (process.env.CONVERSE_MODEL ?? "sonnet") : (process.env.CONVERSE_CLASSIFIER_MODEL ?? "haiku");
      for (let attempt = 1; ; attempt++) {
        try {
          const raw = await run(
            ["-p", "--model", model, "--system-prompt", req.system, "--json-schema", JSON.stringify(req.schema),
              "--output-format", "json", "--tools", "", "--no-session-persistence", "--strict-mcp-config"],
            prompt,
          );
          const body = JSON.parse(raw) as { structured_output?: unknown; result?: string; is_error?: boolean };
          if (body.is_error) throw new Error(body.result ?? "model error");
          if (body.structured_output !== undefined) return body.structured_output;
          return JSON.parse(body.result ?? "");
        } catch (e) {
          if (attempt >= 3) throw e;
        }
      }
    },
  };
}

function makeEngine(specFile: string, provider: string) {
  loadEnvFile();
  const spec = loadSpec(specFile);
  const llm = provider === "claude-cli" ? claudeCliLLM() : provider === "anthropic" ? anthropicLLM() : provider === "openai" ? openAICompatibleFromEnv() : offlineLLM();
  return { spec, engine: createEngine(spec, { llm, classifier: provider === "offline" ? offlineClassifier() : llmClassifier(llm) }) };
}

function decided(r: TurnResult): string {
  const t = r.trace;
  const fired = (f: typeof t.before) => (!f ? null : f.kind === "return" ? `returned to ${f.to}` : `${f.kind} ${f.id}${f.kind === "trigger" ? ` (via ${f.via})` : ""}`);
  const parts = [`${t.stateBefore} -> answered in ${t.answeredIn} -> next message goes to ${t.stateAfter}`];
  if (t.before) parts.push(`before the reply: ${fired(t.before)}`);
  if (t.after) parts.push(`after the reply: ${fired(t.after)}`);
  if (t.clarified) parts.push("asked a clarifying question instead of guessing");
  if (t.facts.intent) parts.push(`intent ${t.facts.intent} (${t.facts.intentConfidence.toFixed(2)})`);
  if (!t.facts.intent && !t.facts.unsureOf && t.facts.intentConfidence > 0) parts.push(`intent below the threshold (${t.facts.intentConfidence.toFixed(2)}): ignored`);
  if (t.facts.unsureOf) parts.push(`unsure about intent ${t.facts.unsureOf} (${t.facts.intentConfidence.toFixed(2)})`);
  if (t.facts.keywordHits.length) parts.push(`phrases matched: ${t.facts.keywordHits.join(", ")}`);
  if (Object.keys(t.facts.confirmed).length) parts.push(`request check: ${Object.entries(t.facts.confirmed).map(([k, v]) => `${k}=${v}`).join(", ")}`);
  if (t.model?.signals.length) parts.push(`signals: ${t.model.signals.map((s) => `${s.name}=${s.confidence}`).join(", ")}`);
  const updates = Object.entries(t.model?.slotUpdates ?? {});
  if (updates.length) parts.push(`model filled in: ${updates.map(([k, u]) => `${k}=${JSON.stringify(u.value)}${u.inferred ? " (inferred)" : ""}`).join(", ")}`);
  if (t.model?.safetyConcern) parts.push("model reported a safety concern");
  const checklist = Object.entries(t.model?.checklist ?? {});
  if (checklist.length) parts.push(`self-check: ${checklist.map(([k, v]) => `${k}=${v ? "yes" : "no"}`).join(", ")}`);
  if (t.model?.attempts && t.model.attempts > 1) parts.push(`model needed ${t.model.attempts} attempts: ${t.model.problems.join("; ")}`);
  if (t.guards.length) parts.push(`guards: ${t.guards.join("; ")}`);
  parts.push(`slots: ${JSON.stringify(t.slots)}`, `counters: ${JSON.stringify(t.counters)}`);
  return parts.join("\n  ");
}

const [cmd, ...rest] = process.argv.slice(2);
const flagValues = (name: string) => rest.flatMap((a, i) => (rest[i - 1] === name ? [a] : []));
const pairs = (name: string) => Object.fromEntries(flagValues(name).map((a) => { const [k, ...v] = a.split("="); return [k, v.join("=")]; }));
const parseScalar = (v: string) => (v === "true" ? true : v === "false" ? false : v === "null" ? null : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v);

if (cmd === "start") {
  const [specFile, runFile] = rest;
  const provider = flagValues("--provider")[0] ?? "claude-cli";
  const { spec, engine } = makeEngine(specFile, provider);
  const session = engine.start({
    state: flagValues("--state")[0],
    slots: Object.fromEntries(Object.entries(pairs("--slot")).map(([k, v]) => [k, parseScalar(v)])),
    counters: Object.fromEntries(Object.entries(pairs("--counter")).map(([k, v]) => [k, Number(v)])),
    turnsInState: flagValues("--turns-in-state")[0] ? Number(flagValues("--turns-in-state")[0]) : undefined,
  });
  const file: RunFile = { spec: specFile, provider, saved: session.save(), log: [] };
  writeFileSync(runFile, JSON.stringify(file, null, 2));
  console.log(`${spec.bot.name}, starting in step "${session.context.state}" (model: ${provider})`);
  if (session.history[0]?.role === "assistant") console.log(`\nBOT: ${session.history[0].content}`);
  const sugg = spec.states[session.context.state]?.suggestions ?? [];
  if (sugg.length) console.log(`SUGGESTIONS: ${sugg.map((s) => `[${s}]`).join(" ")}`);
} else if (cmd === "say") {
  const [runFile, message] = rest;
  const file = JSON.parse(readFileSync(runFile, "utf8")) as RunFile;
  if (file.saved.ended) { console.log("The conversation has ended. Start a new one."); process.exit(1); }
  const { engine } = makeEngine(file.spec, file.provider);
  const session = engine.restore(file.saved);
  const r = await session.turn(message);
  const d = decided(r);
  file.saved = session.save();
  file.log.push({ user: message, reply: r.reply, answeredIn: r.answeredIn, state: r.state, decided: d });
  writeFileSync(runFile, JSON.stringify(file, null, 2));
  console.log(`BOT: ${r.reply}`);
  if (r.suggestions.length) console.log(`SUGGESTIONS: ${r.suggestions.map((s) => `[${s}]`).join(" ")}`);
  console.log(`\nENGINE:\n  ${d}`);
  if (r.ended) console.log("\n(the conversation has ended)");
} else if (cmd === "show") {
  const file = JSON.parse(readFileSync(rest[0], "utf8")) as RunFile;
  for (const [i, t] of file.log.entries()) console.log(`--- turn ${i + 1}\nUSER: ${t.user}\nBOT: ${t.reply}\nENGINE:\n  ${t.decided}\n`);
} else {
  console.error("usage: converse.ts start <spec.yaml> <run.json> [--provider claude-cli|anthropic|openai|offline] [--state id] [--slot k=v] [--counter k=n] [--turns-in-state n]\n       converse.ts say <run.json> \"message\"\n       converse.ts show <run.json>");
  process.exit(2);
}
