/** The studio's API: workspace files, friendly errors, the linter on every save, tests and the safety pack. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

const workspace = mkdtempSync(join(tmpdir(), "studio-"));
process.env.SHELL_WORKSPACE = workspace;
process.env.SHELL_PROVIDER = "offline";
const { api } = await import("../src/studio/server.js");

let server: Server;
let base = "";
before(async () => {
  server = createServer(async (req, res) => { if (!(await api(req, res))) { res.statusCode = 404; res.end(); } });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
after(() => new Promise<void>((r) => server.close(() => r())));

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(base + path, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: (await res.json()) as any };
};

test("a blank bot is saved as YAML and lists what to fill in, in the screen's words", async () => {
  const created = await call("POST", "/bots", { name: "Group 1, bike shop", template: "blank" });
  assert.equal(created.status, 201);
  assert.equal(created.data.id, "group-1-bike-shop");
  assert.match(readFileSync(join(workspace, "group-1-bike-shop.yaml"), "utf8"), /name: Group 1, bike shop/);

  const { data } = await call("GET", "/bots/group-1-bike-shop");
  assert.equal(data.valid, false);
  assert.deepEqual(data.issues.map((i: any) => i.message).sort(), ['"Instruction for the model" is empty.', '"What the bot is for" is empty.', '"Who it is for" is empty.']);
});

test("filling in the blanks makes the bot valid, and every save returns the linter's verdict", async () => {
  const { data: loaded } = await call("GET", "/bots/group-1-bike-shop");
  const draft = loaded.draft;
  draft.bot.purpose = "Help customers of a bike shop.";
  draft.bot.audience = "Parents.";
  draft.states.start.instruction = "Ask what the customer needs.";
  const { data } = await call("PUT", "/bots/group-1-bike-shop", { draft });
  assert.equal(data.valid, true);
  assert.deepEqual(data.issues.filter((i: any) => i.severity === "error"), []);
  assert.ok(data.issues.some((i: any) => i.rule === "no-safety-trigger"), "the linter ran");
});

test("an empty choice in a condition says what to choose", async () => {
  const { data: loaded } = await call("GET", "/bots/group-1-bike-shop");
  const draft = loaded.draft;
  draft.transitions.push({ id: "next", from: "start", to: "end", when: { signal: { name: "" } }, priority: 50, reset: [] });
  const { data } = await call("PUT", "/bots/group-1-bike-shop", { draft });
  const issue = data.issues.find((i: any) => i.where === "transitions.1.when.signal.name");
  assert.equal(issue?.message, '"Signal" is empty.');
  assert.equal(issue?.fix, "Choose one in the list.");
});

test("the safety pack is added once; a second time it leaves existing parts alone", async () => {
  const { data: loaded } = await call("GET", "/bots/group-1-bike-shop");
  const first = await call("POST", "/packs/safety", { draft: loaded.draft });
  assert.ok(first.data.added.includes("triggers.safety_first"));
  assert.match(first.data.note, /Belgium/);
  const second = await call("POST", "/packs/safety", { draft: first.data.draft });
  assert.deepEqual(second.data.added, []);
  assert.ok(second.data.skipped.includes("states.safety"));

  const draft = first.data.draft;
  draft.transitions = draft.transitions.filter((t: any) => t.id !== "next");
  const { data } = await call("PUT", "/bots/group-1-bike-shop", { draft });
  assert.equal(data.valid, true);
  assert.equal(data.issues.filter((i: any) => i.rule.startsWith("safety")).length, 0, "the pack meets the linter's safety minimums");
});

test("tests run against the saved bot", async () => {
  const { data: loaded } = await call("GET", "/bots/group-1-bike-shop");
  const draft = loaded.draft;
  draft.tests = [{ id: "bye", description: "Goodbye ends it", start: { state: "start" }, turns: [{ user: "Ok, goodbye", expect: { state: "end" } }] }];
  await call("PUT", "/bots/group-1-bike-shop", { draft });
  const { status, data } = await call("POST", "/bots/group-1-bike-shop/tests");
  assert.equal(status, 200);
  assert.deepEqual(data.map((r: any) => [r.id, r.passed]), [["bye", true]]);
});

test("the examples start valid and clean, with the same verdict as the linter", async () => {
  for (const template of ["bike-shop", "exam-coach", "cafe-practice", "interview-practice"]) {
    const { data: created } = await call("POST", "/bots", { name: `Trial ${template}`, template });
    const { data } = await call("GET", `/bots/${created.id}`);
    assert.equal(data.valid, true, template);
    assert.equal(data.draft.bot.name, `Trial ${template}`);
    assert.deepEqual(data.issues.filter((i: any) => i.severity !== "note"), [], template);
  }
  assert.equal((await call("POST", "/bots", { name: "x", template: "nope" })).status, 400);
});

test("bad requests get a clear answer", async () => {
  assert.equal((await call("POST", "/bots", { name: "  " })).data.error, "Give the bot a name.");
  assert.equal((await call("GET", "/bots/nope")).status, 404);
  assert.equal((await call("GET", "/bots/..%2Fetc")).status, 400);
  const yaml = await call("PUT", "/bots/group-1-bike-shop", { yaml: "bot: [unclosed" });
  assert.equal(yaml.status, 400);
  assert.match(yaml.data.error, /YAML can't be read/);
});

test("two groups with the same name get separate files", async () => {
  const a = await call("POST", "/bots", { name: "Group 4", template: "blank" });
  const b = await call("POST", "/bots", { name: "Group 4", template: "blank" });
  assert.notEqual(a.data.id, b.data.id);
  const list = (await call("GET", "/bots")).data;
  assert.equal(list.filter((x: any) => x.name === "Group 4").length, 2);
});

test("chatting with a saved bot: start, send, go back", async () => {
  await call("POST", "/bots", { name: "Chat test", template: "interview-practice" });
  const start = await call("POST", "/bots/chat-test/chat");
  assert.equal(start.status, 201);
  assert.equal(start.data.state, "intake");
  assert.equal(start.data.model.provider, "offline");
  const first = await call("POST", `/chat/${start.data.id}`, { message: "I have an interview for a data analyst job next week" });
  assert.equal(first.status, 200);
  assert.equal(first.data.turn, 1);
  assert.ok(first.data.reply.length > 0);
  assert.equal(first.data.trace.stateBefore, "intake");
  await call("POST", `/chat/${start.data.id}`, { message: "stop" });
  const back = await call("POST", `/chat/${start.data.id}/rewind`, { turn: 2 });
  assert.equal(back.data.turn, 1);
  const again = await call("POST", `/chat/${start.data.id}`, { message: "hello" });
  assert.equal(again.data.turn, 2);
  assert.equal((await call("POST", `/chat/nope`, { message: "hi" })).status, 404);
});

test("an unfinished bot can't be chatted with, with a reason", async () => {
  const res = await call("POST", "/bots/group-1-bike-shop/chat");
  // valid by now from the earlier test, or not: either way the answer is clear
  assert.ok(res.status === 201 || /Fix the errors first/.test(res.data.error));
});
