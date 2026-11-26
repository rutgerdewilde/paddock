<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/paddock-dark.svg">
    <img src="assets/paddock.svg" alt="Paddock" width="360">
  </picture>
</h1>

**A Deterministic Shell for LLM chatbots.** The LLM reports, the code decides.

A language model is free and creative, but on its own it drifts: it skips steps, ignores instructions and decides where a conversation goes. Paddock keeps it in a paddock. You describe a bot in one YAML file: its steps, the information it keeps, the ways out of each step, and its safety checks. A fixed engine owns the conversation and every move between steps. The model only writes the replies and reports what it noticed (signals, information, a safety concern) through structured output. The code decides what to do with that.

Paddock has three parts:

- **The spec language** (`src/schema.ts`): one YAML file describes one bot.
- **The engine** (`src/engine/`, on XState v5): runs a spec directly, with adapters for Claude, any OpenAI-compatible API, or an offline mode.
- **Paddock Studio** (`studio/`, `src/studio/`): a local web app where people without programming experience design, check and test bots with forms instead of YAML. It was first designed for workshops with domain experts, and works just as well on your own.

A checker and a linter (`src/check.ts`, `src/lint/`) find design mistakes before anyone talks to the bot, and every spec can carry its own test scenarios.

## Quick start

```bash
npm install
npm run studio
```

The studio prints an address for your laptop and one for other laptops on the same network. Create a bot from scratch or start from one of the examples.

From the terminal:

```bash
npm run check -- examples/bike-shop.yaml              # validate a spec
npm run lint -- examples/interview-practice.yaml      # design mistakes (add --notes, --llm, --json)
npm run scenarios -- examples/interview-practice.yaml # run the spec's own test scenarios
npm run chat -- examples/bike-shop.yaml --offline     # chat without a model
npm run chat -- examples/bike-shop.yaml               # chat with the model from .env
npm run diagram -- examples/interview-practice.yaml   # Mermaid state diagram
npm test                                              # unit tests
```

Chat options: `--state roleplay_playing --slot role="junior data analyst"` starts mid-conversation. In the chat: `/state`, `/slots`, `/trace`, `/save file.json`, `/quit`.

For automated testing, `scripts/converse.ts` talks to a bot one message per call and keeps the conversation in a file, so a script or an AI agent can play the user and check every decision:

```bash
npx tsx scripts/converse.ts start examples/exam-coach.yaml run.json --provider anthropic   # or openai, offline, claude-cli
npx tsx scripts/converse.ts say run.json "I don't know"
npx tsx scripts/converse.ts show run.json
```

`--provider claude-cli` uses a local Claude Code installation (`claude -p`) as the bot's model, for testing without an API key.

## Examples

| File | What it shows |
| --- | --- |
| `examples/bike-shop.yaml` | Sprocket, customer support for a bike shop: buying a bike, repairs, warranty claims, prices, opening hours and online orders, with a handover to a colleague. Built around the classic chatbot failures: it can't be talked into a price or a "legally binding" deal, never invents warranty terms (the shop's own texts are fixed text), refuses to remove an e-bike's speed limit, stays professional, and gives fixed safety instructions for a smoking battery. The prices and hours in it are examples to replace. |
| `examples/interview-practice.yaml` | An interview coach with every part of the spec language: rules a step can switch off, a mock interview where the bot plays the interviewer, a counter, intents and phrases, safety and boundary checks, extra instructions and eight test scenarios. |
| `examples/exam-coach.yaml` | A study partner that quizzes students before an exam. Shows a number the model fills in that picks the next step (exam today), a counter that ends a quiz round, a fallback when the intake takes too long, a rule no step can switch off (academic integrity), a boundary that checks whether "essay" is a request or context, and safety with the model's own audit. |
| `examples/cafe-practice.yaml` | French practice in a café: the bot plays the waiter. Shows a character step that switches off two rules, extra instructions on counters (`lte`, `equals`, `gte`) and on the level and scene (`equals`, `not_equals`, `not`), a one-turn hint step opened by phrases at the start of a message, a way out that sets information, and a safety check that stays until the learner chooses to go on. |

Together, the examples use every part of the spec language except `custom` guards, which need code from the app that runs the bot.

## Paddock Studio

```bash
npm run studio
```

Every bot is one YAML file in `workspace/` (not committed), saved automatically a moment after typing stops. The last save wins, so two people shouldn't edit the same bot at once. You can also edit, check, test and chat with these files from the terminal.

What you can do:

- **Sections** for every part of the spec: the bot, steps, phrases, intents, information, general rules, safety and boundaries, extra instructions, tests, try it, and the raw file for anything the forms don't cover.
- **Steps with their ways out.** The ways out are listed under the step they leave, in the order they're checked, as "Go to … when …". Drag them, or use the arrows, to change the order. A condition builder works in plain words. Renaming anything renames it everywhere it's used.
- **The map.** Steps are stations, ways out are lines; the line colour says what moves the conversation (the user, the model, a count, safety). Click a station to open it.
- **The checker.** Every save runs the schema check and the linter; messages say what's wrong, why it matters and how to fix it, and link to the place.
- **A phrase tester.** Type a message and see which phrase lists match, exactly as the bot will decide.
- **The safety pack.** One click adds safety phrases, two safety checks and a safety step with fixed emergency text and filters for numbers and contact details. Add vetted helplines for your country.
- **Tests** that run without a model and show which pass.
- **Try it.** Chat with the bot as it was last saved: speech bubbles, suggestion chips, fixed text set apart and pinned at the top, "Change this message" to go back and try another answer, and Export to save the conversation as Markdown. Next to each answer, "Why this answer?" shows which step answered, which way out or safety check fired and why, what the reply checks removed, what the bot noticed and what information it keeps.
- **A chat-only page per bot** (`#/chat/<bot>`, linked from Try it) for testers: just the conversation, also on a phone.

The chat uses the model from `.env` (or your shell): an OpenAI-compatible API when `SHELL_BASE_URL` is set, otherwise Claude when `ANTHROPIC_API_KEY` is set, otherwise the OpenAI-compatible API when only `SHELL_MODEL` is set, otherwise offline mode with placeholder replies. Force one with `SHELL_PROVIDER=anthropic|openai|offline`. The studio prints which model it uses when it starts. Conversations are kept in memory only and stop after `SHELL_MAX_TURNS` messages (default 100), so a shared link can't run up the bill.

Options: `PORT=8080 npm run studio`, `SHELL_WORKSPACE=/path/to/folder npm run studio`. When the code changes, the server restarts itself and the page reloads; the live reload uses the next port up (5174), so allow both ports if other laptops connect.

The studio has no login: run it on your own laptop or a trusted network. Putting it online needs access control and cost limits first.

`scripts/studio-walkthrough.cjs` drives the studio in a browser the way someone building a bot would. It needs Playwright (`npm i -D playwright && npx playwright install chromium`) and a running studio.

## How a turn runs

```
user message
  │  TURN_START       counters of the current state +1, turns_in_state +1
  │  facts            keyword sets, intent classification, confirm checks
  │  USER_MESSAGE     → machine: triggers, then transitions before the reply (first match wins);
  │                     the count moves to the step that will answer
  │  (unsure intent with on_unsure: ask → clarifying question, no model call)
  │  prompt           global rules (minus overrides) + state instruction + active overlays
  │  model            JSON reply matching a schema generated from the state; no next-state field
  │  guards           cleaners + checks; one retry with feedback; then fallbacks
  │  APPLY_UPDATES    slot values the model may fill: what the step collects, or what is still empty
  │  AFTER_REPLY      → machine: return after a trigger, LLM safety audit, transitions after the reply
  ▼  trace
```

The XState machine is generated from the spec (`compileMachine`). Each state's handlers are an ordered array, so XState's "first passing guard wins" is exactly the spec's priority order. The model's output reaches the machine only as facts: signals it is allowed to emit, slot values, and a safety concern.

When conditions are checked:
- **Before the reply:** conditions on what the user says (phrases, intents), counters and turns are checked before the model answers.
- **After the reply:** a model judgement ("signal") is checked after it.
- **Both:** information the model collects ("is known", or the value of information the model fills in) is checked both before and after, because the model fills it in while replying.

A message counts in the step that answers it (`count` on a step). A hint request in the middle of a scene counts as a hint, not as a scene line, and a crisis message answered by the safety step doesn't count as the next answer in a quiz. Counters are raised before anything is checked, so `counter: { gte: 8 }` fires on the eighth message in the step.

## Using it in an app

```ts
import { createEngine } from "./src/engine/engine.js";
import { anthropicLLM } from "./src/adapters/anthropic.js";
import { llmClassifier } from "./src/adapters/llm-classifier.js";
import { loadSpec } from "./src/load.js";

const spec = loadSpec("examples/bike-shop.yaml");
const llm = anthropicLLM();
const engine = createEngine(spec, { llm, classifier: llmClassifier(llm) });

const session = engine.start();
const r = await session.turn("My gears skip when I ride uphill");
r.reply; r.suggestions; r.state; r.trace;

const saved = session.save();          // JSON-safe: store it per conversation
const again = engine.restore(saved);
```

Any model works: see Providers.

## The linter

`check` answers "does the engine understand this spec?". `lint` answers "will the bot behave the way its designers think?". Every issue says what is wrong, why it matters and how to fix it, in plain language.

| Rule | Finds |
| --- | --- |
| `no-exit`, `no-user-exit`, `exit-only-by-ending` | Steps users can't leave, or only by ending the conversation |
| `skipped-step` | A start step whose way out is always true, so it never answers |
| `overlap` | A message meant for one way out is caught by a higher-priority one going elsewhere (tested with the keyword phrases and examples) |
| `shadowed` | Ways out below an unconditional one, which can never fire |
| `restart-keeps-context` | Going back to the start without deciding what to forget |
| `exact-text` | Comparing free text the model writes with an exact sentence |
| `unused-signal`, `counter-*`, `slot-never-set`, `max-turns-not-enforced` | Parts that are declared but do nothing |
| `broad-phrase`, `intent-confusion` | Keywords that match far more than intended; intents whose examples look like another's |
| `unknown-reference` | Instructions that mention fields or ids the spec doesn't have |
| `safety-*` | No safety trigger, no fixed hotline text, no number filter, safety switched off in some steps |
| `contradiction`, `overlay-irrelevant` (with `--llm`) | Instructions in one step that can't both be followed; extra instructions about things a step doesn't have |

`test/lint.test.ts` puts known design mistakes back into the clean examples, one at a time, and requires the linter to flag each; on the clean examples it must stay quiet.

## API keys

Copy `.env.example` to `.env` and fill in your key. The chat and the studio read `.env` from the folder you run them in; variables already set in your shell take priority. `.env` is in `.gitignore`, so it isn't committed.

```bash
cp .env.example .env
# edit .env: ANTHROPIC_API_KEY=sk-ant-..., or SHELL_BASE_URL / SHELL_MODEL for another provider
npm run chat -- examples/bike-shop.yaml
```

## Providers

The engine needs one thing from a model: `LLMClient.generate({ purpose, system, messages, schema })`, returning JSON that matches `schema`. The same client also does intent classification and confirm checks through `llmClassifier(llm)`.

| Provider | Chat flag | Environment |
| --- | --- | --- |
| Claude API | `--provider anthropic` (default when `ANTHROPIC_API_KEY` is set) | `ANTHROPIC_API_KEY`, optional `SHELL_MODEL`, `SHELL_CLASSIFIER_MODEL` |
| Any OpenAI-compatible API | `--provider openai` | `SHELL_MODEL` (required), `SHELL_BASE_URL` (default `https://api.openai.com/v1`), `SHELL_API_KEY` or `OPENAI_API_KEY`, optional `SHELL_CLASSIFIER_MODEL`, `SHELL_API` (`chat` or `responses`), `SHELL_PATH`, `SHELL_JSON_MODE` |
| Offline | `--offline` | none |

Examples for OpenAI-compatible servers (fill in the model your provider offers):

```bash
# Mistral
SHELL_BASE_URL=https://api.mistral.ai/v1 SHELL_API_KEY=... SHELL_MODEL=<model> npm run chat -- examples/bike-shop.yaml --provider openai

# Ollama on your own machine (no key needed)
SHELL_BASE_URL=http://localhost:11434/v1 SHELL_MODEL=<model> npm run chat -- examples/bike-shop.yaml --provider openai
```

**OpenAI's Responses API.** If the server answers a chat-completions request with OpenAI's "this parameter has moved to text.format" error (typically a proxy that forwards to `/v1/responses`), the adapter switches to the Responses format on the same URL and stays there for the session. Set `SHELL_API=responses` to start in that format; it then posts to `<SHELL_BASE_URL>/responses`. Set `SHELL_PATH=` (empty) to post to `SHELL_BASE_URL` exactly, or `SHELL_PATH=/something` for another path. Responses requests are sent with `store: false`, so OpenAI doesn't keep the conversations.

`SHELL_JSON_MODE=json_object` is for servers that don't support `response_format: json_schema`: the schema then goes into the system prompt instead. Strict mode is off because the response schema has optional fields. Whatever the model returns, the engine validates it; anything outside the contract is dropped and shown in the trace.

In code:

```ts
import { openAICompatibleLLM } from "./src/adapters/openai-compatible.js";
import { llmClassifier } from "./src/adapters/llm-classifier.js";

const llm = openAICompatibleLLM({ baseUrl: "https://api.mistral.ai/v1", apiKey: process.env.MISTRAL_API_KEY, model: "<model>" });
const engine = createEngine(spec, { llm, classifier: llmClassifier(llm) });
```

## Files

| Path | What it does |
| --- | --- |
| `src/schema.ts` | The spec language as a zod schema |
| `src/check.ts` | Structure, reference and keyword-set checks |
| `src/load.ts` | Parse + validate + check, throws on errors |
| `src/engine/machine.ts` | Spec → XState machine |
| `src/engine/engine.ts` | `createEngine(spec, { llm, classifier })`, sessions, the turn loop, save/restore |
| `src/engine/prompt.ts` | Prompt assembly, response schema, output validation |
| `src/engine/guards.ts` | Output guards |
| `src/engine/conditions.ts` | Condition evaluation |
| `src/adapters/offline.ts` | Deterministic classifier (word overlap with examples) and scripted LLM |
| `src/adapters/anthropic.ts` | Claude API adapter (forced tool call for JSON) |
| `src/adapters/openai-compatible.ts` | Adapter for OpenAI-format APIs, chat completions and Responses (OpenAI, Mistral, Azure, Ollama, LM Studio, proxies) |
| `src/adapters/llm-classifier.ts` | Intent classification and confirm checks with any LLM client |
| `src/scenarios.ts` | Runs a spec's `tests` |
| `src/lint/` | The linter: rules, the LLM contradiction check, the CLI |
| `src/match.ts` | Keyword matching, shared by the engine, the linter and the studio |
| `src/studio/` | The studio's server (API, workspace files, chat sessions) and the safety pack |
| `studio/` | The studio's web app (React, Vite, Mermaid) |
| `src/chat.ts` | Terminal chat with a live trace |
| `src/diagram.ts` | Mermaid diagram from a spec |
| `examples/` | Example bots |

## Test scenario semantics

`expect.state` is the state that **answered** the message. A trigger with `then: return` answers in its own state and goes back afterwards.

## Safety

The safety pack and the safety steps in the examples are a starting point for prototypes, not a validated safeguard. Phrases, helplines and the safety step's wording need to be reviewed with experts for your audience and country before a bot is used with real people.

## Status

- Offline: all example scenarios and 87 tests pass.
- The `--llm` contradiction check is tested with a stand-in model only.
- The OpenAI-compatible adapter is tested against a local stand-in server and has been used with an OpenAI-compatible proxy.
- The Claude adapter has not yet been tested end to end against the API. Model ids default to `claude-sonnet-5-5` for replies and `claude-haiku-5-5` for classification; override with `SHELL_MODEL` and `SHELL_CLASSIFIER_MODEL`.
- `max_turns` on a state is not enforced; use a `turns_in_state` way out. The linter flags the difference.

## Licence and citation

Paddock is released under the Apache License 2.0 (see `LICENSE` and `NOTICE`). If you use Paddock or the Deterministic Shell pattern in your work, please cite it: see `CITATION.cff`, or use GitHub's "Cite this repository" button.

Paddock was created by Rutger De Wilde at Odisee University of Applied Sciences.
