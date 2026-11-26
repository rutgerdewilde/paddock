/** The other screens: the bot, phrases, intents, information, rules, safety, extra instructions, tests and the file. */
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { matchingPhrases } from "@shell/match";
import { api, type Draft, type Issue, type ScenarioResult } from "../api";
import { describedBase, freeName, issuesAt, rename, renameFired, triggerBase, uniqueId, usages, type Route } from "../model";
import { ConditionEditor } from "./ConditionEditor";
import { Choice, Empty, Field, IdInput, NameField, LongText, Phrases, PickMany, Text, Toggle } from "./fields";
import { IssueList } from "./Issues";
import { IssueCount } from "./Steps";

type Update = (fn: (d: Draft) => Draft) => void;
interface Props { draft: Draft; issues: Issue[]; update: Update; go: (r: Route) => void; item?: string; botId: string }

function Panel({ title, intro, children, actions }: { title: string; intro?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="panel">
      <header className="panel__head">
        <h2>{title}</h2>
        {intro && <p className="panel__intro">{intro}</p>}
      </header>
      {children}
      {actions && <div className="panel__actions">{actions}</div>}
    </section>
  );
}

/** A collapsible card for one named item (a phrase list, an intent, a rule…). */
function Item({ id, title, open, onToggle, issues, children }: { id: string; title: ReactNode; open: boolean; onToggle: () => void; issues: Issue[]; children: ReactNode }) {
  return (
    <article className={`item${open ? " item--open" : ""}`} id={`item-${id}`}>
      <button type="button" className="item__head" aria-expanded={open} onClick={onToggle}>
        <span className="item__name">{id}</span>
        <span className="item__title">{title}</span>
        <IssueCount issues={issues} />
      </button>
      {open && <div className="item__body">{children}</div>}
    </article>
  );
}

const confirmRemove = (what: string, used: string[]) =>
  !used.length || confirm(`"${what}" is still used by ${used.join(", ")}. Remove it anyway? Those places will need fixing.`);

// ---------------------------------------------------------------------------

export function BotSection({ draft, issues, update, go }: Props) {
  const bot = draft.bot ?? ({} as Draft["bot"]);
  const set = (patch: Partial<Draft["bot"]>) => update((d) => ({ ...d, bot: { ...d.bot, ...patch } }));
  const own = issuesAt(issues, draft, { section: "bot" });
  return (
    <Panel title="The bot" intro="Who the bot is, who it is for, and what it never does. The model reads this at the start of every step.">
      {own.length > 0 && <IssueList issues={own} draft={draft} go={go} compact />}
      <div className="form">
        <Field label="Name"><Text value={bot.name} onChange={(v) => set({ name: v })} /></Field>
        <Field label="Language" hint="Language code, for example en or nl."><Text value={bot.language} onChange={(v) => set({ language: v })} /></Field>
        <Field label="What the bot is for" wide><LongText rows={2} value={bot.purpose} onChange={(v) => set({ purpose: v })} placeholder="For example: help customers of a bike shop with questions about their bike" /></Field>
        <Field label="Who it is for" wide><LongText rows={2} value={bot.audience} onChange={(v) => set({ audience: v })} /></Field>
        <Field label="Tone"><Text value={bot.persona?.tone} onChange={(v) => set({ persona: { ...bot.persona, tone: v } })} placeholder="Warm, calm, short sentences" /></Field>
        <Field label="Style"><Text value={bot.persona?.style} onChange={(v) => set({ persona: { ...bot.persona, style: v || undefined } })} placeholder="For example: customer support" /></Field>
        <Field label="What the bot never does" hint="Topics or kinds of help that are out of scope." wide>
          <Phrases value={bot.out_of_scope} onChange={(v) => set({ out_of_scope: v })} placeholder="For example: medical advice" />
        </Field>
        <Field label="The conversation starts in">
          <Choice value={bot.start_state} options={Object.keys(draft.states ?? {}).map((s) => [s, s])} onChange={(v) => set({ start_state: v })} />
        </Field>
        <Field label="Opening message" hint="Optional. Shown word for word when a conversation starts, before the user types anything. The model doesn't write it, but does see it. The start step's suggestions appear below it." wide>
          <LongText rows={3} value={bot.opening ?? ""} onChange={(v) => set({ opening: v.trim() ? v : undefined })} placeholder="For example: Hi, I'm Sprocket. Are you looking for a bike, or is something wrong with yours?" />
        </Field>
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------------------

export function PhrasesSection({ draft, issues, update, go, item }: Props) {
  const [open, setOpen] = useState<string | undefined>(item);
  const [probe, setProbe] = useState("");
  useEffect(() => setOpen(item), [item]);
  const sets = draft.keyword_sets ?? {};
  const add = () => {
    const id = uniqueId("new_phrases", Object.keys(sets));
    update((d) => ({ ...d, keyword_sets: { ...d.keyword_sets, [id]: { description: "", phrases: [], match: "contains", examples: [], counter_examples: [] } } }));
    setOpen(id);
  };
  const hits = probe.trim() ? Object.entries(sets).map(([id, s]) => [id, matchingPhrases(s, probe)] as const).filter(([, m]) => m.length) : [];
  return (
    <Panel title="Phrases" intro="Lists of words and sentences that move the conversation, checked by code (not by the model). Each list tests itself: every example must match, no counter-example may."
      actions={<button type="button" className="button" onClick={add}>Add a phrase list</button>}>
      <div className="tester">
        <Field label="Try a message" hint="Shows which phrase lists match, exactly as the bot will decide." wide>
          <Text value={probe} onChange={setProbe} placeholder="Type what a user might say" />
        </Field>
        {probe.trim() && (
          <p className="tester__result" aria-live="polite">
            {hits.length ? hits.map(([id, m]) => <span key={id} className="chip chip--on">{id}: {m.join(", ")}</span>) : <span className="muted">No phrase list matches this message.</span>}
          </p>
        )}
      </div>
      {Object.entries(sets).map(([id, s]) => {
        const set = (patch: Partial<typeof s>) => update((d) => ({ ...d, keyword_sets: { ...d.keyword_sets, [id]: { ...d.keyword_sets[id], ...patch } } }));
        const mark = (expect: boolean) => (msg: string) => {
          const ok = matchingPhrases(s, msg).length > 0 === expect;
          return <span className={`check check--${ok ? "ok" : "bad"}`} title={ok ? "As expected" : expect ? "Doesn't match: add a phrase" : "Matches but shouldn't"}>{ok ? "✓" : "✗"}</span>;
        };
        return (
          <Item key={id} id={id} title={s.description} open={open === id} onToggle={() => setOpen(open === id ? undefined : id)} issues={issuesAt(issues, draft, { section: "phrases", item: id })}>
            <IssueList issues={issuesAt(issues, draft, { section: "phrases", item: id })} draft={draft} go={go} compact />
            <div className="form">
              <NameField value={id} taken={Object.keys(sets)} hint="Shown when you choose phrases for a way out or a check."
                onRename={(to) => { update((d) => rename(d, "keywords", id, to)); setOpen(to); }} />
              <Field label="What these phrases mean" wide><Text value={s.description} onChange={(v) => set({ description: v })} /></Field>
              <Field label="How to match">
                <Choice value={s.match} onChange={(v) => set({ match: v })} options={[
                  ["contains", "Anywhere in the message"], ["whole_message", "The whole message, nothing else"], ["starts_with", "At the start of the message"]]} />
              </Field>
              <Field label="Phrases" hint="Not case-sensitive. Whole words only."><Phrases value={s.phrases} onChange={(v) => set({ phrases: v })} /></Field>
              <Field label="Examples that must match"><Phrases value={s.examples} onChange={(v) => set({ examples: v })} render={mark(true)} placeholder="A real message" /></Field>
              <Field label="Examples that must not match" hint="Messages that look similar but mean something else."><Phrases value={s.counter_examples} onChange={(v) => set({ counter_examples: v })} render={mark(false)} /></Field>
            </div>
            <div className="item__footer">
              <button type="button" className="button button--quiet button--danger" onClick={() => {
                if (!confirmRemove(id, usages(draft, "keywords", id))) return;
                update((d) => { const k = { ...d.keyword_sets }; delete k[id]; return { ...d, keyword_sets: k }; });
              }}>Remove</button>
            </div>
          </Item>
        );
      })}
      {!Object.keys(sets).length && <Empty>No phrase lists yet. Add one for something users say that should move the conversation, like wanting to stop.</Empty>}
    </Panel>
  );
}

// ---------------------------------------------------------------------------

export function IntentsSection({ draft, issues, update, go, item }: Props) {
  const [open, setOpen] = useState<string | undefined>(item);
  useEffect(() => setOpen(item), [item]);
  const intents = draft.intents ?? {};
  const add = () => {
    const id = uniqueId("new_intent", Object.keys(intents));
    update((d) => ({ ...d, intents: { ...d.intents, [id]: { description: "", examples: [], counter_examples: [], on_unsure: "ignore" } } }));
    setOpen(id);
  };
  return (
    <Panel title="Intents" intro="What a user means, described by examples. The model recognises the intent; the code decides what happens. Use intents when phrase lists would get too long."
      actions={<button type="button" className="button" onClick={add}>Add an intent</button>}>
      {Object.entries(intents).map(([id, it]) => {
        const set = (patch: Partial<typeof it>) => update((d) => ({ ...d, intents: { ...d.intents, [id]: { ...d.intents[id], ...patch } } }));
        const own = issuesAt(issues, draft, { section: "intents", item: id });
        return (
          <Item key={id} id={id} title={it.description} open={open === id} onToggle={() => setOpen(open === id ? undefined : id)} issues={own}>
            <IssueList issues={own} draft={draft} go={go} compact />
            <div className="form">
              <NameField value={id} taken={Object.keys(intents)} hint="Shown when you choose an intent for a way out."
                onRename={(to) => { update((d) => rename(d, "intent", id, to)); setOpen(to); }} />
              <Field label="What the user wants" wide><Text value={it.description} onChange={(v) => set({ description: v })} /></Field>
              <Field label="Examples" hint="At least three, the more varied the better."><Phrases value={it.examples} onChange={(v) => set({ examples: v })} /></Field>
              <Field label="Not this intent" hint="Messages that look similar but mean something else."><Phrases value={it.counter_examples} onChange={(v) => set({ counter_examples: v })} /></Field>
              <Field label="When the model isn't sure">
                <Choice value={it.on_unsure} onChange={(v) => set({ on_unsure: v })} options={[["ignore", "Do nothing"], ["ask", "Ask a short question"]]} />
              </Field>
              {it.on_unsure === "ask" && <Field label="The question"><Text value={it.clarify_question} onChange={(v) => set({ clarify_question: v })} /></Field>}
            </div>
            <div className="item__footer">
              <button type="button" className="button button--quiet button--danger" onClick={() => {
                if (!confirmRemove(id, usages(draft, "intent", id))) return;
                update((d) => { const k = { ...d.intents }; delete k[id]; return { ...d, intents: k }; });
              }}>Remove</button>
            </div>
          </Item>
        );
      })}
      {!Object.keys(intents).length && <Empty>No intents yet. Phrase lists are often enough; add an intent when people say the same thing in many different ways.</Empty>}
    </Panel>
  );
}

// ---------------------------------------------------------------------------

export function InformationSection({ draft, issues, update, go }: Props) {
  const slots = draft.slots ?? {};
  const counters = draft.counters ?? {};
  const own = issuesAt(issues, draft, { section: "information" });
  const addSlot = () => update((d) => ({ ...d, slots: { ...d.slots, [uniqueId("new_information", Object.keys(d.slots ?? {}))]: { type: "text", description: "", fill_by: "llm" } } }));
  const addCounter = () => update((d) => ({ ...d, counters: { ...d.counters, [uniqueId("new_counter", Object.keys(d.counters ?? {}))]: { description: "" } } }));
  return (
    <Panel title="Information the bot keeps" intro="What the bot remembers during a conversation, like who it's about or the goal. The model fills in text it hears; the code fills in the rest.">
      {own.length > 0 && <IssueList issues={own} draft={draft} go={go} compact />}
      <div className="table-scroll"><table className="table table--info">
        <thead><tr><th scope="col">Name</th><th scope="col">What it holds</th><th scope="col">Kind</th><th scope="col">Filled in by</th><th scope="col"><span className="sr-only">Remove</span></th></tr></thead>
        <tbody>
          {Object.entries(slots).map(([id, s]) => {
            const set = (patch: Partial<typeof s>) => update((d) => ({ ...d, slots: { ...d.slots, [id]: { ...d.slots[id], ...patch } } }));
            return (
              <Fragment key={id}>
              <tr className={s.type === "enum" ? "table__row--with-values" : undefined}>
                <td><IdInput value={id} label="Name" hideLabel taken={Object.keys(slots)} onRename={(to) => update((d) => rename(d, "slot", id, to))} /></td>
                <td><Text value={s.description} onChange={(v) => set({ description: v })} /></td>
                <td><Choice value={s.type} onChange={(v) => set({ type: v, values: v === "enum" ? s.values ?? [] : undefined })} options={[["text", "Text"], ["enum", "One of a list"], ["boolean", "Yes or no"], ["number", "Number"]]} /></td>
                <td><Choice value={s.fill_by} onChange={(v) => set({ fill_by: v })} options={[["llm", "The model"], ["engine", "The code"]]} /></td>
                <td><button type="button" className="icon-button" aria-label={`Remove ${id}`} onClick={() => {
                  if (!confirmRemove(id, usages(draft, "slot", id))) return;
                  update((d) => { const k = { ...d.slots }; delete k[id]; return { ...d, slots: k }; });
                }}>×</button></td>
              </tr>
              {s.type === "enum" && (
                <tr className="table__values">
                  <td colSpan={5}>
                    <div className="values">
                      <span className="values__label">Possible values of {id}</span>
                      <Phrases value={s.values} onChange={(v) => set({ values: v })} placeholder="Add a possible value" />
                    </div>
                  </td>
                </tr>
              )}
              </Fragment>
            );
          })}
        </tbody>
      </table></div>
      <div className="panel__actions"><button type="button" className="button" onClick={addSlot}>Add information</button></div>

      <h3>Counters</h3>
      <p className="panel__intro">Numbers the code keeps, for example turns in a roleplay. A step raises them; a way out can check them.</p>
      <div className="table-scroll"><table className="table table--info">
        <tbody>
          {Object.entries(counters).map(([id, c]) => (
            <tr key={id}>
              <td><IdInput value={id} label="Name" hideLabel taken={Object.keys(counters)} onRename={(to) => update((d) => rename(d, "counter", id, to))} /></td>
              <td><Text value={c.description} onChange={(v) => update((d) => ({ ...d, counters: { ...d.counters, [id]: { description: v } } }))} /></td>
              <td><button type="button" className="icon-button" aria-label={`Remove ${id}`} onClick={() => {
                if (!confirmRemove(id, usages(draft, "counter", id))) return;
                update((d) => { const k = { ...d.counters }; delete k[id]; return { ...d, counters: k }; });
              }}>×</button></td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <div className="panel__actions"><button type="button" className="button button--quiet" onClick={addCounter}>Add a counter</button></div>
    </Panel>
  );
}

// ---------------------------------------------------------------------------

export function RulesSection({ draft, issues, update, go }: Props) {
  const rules = draft.rules ?? {};
  const own = issuesAt(issues, draft, { section: "rules" });
  return (
    <Panel title="General rules" intro="Rules the model follows in every step. A step can switch off a rule that clashes with it, unless the rule is marked as always applying."
      actions={<button type="button" className="button" onClick={() => update((d) => ({ ...d, rules: { ...d.rules, [uniqueId("new_rule", Object.keys(d.rules ?? {}))]: { text: "", overridable: true } } }))}>Add a rule</button>}>
      {own.length > 0 && <IssueList issues={own} draft={draft} go={go} compact />}
      {Object.entries(rules).map(([id, r]) => {
        const set = (patch: Partial<typeof r>) => update((d) => ({ ...d, rules: { ...d.rules, [id]: { ...d.rules[id], ...patch } } }));
        const overriddenIn = Object.entries(draft.states ?? {}).filter(([, s]) => s.override_rules?.some((o) => o.rule === id)).map(([sid]) => sid);
        return (
          <article key={id} className="rule">
            <div className="form">
              <NameField value={id} taken={Object.keys(rules)} hint="Shown when a step switches this rule off."
                onRename={(to) => update((d) => rename(d, "rule", id, to))} />
              <Field label="Rule"><LongText rows={2} value={r.text} onChange={(v) => set({ text: v })} /></Field>
            </div>
            <div className="rule__meta">
              <Toggle checked={r.overridable === false} onChange={(v) => set({ overridable: !v })} label="Always applies (no step can switch it off)" />
              {overriddenIn.length > 0 && <span className="muted">Switched off in: {overriddenIn.join(", ")}</span>}
              <button type="button" className="button button--quiet button--danger" onClick={() => update((d) => { const k = { ...d.rules }; delete k[id]; return { ...d, rules: k }; })}>Remove</button>
            </div>
          </article>
        );
      })}
      {!Object.keys(rules).length && <Empty>No general rules yet.</Empty>}
    </Panel>
  );
}

// ---------------------------------------------------------------------------

export function SafetySection({ draft, issues, update, go, item }: Props) {
  const [message, setMessage] = useState<string | null>(null);
  const triggers = draft.triggers ?? [];
  const steps = Object.keys(draft.states ?? {});
  const addPack = async () => {
    try {
      const r = await api.addSafetyPack(draft);
      update(() => r.draft);
      setMessage(r.added.length
        ? `Added ${r.added.length} parts. ${r.skipped.length ? `Already there, left alone: ${r.skipped.join(", ")}. ` : ""}${r.note}`
        : `Nothing added: the bot already has these parts (${r.skipped.join(", ")}).`);
    } catch (e) { setMessage((e as Error).message); }
  };
  const add = (kind: "safety" | "boundary") =>
    update((d) => ({ ...d, triggers: [...(d.triggers ?? []), { id: freeName(`${kind}_check`, (d.triggers ?? []).map((t) => t.id)), kind, detect: { always: true }, policy: kind === "safety" ? "fail_safe" : "confirm", llm_audit: kind === "safety", priority: kind === "safety" ? 100 : 50, except_states: [], action: { goto: steps[0], reset: [], set: {}, then: "return" } }] }));
  return (
    <Panel title="Safety and boundaries" intro="Checks that run before anything else, on every message. A safety check moves the conversation to a safety step when someone may be in danger; a boundary check catches questions the bot doesn't answer."
      actions={<>
        <button type="button" className="button" onClick={addPack}>Add the safety pack</button>
        <button type="button" className="button button--quiet" onClick={() => add("safety")}>Add a safety check</button>
        <button type="button" className="button button--quiet" onClick={() => add("boundary")}>Add a boundary check</button>
      </>}>
      {message && <p className="notice" role="status">{message}</p>}
      {triggers.map((t, n) => {
        const set = (patch: Partial<typeof t>) => update((d) => {
          const next = { ...d, triggers: d.triggers.map((x) => (x.id === t.id ? { ...x, ...patch } : x)) };
          // The name follows the phrases it listens for; tests that expect it follow too.
          const changed = next.triggers.find((x) => x.id === t.id)!;
          return renameFired(next, "trigger", t.id, freeName(triggerBase(changed), next.triggers.map((x) => x.id), t.id));
        });
        const own = issues.filter((i) => i.where === `triggers.${t.id}` || i.where.startsWith(`triggers.${n}`));
        return (
          <article key={n} className={`trigger trigger--${t.kind}${item === t.id ? " trigger--focus" : ""}`}>
            <div className="way__sentence">
              <strong>{t.kind === "safety" ? "Safety check" : "Boundary check"}</strong>
              <span>go to</span>
              <Choice value={t.action.goto} options={steps.map((s) => [s, s])} onChange={(goto) => set({ action: { ...t.action, goto } })} />
              <span>then</span>
              <Choice value={t.action.then} options={[["return", "go back to where the conversation was"], ["stay", "stay there"]]} onChange={(then) => set({ action: { ...t.action, then } })} />
            </div>
            {own.length > 0 && <IssueList issues={own} draft={draft} go={go} compact />}
            <ConditionEditor value={t.detect} draft={draft} onChange={(detect) => set({ detect })} />
            <div className="stack">
              <Toggle checked={t.policy === "confirm"} onChange={(v) => set({ policy: v ? "confirm" : "fail_safe" })}
                label="When phrases match, first check that it's a real request and not just context (for boundaries)" />
              <Toggle checked={t.llm_audit} onChange={(v) => set({ llm_audit: v })} label="Also act when the model itself notices a safety concern" />
            </div>
            <div className="item__footer">
              <button type="button" className="button button--quiet button--danger" onClick={() => update((d) => ({ ...d, triggers: d.triggers.filter((x) => x.id !== t.id) }))}>Remove</button>
            </div>
          </article>
        );
      })}
      {!triggers.length && <Empty>No safety checks yet. For any bot that may meet people in distress, start with the safety pack.</Empty>}
    </Panel>
  );
}

// ---------------------------------------------------------------------------

export function ExtrasSection({ draft, issues, update, go, item }: Props) {
  const [open, setOpen] = useState<string | undefined>(item);
  useEffect(() => setOpen(item), [item]);
  const overlays = draft.overlays ?? {};
  const add = () => {
    const id = freeName("extra", Object.keys(overlays));
    update((d) => ({ ...d, overlays: { ...d.overlays, [id]: { description: "", when: { always: true }, applies_to: [], instruction: "" } } }));
    setOpen(id);
  };
  return (
    <Panel title="Extra instructions" intro="Instructions added to some steps only when something is true, for example a calmer tone after a safety signal. Choose the steps one by one."
      actions={<button type="button" className="button" onClick={add}>Add an extra instruction</button>}>
      {Object.entries(overlays).map(([id, o], index) => {
        const set = (patch: Partial<typeof o>) => {
          // The name follows the description ("What it's for").
          const to = patch.description === undefined ? id : freeName(describedBase(patch.description, "extra"), Object.keys(overlays), id);
          update((d) => ({ ...d, overlays: Object.fromEntries(Object.entries(d.overlays).map(([k, v]) => (k === id ? [to, { ...v, ...patch }] : [k, v]))) }));
          if (to !== id && open === id) setOpen(to);
        };
        const own = issuesAt(issues, draft, { section: "extras", item: id });
        return (
          <Item key={index} id={id} title={o.description} open={open === id} onToggle={() => setOpen(open === id ? undefined : id)} issues={own}>
            <IssueList issues={own} draft={draft} go={go} compact />
            <div className="form">
              <Field label="What it's for" wide><Text value={o.description} onChange={(v) => set({ description: v })} /></Field>
              <Field label="Added when" wide><ConditionEditor value={o.when} draft={draft} onChange={(when) => set({ when })} /></Field>
              <Field label="In these steps" wide><PickMany value={o.applies_to} options={Object.keys(draft.states ?? {})} onChange={(v) => set({ applies_to: v })} /></Field>
              <Field label="Instruction" wide><LongText value={o.instruction} onChange={(v) => set({ instruction: v })} /></Field>
            </div>
            <div className="item__footer">
              <button type="button" className="button button--quiet button--danger" onClick={() => update((d) => { const k = { ...d.overlays }; delete k[id]; return { ...d, overlays: k }; })}>Remove</button>
            </div>
          </Item>
        );
      })}
      {!Object.keys(overlays).length && <Empty>No extra instructions yet.</Empty>}
    </Panel>
  );
}

// ---------------------------------------------------------------------------

export function TestsSection({ draft, issues, update, go, botId, item, saved }: Props & { saved: boolean }) {
  const [results, setResults] = useState<ScenarioResult[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const tests = draft.tests ?? [];
  const steps = Object.keys(draft.states ?? {});
  const run = async () => {
    setRunning(true); setProblem(null);
    try { setResults(await api.runTests(botId)); } catch (e) { setProblem((e as Error).message); setResults(null); }
    setRunning(false);
  };
  const add = () => update((d) => ({ ...d, tests: [...(d.tests ?? []), { id: freeName("test", (d.tests ?? []).map((t) => t.id)), description: "", start: { state: d.bot.start_state, slots: {}, counters: {}, turns_in_state: 0 }, turns: [{ user: "", expect: {} }] }] }));
  const result = (id: string) => results?.find((r) => r.id === id);
  return (
    <Panel title="Tests" intro="A test starts in a step, sends messages, and says where the conversation should end up. Tests run without a model, so they check the routing, not the wording."
      actions={<>
        <button type="button" className="button" onClick={add}>Add a test</button>
        <button type="button" className="button button--quiet" onClick={run} disabled={running || !tests.length || !saved}>{running ? "Running…" : saved ? "Run all tests" : "Saving first…"}</button>
      </>}>
      {problem && <p className="notice notice--bad" role="alert">{problem}</p>}
      {results && <p className="notice" role="status">{results.filter((r) => r.passed).length} of {results.length} tests pass.</p>}
      {tests.map((t, n) => {
        const set = (patch: Partial<typeof t>) => update((d) => ({ ...d, tests: d.tests.map((x, i) => (i === n ? { ...x, ...patch } : x)) }));
        const r = result(t.id);
        const own = issues.filter((i) => i.where === `tests.${t.id}` || i.where.startsWith(`tests.${n}`));
        return (
          <article key={n} className={`test${r ? (r.passed ? " test--pass" : " test--fail") : ""}${item === t.id ? " test--focus" : ""}`}>
            <div className="test__head">
              {r && <span className={`check check--${r.passed ? "ok" : "bad"}`}>{r.passed ? "✓" : "✗"}</span>}
              <Text value={t.description} onChange={(v) => set({ description: v, id: freeName(describedBase(v, "test"), tests.map((x) => x.id), t.id) })} placeholder="What this test checks" />
            </div>
            {own.length > 0 && <IssueList issues={own} draft={draft} go={go} compact />}
            <div className="way__sentence">
              <span>Start in</span>
              <Choice value={t.start.state} options={steps.map((s) => [s, s])} onChange={(state) => set({ start: { ...t.start, state } })} />
            </div>
            <ol className="test__turns">
              {t.turns.map((turn, k) => {
                const setTurn = (patch: Partial<typeof turn>) => set({ turns: t.turns.map((x, j) => (j === k ? { ...x, ...patch } : x)) });
                return (
                  <li key={k} className="test__turn">
                    <Text value={turn.user} onChange={(v) => setTurn({ user: v })} placeholder="The user says…" />
                    <span>should be answered in</span>
                    <Choice value={turn.expect.state} options={steps.map((s) => [s, s])} onChange={(state) => setTurn({ expect: { ...turn.expect, state } })} />
                    {t.turns.length > 1 && <button type="button" className="icon-button" aria-label="Remove this message" onClick={() => set({ turns: t.turns.filter((_, j) => j !== k) })}>×</button>}
                  </li>
                );
              })}
            </ol>
            {r && !r.passed && <ul className="test__failures">{r.failures.map((f, i) => <li key={i}>{f}</li>)}</ul>}
            <div className="item__footer">
              <button type="button" className="button button--quiet" onClick={() => set({ turns: [...t.turns, { user: "", expect: {} }] })}>Add a message</button>
              <button type="button" className="button button--quiet button--danger" onClick={() => update((d) => ({ ...d, tests: d.tests.filter((_, i) => i !== n) }))}>Remove</button>
            </div>
          </article>
        );
      })}
      {!tests.length && <Empty>No tests yet. Add one for each thing that must keep working, like "saying stop ends the conversation".</Empty>}
    </Panel>
  );
}

// ---------------------------------------------------------------------------

export function YamlSection({ botId, onApplied }: { botId: string; onApplied: () => void }) {
  const [yaml, setYaml] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { api.load(botId).then((b) => setYaml(b.yaml)).catch((e) => setProblem(e.message)); }, [botId]);
  const apply = async () => {
    try { await api.saveYaml(botId, yaml ?? ""); setProblem(null); onApplied(); } catch (e) { setProblem((e as Error).message); }
  };
  return (
    <Panel title="The file" intro="The bot as it is saved, in Paddock's spec language. Edit it here for anything the forms don't cover; the other screens update when you save the file."
      actions={<button type="button" className="button" onClick={apply} disabled={yaml === null}>Save the file</button>}>
      {problem && <p className="notice notice--bad" role="alert">{problem}</p>}
      <textarea className="input input--code" spellCheck={false} aria-label="YAML file" value={yaml ?? "Loading…"} onChange={(e) => setYaml(e.target.value)} />
    </Panel>
  );
}
