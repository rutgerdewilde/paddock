/**
 * npx tsx src/lint/cli.ts <spec.yaml> [--llm] [--json] [--notes]
 *
 *   --llm    also ask a model about contradicting instructions (uses the chat's provider settings)
 *   --notes  show notes, not only errors and warnings
 *   --json   machine-readable output
 *
 * Exit code 1 when there are errors.
 */
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { anthropicLLM } from "../adapters/anthropic.js";
import { openAICompatibleFromEnv } from "../adapters/openai-compatible.js";
import { loadEnvFile } from "../env.js";
import { SpecSchema } from "../schema.js";
import { contradictionCheck } from "./contradictions.js";
import { lint, type LintIssue } from "./lint.js";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
if (!file) { console.error("usage: tsx src/lint/cli.ts <spec.yaml> [--llm] [--notes] [--json]"); process.exit(2); }

loadEnvFile();
const parsed = SpecSchema.safeParse(parse(readFileSync(file, "utf8")));
if (!parsed.success) {
  for (const i of parsed.error.issues) console.log(`error    ${i.path.join(".")}: ${i.message}`);
  process.exit(1);
}

let extra;
if (args.includes("--llm")) {
  const provider = process.env.SHELL_PROVIDER ?? (process.env.ANTHROPIC_API_KEY ? "anthropic" : "openai");
  const llm = provider === "anthropic" ? anthropicLLM() : openAICompatibleFromEnv();
  extra = contradictionCheck(llm);
}

const all = await lint(parsed.data, { extra });
const shown = args.includes("--notes") ? all : all.filter((i) => i.severity !== "note");

if (args.includes("--json")) {
  console.log(JSON.stringify(shown, null, 2));
} else {
  const colour: Record<LintIssue["severity"], string> = { error: "\x1b[31m", warning: "\x1b[33m", note: "\x1b[36m" };
  for (const i of shown) {
    console.log(`${colour[i.severity]}${i.severity}\x1b[0m  ${i.where}`);
    console.log(`  ${i.message}`);
    if (i.examples?.length) console.log(`  e.g. ${i.examples.map((e) => JSON.stringify(e)).join(", ")}`);
    console.log(`  Why: ${i.why}`);
    console.log(`  Fix: ${i.fix}\n`);
  }
  const count = (s: LintIssue["severity"]) => all.filter((i) => i.severity === s).length;
  const hidden = all.length - shown.length;
  console.log(`${file}: ${count("error")} errors, ${count("warning")} warnings, ${count("note")} notes${hidden ? ` (${hidden} notes hidden, use --notes)` : ""}`);
}
process.exit(all.some((i) => i.severity === "error") ? 1 : 0);
