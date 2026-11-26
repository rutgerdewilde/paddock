import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { llmClassifier } from "../src/adapters/llm-classifier.js";
import { extractJson, openAICompatibleFromEnv, openAICompatibleLLM, responsesText } from "../src/adapters/openai-compatible.js";
import { createEngine } from "../src/engine/engine.js";
import { loadSpec } from "../src/load.js";

type Captured = { url: string; headers: IncomingMessage["headers"]; body: any };

/** A tiny stand-in for an OpenAI-compatible server. `answer` decides the message content. */
async function fakeServer(answer: (body: any, url: string) => string | { status: number; text: string } | { json: unknown }) {
  const requests: Captured[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push({ url: req.url ?? "", headers: req.headers, body });
    const a = answer(body, req.url ?? "");
    if (typeof a !== "string" && "json" in a) { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(a.json)); return; }
    if (typeof a !== "string") { res.writeHead(a.status).end(a.text); return; }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message: { role: "assistant", content: a } }] }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, requests, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const example = loadSpec("examples/interview-practice.yaml");

test("a full turn through an OpenAI-compatible API: request shape, signal, transition", async () => {
  const srv = await fakeServer((body) => {
    const system: string = body.messages[0].content;
    if (system.startsWith("Classify")) return JSON.stringify({ intent: "none", confidence: 0 });
    return JSON.stringify({
      reply: "So you're preparing for a data analyst interview. What makes behavioural questions hard?",
      signals: [{ name: "ready_for_next_step", confidence: 0.9 }],
      slot_updates: {
        role: { value: "junior data analyst", inferred: false },
        focus: { value: "behavioural questions", inferred: false },
        experience: { value: "two internships", inferred: false },
      },
      checklist: { one_question_only: true, within_word_limit: true },
      checklist_confidence: 0.9,
      safety_concern: false,
    });
  });
  try {
    const llm = openAICompatibleLLM({ baseUrl: srv.baseUrl, apiKey: "test-key", model: "reply-model", classifierModel: "small-model" });
    const engine = createEngine(example, { llm, classifier: llmClassifier(llm) });
    const r = await engine.start().turn("I have a data analyst interview and struggle with behavioural questions");

    assert.equal(r.answeredIn, "intake");
    assert.equal(r.state, "choose_practice");
    assert.match(r.reply, /behavioural questions/);

    const [classify, reply] = srv.requests;
    assert.equal(classify.body.model, "small-model");
    assert.equal(reply.body.model, "reply-model");
    assert.equal(reply.headers.authorization, "Bearer test-key");
    assert.equal(reply.body.messages[0].role, "system");
    assert.match(reply.body.messages[0].content, /Current step: Find out the role/);
    assert.equal(reply.body.messages.at(-1).content, "I have a data analyst interview and struggle with behavioural questions");
    assert.equal(reply.body.response_format.type, "json_schema");
    assert.equal(reply.body.response_format.json_schema.strict, false);
    assert.deepEqual(reply.body.response_format.json_schema.schema.properties.signals.items.properties.name.enum, ["ready_for_next_step"]);
  } finally {
    await srv.close();
  }
});

test("json_object mode puts the schema in the system prompt", async () => {
  const srv = await fakeServer(() => JSON.stringify({ reply: "Hello" }));
  try {
    const llm = openAICompatibleLLM({ baseUrl: srv.baseUrl, model: "local", jsonMode: "json_object" });
    const out = await llm.generate({ purpose: "reply", system: "Be brief.", messages: [{ role: "user", content: "Hi" }], schema: { type: "object", properties: { reply: { type: "string" } } } });
    assert.deepEqual(out, { reply: "Hello" });
    const req = srv.requests[0];
    assert.deepEqual(req.body.response_format, { type: "json_object" });
    assert.match(req.body.messages[0].content, /matching this JSON Schema/);
    assert.equal(req.headers.authorization, undefined, "no key, no auth header (local servers)");
  } finally {
    await srv.close();
  }
});

test("the classifier works through the same adapter", async () => {
  const srv = await fakeServer(() => JSON.stringify({ intent: "stop_roleplay", confidence: 0.85 }));
  try {
    const classifier = llmClassifier(openAICompatibleLLM({ baseUrl: srv.baseUrl, model: "m" }));
    const r = await classifier.classify({
      message: "I want to stop the mock interview",
      candidates: [{ id: "stop_roleplay", description: "stop", examples: ["stop the roleplay"], counter_examples: [] }],
      history: [],
    });
    assert.deepEqual(r, { intent: "stop_roleplay", confidence: 0.85 });
    assert.deepEqual(srv.requests[0].body.response_format.json_schema.schema.properties.intent.enum, ["stop_roleplay", "none"]);
  } finally {
    await srv.close();
  }
});

test("errors are reported with status and body", async () => {
  const srv = await fakeServer(() => ({ status: 401, text: "invalid api key" }));
  try {
    const llm = openAICompatibleLLM({ baseUrl: srv.baseUrl, model: "m" });
    await assert.rejects(() => llm.generate({ purpose: "reply", system: "", messages: [], schema: {} }), /401: invalid api key/);
  } finally {
    await srv.close();
  }
});

test("a reply in code fences or with text around it is still parsed", () => {
  assert.deepEqual(extractJson('```json\n{"reply":"Hi"}\n```'), { reply: "Hi" });
  assert.deepEqual(extractJson('Sure! {"reply":"Hi"} Hope that helps.'), { reply: "Hi" });
  assert.throws(() => extractJson("no json here"), /did not return JSON/);
});

test("config from environment variables", () => {
  assert.throws(() => openAICompatibleFromEnv({}), /SHELL_MODEL/);
  assert.throws(() => openAICompatibleFromEnv({ SHELL_MODEL: "m", SHELL_JSON_MODE: "xml" }), /SHELL_JSON_MODE/);
  assert.ok(openAICompatibleFromEnv({ SHELL_MODEL: "m", OPENAI_API_KEY: "k" }));
});

// --- Responses API ----------------------------------------------------------------

const OPENAI_MOVED_ERROR = JSON.stringify({
  error: {
    message: "Unsupported parameter: 'response_format'. In the Responses API, this parameter has moved to 'text.format'. Try again with the new parameter.",
    type: "invalid_request_error",
    code: "unsupported_parameter",
  },
});
const responsesReply = (obj: unknown) => ({ json: { output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(obj) }] }] } });
const req = { purpose: "reply" as const, system: "Be brief.", messages: [{ role: "user" as const, content: "Hi" }], schema: { type: "object" } };

test("a proxy that forwards to the Responses API: automatic switch on the same URL, remembered", async () => {
  // Behaves like the reported proxy: chat-completions parameters are refused with OpenAI's error.
  const srv = await fakeServer((body) => (body.response_format ? { status: 400, text: OPENAI_MOVED_ERROR } : responsesReply({ reply: "Hello" })));
  try {
    const llm = openAICompatibleLLM({ baseUrl: srv.baseUrl.replace(/\/v1$/, "/openaiProxy"), model: "gpt-x" });
    assert.deepEqual(await llm.generate(req), { reply: "Hello" });
    assert.equal(llm.api, "responses");
    assert.equal(srv.requests.length, 2);

    const retry = srv.requests[1];
    assert.equal(retry.url, "/openaiProxy/chat/completions", "keeps the URL that reached the server");
    assert.equal(retry.body.instructions, "Be brief.");
    assert.deepEqual(retry.body.input, [{ role: "user", content: "Hi" }]);
    assert.deepEqual(retry.body.text.format, { type: "json_schema", name: "respond", schema: { type: "object" }, strict: false });
    assert.equal(retry.body.store, false, "OpenAI should not keep conversations");
    assert.equal(retry.body.response_format, undefined);
    assert.equal(retry.body.messages, undefined);

    await llm.generate(req);
    assert.equal(srv.requests.length, 3, "second call goes straight to the Responses format");
  } finally {
    await srv.close();
  }
});

test("a whole turn of the example bot through a Responses-API proxy", async () => {
  const srv = await fakeServer((body) => {
    if (body.response_format) return { status: 400, text: OPENAI_MOVED_ERROR };
    if (String(body.instructions).startsWith("Classify")) return responsesReply({ intent: "none", confidence: 0 });
    return responsesReply({ reply: "Who would you like to talk to?", checklist: { one_question_only: true, no_detail_questions: true, within_word_limit: true }, checklist_confidence: 1, safety_concern: false });
  });
  try {
    const llm = openAICompatibleLLM({ baseUrl: srv.baseUrl, model: "gpt-x" });
    const r = await createEngine(example, { llm, classifier: llmClassifier(llm) }).start().turn("Hi, I need some help");
    assert.equal(r.reply, "Who would you like to talk to?");
    assert.equal(r.answeredIn, "intake");
  } finally {
    await srv.close();
  }
});

test("api: responses posts to /responses; path '' posts to the base URL exactly", async () => {
  const srv = await fakeServer(() => responsesReply({ reply: "ok" }));
  try {
    await openAICompatibleLLM({ baseUrl: srv.baseUrl, model: "m", api: "responses" }).generate(req);
    await openAICompatibleLLM({ baseUrl: `${srv.baseUrl}/proxy`, model: "m", api: "responses", path: "" }).generate(req);
    assert.deepEqual(srv.requests.map((r) => r.url), ["/v1/responses", "/v1/proxy"]);
    assert.equal(srv.requests.filter((r) => r.body.response_format).length, 0);
  } finally {
    await srv.close();
  }
});

test("other 400 errors are not mistaken for the Responses API", async () => {
  const srv = await fakeServer(() => ({ status: 400, text: '{"error":{"message":"model not found"}}' }));
  try {
    const llm = openAICompatibleLLM({ baseUrl: srv.baseUrl, model: "nope" });
    await assert.rejects(() => llm.generate(req), /400: .*model not found/);
    assert.equal(srv.requests.length, 1);
    assert.equal(llm.api, "chat");
  } finally {
    await srv.close();
  }
});

test("Responses API output: output_text, message parts, refusals", () => {
  assert.equal(responsesText({ output_text: '{"reply":"a"}' }), '{"reply":"a"}');
  assert.equal(
    responsesText({ output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: '{"rep' }, { type: "output_text", text: 'ly":"b"}' }] }] }),
    '{"reply":"b"}',
  );
  assert.throws(() => responsesText({ output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }] }), /refused: no/);
  assert.throws(() => responsesText({ output: [] }), /no text/);
});

test("SHELL_API and SHELL_PATH from the environment", () => {
  assert.equal(openAICompatibleFromEnv({ SHELL_MODEL: "m" }).api, "chat");
  assert.equal(openAICompatibleFromEnv({ SHELL_MODEL: "m", SHELL_API: "responses" }).api, "responses");
  assert.throws(() => openAICompatibleFromEnv({ SHELL_MODEL: "m", SHELL_API: "soap" }), /SHELL_API/);
});
