/**
 * The studio: a local web app for designing bots without writing YAML.
 *
 *   npm run studio            # http://localhost:5173, and the address for other laptops on the network
 *   PORT=8080 npm run studio
 *
 * Each bot is one YAML file in workspace/. The last save wins, so two people shouldn't edit the same bot at once.
 * The server reuses the checker, the linter and the scenario runner, so what the screen
 * shows is exactly what `npm run lint` and `npm run scenarios` say.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import type { ZodIssue } from "zod";
import { SpecSchema } from "../schema.js";
import { lint, type LintIssue } from "../lint/lint.js";
import { runScenarios } from "../scenarios.js";
import { addSafetyPack, blankBot, SAFETY_PACK } from "./packs.js";
import { ChatError, playground } from "./playground.js";
import { loadEnvFile } from "../env.js";

const ROOT = resolve(import.meta.dirname, "../..");
export const WORKSPACE = resolve(process.env.SHELL_WORKSPACE ?? join(ROOT, "workspace"));

const slug = (name: string) =>
  name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "bot";
const fileOf = (id: string) => {
  if (!/^[a-z0-9-]+$/.test(id)) throw new HttpError(400, "That bot name can't be used as a file name.");
  return join(WORKSPACE, `${id}.yaml`);
};

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

// ---------------------------------------------------------------------------
// Turning schema errors into sentences anyone understands, without knowing the spec language
// ---------------------------------------------------------------------------

/** The labels the forms show, so a message names the field the way the screen does. */
const LABELS: Record<string, string> = {
  name: "Name", language: "Language", purpose: "What the bot is for", audience: "Who it is for", tone: "Tone", opening: "Opening message",
  start_state: "The conversation starts in", description: "What happens in this step", instruction: "Instruction for the model",
  text: "Rule text", phrases: "Phrases", examples: "Examples", question: "Self-check question", reason: "Why the rule doesn't apply",
  to: "Go to", goto: "Go to", user: "The user says", clarify_question: "The question", values: "Possible values",
};

/** What a value inside a condition is, by the part of the condition it sits in. */
const CONDITION_PART: Record<string, string> = { signal: "Signal", keywords: "Phrase list", intent: "Intent", slot: "Information", counter: "Counter", slots_filled: "Information" };

function valueAt(draft: unknown, path: (string | number)[]): unknown {
  return path.reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string | number, unknown>)[k] : undefined), draft);
}

function friendly(i: ZodIssue, draft?: unknown): LintIssue {
  const path = i.path.join(".");
  const key = String(i.path.at(-1) ?? "");
  const part = [...i.path].reverse().find((p) => typeof p === "string" && CONDITION_PART[p]) as string | undefined;
  const field = (key === "name" && part ? CONDITION_PART[part] : undefined) ?? (CONDITION_PART[key] && key !== "name" ? CONDITION_PART[key] : undefined) ?? LABELS[key] ?? key;
  const value = draft === undefined ? undefined : valueAt(draft, i.path);
  let message = i.message;
  let fix = "Correct the value.";
  if (i.code === "too_small" && i.type === "string") { message = `"${field}" is empty.`; fix = "Fill it in."; }
  else if (i.code === "too_small" && i.type === "array") { message = `"${field}" needs at least ${i.minimum} item${Number(i.minimum) > 1 ? "s" : ""}.`; fix = "Add more."; }
  else if (i.code === "invalid_type" && i.received === "undefined") { message = `"${field}" is missing.`; fix = "Fill it in."; }
  else if (i.code === "invalid_string" && value === "") { message = `"${field}" is empty.`; fix = part ? "Choose one in the list." : "Fill it in."; }
  else if (i.code === "invalid_string" && /letter/.test(i.message)) { message = `"${field}" can only use lowercase letters, digits and underscores.`; fix = "Rename it, for example my_step."; }
  else if (i.code === "unrecognized_keys") { message = `Unknown field${i.keys.length > 1 ? "s" : ""}: ${i.keys.join(", ")}.`; fix = "Remove it; the spec doesn't use it."; }
  else if (i.code === "invalid_union") { message = `This condition or guard isn't complete.`; fix = "Choose a type and fill in its fields."; }
  return { rule: "schema", severity: "error", where: path, message, why: "The bot can't run until this is fixed.", fix };
}

export async function assess(draft: unknown): Promise<{ valid: boolean; issues: LintIssue[] }> {
  const parsed = SpecSchema.safeParse(draft);
  if (!parsed.success) return { valid: false, issues: parsed.error.issues.map((i) => friendly(i, draft)) };
  return { valid: true, issues: await lint(parsed.data) };
}

/** Fills in defaults so the forms always have every field, without failing on incomplete drafts. */
function normalise(draft: unknown): unknown {
  const parsed = SpecSchema.safeParse(draft);
  return parsed.success ? parsed.data : draft;
}

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

function listBots() {
  if (!existsSync(WORKSPACE)) return [];
  return readdirSync(WORKSPACE)
    .filter((f) => f.endsWith(".yaml"))
    .map((f) => {
      const id = f.replace(/\.yaml$/, "");
      let name = id;
      try { name = (parse(readFileSync(join(WORKSPACE, f), "utf8")) as { bot?: { name?: string } })?.bot?.name || id; } catch { /* keep id */ }
      return { id, name, updated: statSync(join(WORKSPACE, f)).mtimeMs };
    })
    .sort((a, b) => b.updated - a.updated);
}

function readBot(id: string) {
  const file = fileOf(id);
  if (!existsSync(file)) throw new HttpError(404, "This bot doesn't exist (any more).");
  const yaml = readFileSync(file, "utf8");
  return { yaml, draft: normalise(parse(yaml)) };
}

function writeBot(id: string, draft: unknown) {
  mkdirSync(WORKSPACE, { recursive: true });
  writeFileSync(fileOf(id), stringify(draft, { lineWidth: 0 }));
}

/** Example bots in examples/ that a new bot can start from. */
const EXAMPLES = ["bike-shop", "exam-coach", "cafe-practice", "interview-practice"];

function createBot(name: string, template: string) {
  if (!name.trim()) throw new HttpError(400, "Give the bot a name.");
  let id = slug(name);
  for (let n = 2; existsSync(fileOf(id)); n++) id = `${slug(name)}-${n}`;
  let draft: unknown;
  if (template === "blank") draft = blankBot(name.trim());
  else if (EXAMPLES.includes(template)) {
    draft = parse(readFileSync(join(ROOT, "examples", `${template}.yaml`), "utf8"));
    (draft as { bot: { name: string } }).bot.name = name.trim();
  } else throw new HttpError(400, `Unknown template "${template}".`);
  writeBot(id, draft);
  return id;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

async function body(req: IncomingMessage): Promise<any> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new HttpError(400, "The request isn't valid JSON."); }
}

const send = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
};

/** Conversations with the bots, for the try-it screen and the chat-only page. */
export const chats = playground();

export async function api(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://x");
  if (!url.pathname.startsWith("/api/")) return false;
  const parts = url.pathname.split("/").filter(Boolean).slice(1); // after "api"
  try {
    if (req.method === "GET" && parts[0] === "bots" && parts.length === 1) return send(res, 200, listBots()), true;
    if (req.method === "POST" && parts[0] === "bots" && parts.length === 1) {
      const { name, template = "blank" } = await body(req);
      return send(res, 201, { id: createBot(String(name ?? ""), String(template)) }), true;
    }
    if (parts[0] === "bots" && parts.length === 2) {
      const id = parts[1];
      if (req.method === "GET") {
        const { yaml, draft } = readBot(id);
        return send(res, 200, { id, yaml, draft, ...(await assess(draft)) }), true;
      }
      if (req.method === "PUT") {
        const { draft, yaml } = await body(req);
        let next = draft;
        if (typeof yaml === "string") {
          try { next = parse(yaml); } catch (e) { throw new HttpError(400, `The YAML can't be read: ${(e as Error).message.split("\n")[0]}`); }
        }
        if (!next || typeof next !== "object") throw new HttpError(400, "Nothing to save.");
        writeBot(id, next);
        return send(res, 200, { id, draft: normalise(next), ...(await assess(next)) }), true;
      }
    }
    if (req.method === "POST" && parts[0] === "bots" && parts[2] === "tests") {
      const { draft } = readBot(parts[1]);
      const parsed = SpecSchema.safeParse(draft);
      if (!parsed.success) throw new HttpError(400, "Fix the errors first; the tests need a complete bot.");
      return send(res, 200, await runScenarios(parsed.data)), true;
    }
    // Chat: start a conversation with the bot as it was last saved, then send messages to it.
    if (req.method === "POST" && parts[0] === "bots" && parts[2] === "chat" && parts.length === 3) {
      const { draft } = readBot(parts[1]);
      const parsed = SpecSchema.safeParse(draft);
      if (!parsed.success) throw new HttpError(400, "Fix the errors first; you can only chat with a complete bot.");
      return send(res, 201, chats.start(parts[1], parsed.data)), true;
    }
    if (parts[0] === "chat" && parts.length >= 2) {
      const id = parts[1];
      if (req.method === "POST" && parts.length === 2) {
        const { message } = await body(req);
        return send(res, 200, await chats.send(id, String(message ?? ""))), true;
      }
      if (req.method === "POST" && parts[2] === "rewind") {
        const { turn } = await body(req);
        return send(res, 200, chats.rewind(id, Number(turn))), true;
      }
      if (req.method === "DELETE" && parts.length === 2) return chats.stop(id), send(res, 200, {}), true;
    }
    if (req.method === "GET" && parts[0] === "model") return send(res, 200, chats.model()), true;
    if (req.method === "POST" && parts[0] === "packs" && parts[1] === "safety") {
      const { draft } = await body(req);
      const result = addSafetyPack(draft);
      return send(res, 200, { ...result, note: SAFETY_PACK.note }), true;
    }
    throw new HttpError(404, "Unknown address.");
  } catch (e) {
    const status = e instanceof HttpError || e instanceof ChatError ? e.status : 500;
    send(res, status, { error: (e as Error).message });
    return true;
  }
}

// ---------------------------------------------------------------------------
// Start: API + the web app through Vite (no build step needed)
// ---------------------------------------------------------------------------

export async function startStudio(port = Number(process.env.PORT ?? 5173), host = process.env.HOST ?? "0.0.0.0") {
  loadEnvFile();
  const { createServer: createVite } = await import("vite");
  const vite = await createVite({
    root: join(ROOT, "studio"),
    configFile: join(ROOT, "studio", "vite.config.ts"),
    server: { middlewareMode: true, hmr: { port: port + 1 } },
    appType: "spa",
    logLevel: "warn",
  });
  const server = createServer(async (req, res) => {
    if (await api(req, res)) return;
    vite.middlewares(req, res, () => { res.statusCode = 404; res.end(); });
  });
  await new Promise<void>((r) => server.listen(port, host, r));
  const lan = Object.values(networkInterfaces()).flat().find((n) => n && n.family === "IPv4" && !n.internal)?.address;
  let model: string;
  try { model = chats.model().label; } catch (e) { model = `not available: ${(e as Error).message}`; }
  console.log(`Studio running.\n  On this laptop:     http://localhost:${port}\n${lan ? `  For other laptops:  http://${lan}:${port}\n` : ""}  Bots are saved in:  ${WORKSPACE}\n  Chat model:         ${model}`);
  return { server, vite };
}

if (process.argv[1]?.endsWith("server.ts")) await startStudio();
