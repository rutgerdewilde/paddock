/**
 * Steps: the list of steps, one step's settings, and its ways out (the transitions that leave it).
 * Transitions are shown under the step they leave from, because that is how people think about a conversation:
 * "when we're here, how do we get out?"
 */
import { useState, type ReactNode } from "react";
import type { Draft, Issue } from "../api";
import { checkOrder, describe, freeName, renameFired, wayBase, globalPriorities, globalWays, issuesAt, lineOf, move, phaseOf, prioritiesAfterMove, rename, signalsOf, slotName, sources, uniqueId, usages, waysOut, type Checked, type Route, type Transition } from "../model";
import { ConditionEditor } from "./ConditionEditor";
import { Choice, Empty, Field, IdInput, NameField, LongText, NumberInput, PickMany, Phrases, Text, Toggle } from "./fields";
import { IssueList } from "./Issues";

type Update = (fn: (d: Draft) => Draft) => void;
type Guard = Draft["states"][string]["guards"][number];

export function StepList({ draft, issues, update, go }: { draft: Draft; issues: Issue[]; update: Update; go: (r: Route) => void }) {
  const ids = Object.keys(draft.states ?? {});
  const add = () => {
    const id = uniqueId("new_step", ids);
    update((d) => ({ ...d, states: { ...d.states, [id]: { description: "", instruction: "", collects: [], signals: [], count: [], checklist: [], guards: [], override_rules: [], suggestions: [], in_character: false, terminal: false } } }));
    go({ section: "steps", item: id });
  };
  return (
    <section className="panel">
      <header className="panel__head">
        <h2>Steps</h2>
        <p className="panel__intro">Each step is one part of the conversation, with its own instruction for the model and its own ways out.</p>
      </header>
      <ol className="step-list">
        {ids.map((id) => {
          const s = draft.states[id];
          const own = issuesAt(issues, draft, { section: "steps", item: id });
          const out = waysOut(draft, id);
          return (
            <li key={id}>
              <button type="button" className="step-card" onClick={() => go({ section: "steps", item: id })}>
                <span className="step-card__name">{id}</span>
                <span className="step-card__desc">{s.description || <em className="muted">No description yet</em>}</span>
                <span className="step-card__meta">
                  {draft.bot?.start_state === id && <span className="tag tag--start">Start</span>}
                  {s.terminal && <span className="tag tag--end">End</span>}
                  {!s.terminal && <span className="muted">{out.length} way{out.length === 1 ? "" : "s"} out</span>}
                  <IssueCount issues={own} />
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <div className="panel__actions">
        <button type="button" className="button" onClick={add}>Add a step</button>
        <button type="button" className="button button--quiet" onClick={() => go({ section: "steps", item: "*" })}>
          Ways out from any step ({globalWays(draft).length})
        </button>
      </div>
    </section>
  );
}

export function IssueCount({ issues }: { issues: Issue[] }) {
  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.filter((i) => i.severity === "warning").length;
  if (!errors && !warnings) return null;
  return (
    <span className="issue-count">
      {errors > 0 && <span className="issue-count__error">{errors} to fix</span>}
      {warnings > 0 && <span className="issue-count__warning">{warnings} to check</span>}
    </span>
  );
}

// ---------------------------------------------------------------------------
// One step
// ---------------------------------------------------------------------------

export function StepEditor({ draft, id, issues, update, go }: { draft: Draft; id: string; issues: Issue[]; update: Update; go: (r: Route) => void }) {
  if (id === "*") return <GlobalWays draft={draft} issues={issues} update={update} go={go} />;
  const step = draft.states?.[id];
  if (!step) return <Empty action={<button className="button" onClick={() => go({ section: "steps" })}>Back to steps</button>}>This step doesn't exist any more.</Empty>;

  const set = (patch: Partial<typeof step>) => update((d) => ({ ...d, states: { ...d.states, [id]: { ...d.states[id], ...patch } } }));
  const own = issuesAt(issues, draft, { section: "steps", item: id });
  const stepIds = Object.keys(draft.states);
  const remove = () => {
    const used = usages(draft, "state", id);
    if (used.length && !confirm(`"${id}" is used by ${used.join(", ")}. Remove the step and those ways out?`)) return;
    update((d) => {
      const states = { ...d.states };
      delete states[id];
      // Ways out into this step go; ways out of it go too, unless they also leave other steps.
      const transitions = d.transitions
        .filter((t) => t.to !== id)
        .map((t) => (Array.isArray(t.from) ? { ...t, from: t.from.filter((s) => s !== id) } : t))
        .filter((t) => t.from !== id && !(Array.isArray(t.from) && t.from.length === 0));
      return { ...d, states, transitions };
    });
    go({ section: "steps" });
  };

  return (
    <section className="panel">
      <header className="panel__head panel__head--step">
        <button type="button" className="back" onClick={() => go({ section: "steps" })}>All steps</button>
        <h2>{id}</h2>
      </header>
      {own.length > 0 && <IssueList issues={own} draft={draft} go={go} compact />}

      <div className="form">
        <NameField value={id} taken={stepIds} hint="Shown on the map and in the lists of steps."
          onRename={(to) => { update((d) => rename(d, "state", id, to)); go({ section: "steps", item: to }); }} />
        <Field label="What happens in this step" hint="One sentence for the people designing the bot. The model also sees it as the step's title." wide>
          <Text value={step.description} onChange={(v) => set({ description: v })} placeholder="For example: find out what the customer needs" />
        </Field>
        <Field label="Instruction for the model" hint="What the bot should do here, in plain words. Use {who} to insert information the bot keeps." wide>
          <LongText rows={8} value={step.instruction} onChange={(v) => set({ instruction: v })} />
        </Field>
        <Field label="Suggestions shown as buttons" hint="Ready-made answers the user can tap.">
          <Phrases value={step.suggestions} onChange={(v) => set({ suggestions: v })} placeholder="For example: I'm looking for a bike" />
        </Field>
        <Field label="Information collected here" hint="The model fills these in when the user mentions them, and remembers them for the rest of the conversation.">
          <CollectedInformation draft={draft} step={id} value={step.collects ?? []} onChange={(v) => set({ collects: v })} update={update} />
        </Field>
        <Field label="Count the messages in this step" hint="Each user message this step answers adds one to the counters you tick. To set a limit, add a way out below that checks the counter, or one that goes &quot;after … messages from the user in this step&quot;.">
          <CountersHere draft={draft} step={id} value={step.count ?? []} onChange={(v) => set({ count: v })} update={update} />
        </Field>
        <Guards guards={step.guards ?? []} onChange={(g) => set({ guards: g })} />
        {/* Self-check questions (checklist) stay in the spec and engine; they return in the playground, where real answers can be read. */}
        <Overrides draft={draft} id={id} value={step.override_rules ?? []} onChange={(v) => set({ override_rules: v })} />
        <Field label="Fixed text" hint="Shown exactly as written, never written or changed by the model. For example vetted hotline numbers." wide>
          <div className="stack">
            <LongText rows={2} value={step.fixed_text?.before} placeholder="Before the model's reply"
              onChange={(v) => set({ fixed_text: v || step.fixed_text?.after ? { ...step.fixed_text, before: v || undefined, once: step.fixed_text?.once ?? false } : undefined })} />
            <LongText rows={2} value={step.fixed_text?.after} placeholder="After the model's reply"
              onChange={(v) => set({ fixed_text: v || step.fixed_text?.before ? { ...step.fixed_text, after: v || undefined, once: step.fixed_text?.once ?? false } : undefined })} />
            {step.fixed_text && <Toggle checked={step.fixed_text.once} onChange={(v) => set({ fixed_text: { ...step.fixed_text!, once: v } })} label="Only the first time this step answers" />}
          </div>
        </Field>
        <div className="field">
          <span className="field__label">Kind of step</span>
          <div className="stack">
            {/* There's exactly one start step, so this isn't a checkbox: the start can only move. */}
            {draft.bot?.start_state === id ? (
              <p className="start-note"><span className="tag tag--start">Start</span> The conversation starts here. To start somewhere else, open that step and choose &quot;Start the conversation here&quot;.</p>
            ) : (
              <div className="start-note">
                <button type="button" className="button button--quiet" onClick={() => update((d) => ({ ...d, bot: { ...d.bot, start_state: id } }))}>Start the conversation here</button>
                <span className="field__hint">{draft.bot?.start_state ? `Now it starts in "${draft.bot.start_state}". A bot has one start.` : "A bot has one start."}</span>
              </div>
            )}
            <Toggle checked={step.terminal} onChange={(v) => set({ terminal: v })} label="The conversation ends here" />
            {/* in_character stays in the spec (for overlay checks) but isn't offered here: it changes nothing someone building a bot would notice. */}
          </div>
        </div>
      </div>

      {!step.terminal && (
        <WaysOut draft={draft} step={id} issues={issues} update={update} go={go} />
      )}

      <div className="panel__actions panel__actions--end">
        <button type="button" className="button button--danger" onClick={remove}>Remove this step</button>
      </div>
    </section>
  );
}

/** Pick information the bot already keeps, or add new information right here. */
function CollectedInformation({ draft, step, value, onChange, update }: { draft: Draft; step: string; value: string[]; onChange: (v: string[]) => void; update: Update }) {
  const [text, setText] = useState("");
  const modelFilled = Object.entries(draft.slots ?? {}).filter(([, s]) => s.fill_by !== "engine").map(([k]) => k);
  const add = () => {
    const description = text.trim();
    if (!description) return;
    update((d) => {
      const id = uniqueId(slotName(description), Object.keys(d.slots ?? {}));
      const slots = { ...d.slots, [id]: { type: "text" as const, description, fill_by: "llm" as const } };
      const states = { ...d.states, [step]: { ...d.states[step], collects: [...(d.states[step].collects ?? []), id] } };
      return { ...d, slots, states };
    });
    setText("");
  };
  return (
    <div className="stack">
      {/* Only information the model fills in; the code sets the rest itself. */}
      {modelFilled.length > 0 && <PickMany value={value} options={modelFilled} onChange={onChange} />}
      <div className="phrases__add">
        <input className="input" value={text} aria-label="New information" placeholder="For example: what the customer wants help with"
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
        <button type="button" className="button button--quiet" onClick={add} disabled={!text.trim()}>Add</button>
      </div>
    </div>
  );
}

function CountersHere({ draft, step, value, onChange, update }: { draft: Draft; step: string; value: string[]; onChange: (v: string[]) => void; update: Update }) {
  const [text, setText] = useState("");
  const counters = Object.keys(draft.counters ?? {});
  const add = () => {
    const description = text.trim();
    if (!description) return;
    update((d) => {
      const base = slotName(description).replace(/^info_/, "count_").replace(/^information$/, "counter");
      const id = uniqueId(base, Object.keys(d.counters ?? {}));
      const all = { ...d.counters, [id]: { description } };
      const states = { ...d.states, [step]: { ...d.states[step], count: [...(d.states[step].count ?? []), id] } };
      return { ...d, counters: all, states };
    });
    setText("");
  };
  return (
    <div className="stack">
      {counters.length > 0 && <PickMany value={value} options={counters} onChange={onChange} />}
      <div className="phrases__add">
        <input className="input" value={text} aria-label="New counter" placeholder="For example: practice rounds"
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
        <button type="button" className="button button--quiet" onClick={add} disabled={!text.trim()}>Add</button>
      </div>
    </div>
  );
}

function Guards({ guards, onChange }: { guards: Guard[]; onChange: (g: Guard[]) => void }) {
  const find = <K extends string>(k: K) => guards.find((g) => k in g) as Record<K, any> | undefined;
  const toggle = (k: string, on: boolean, value: Guard) => onChange(on ? [...guards.filter((g) => !(k in g)), value] : guards.filter((g) => !(k in g)));
  const maxWords = find("max_words");
  const maxQ = find("max_questions");
  const numbers = find("strip_numbers");
  return (
    <div className="field">
      <span className="field__label">Checks on the model's reply</span>
      <p className="field__hint">Applied by code after the model answers. A reply that fails is retried once, then shortened.</p>
      <div className="stack">
        {/* strip_lettered_options stays in the engine but isn't offered here: too specific to be useful in most bots. */}
        <Toggle checked={!!maxWords} onChange={(v) => toggle("max_words", v, { max_words: 60 })} label="Limit the number of words" />
        {maxWords && <label className="inline guard-detail">at most <NumberInput min={1} value={maxWords.max_words} onChange={(n) => toggle("max_words", true, { max_words: Math.max(1, n) })} /> words</label>}
        <Toggle checked={!!maxQ} onChange={(v) => toggle("max_questions", v, { max_questions: 1 })} label="Limit the number of questions" />
        {maxQ && <label className="inline guard-detail">at most <NumberInput value={maxQ.max_questions} onChange={(n) => toggle("max_questions", true, { max_questions: n })} /> questions</label>}
        <Toggle checked={!!find("strip_contact_details")} onChange={(v) => toggle("strip_contact_details", v, { strip_contact_details: true })} label="Never let the bot write contact details itself" />
        <p className="field__hint guard-detail">Removes sentences with a phone number, email address, web address or street address. Put real contact details in the fixed text.</p>
        <Toggle checked={!!numbers} onChange={(v) => toggle("strip_numbers", v, { strip_numbers: { min_digits: 2 } })} label="Never let the bot write any number itself" />
        <p className="field__hint guard-detail">Stricter: also removes prices, sizes and opening hours. For steps where no number may be made up, like the safety step.</p>
        {numbers && <label className="inline guard-detail">numbers of <NumberInput min={1} value={numbers.strip_numbers.min_digits} onChange={(n) => toggle("strip_numbers", true, { strip_numbers: { min_digits: Math.max(1, n) } })} /> digits or more</label>}
      </div>
    </div>
  );
}

function Overrides({ draft, id, value, onChange }: { draft: Draft; id: string; value: Draft["states"][string]["override_rules"]; onChange: (v: Draft["states"][string]["override_rules"]) => void }) {
  const rules = Object.entries(draft.rules ?? {}).filter(([, r]) => r.overridable !== false);
  if (!rules.length) return null;
  return (
    <div className="field field--wide">
      <span className="field__label">General rules that don't apply in this step</span>
      <p className="field__hint">Only for rules that clash with this step's instruction. Say why, so the next person understands.</p>
      <div className="stack">
        {rules.map(([rid, r]) => {
          const current = value.find((o) => o.rule === rid);
          return (
            <div key={rid} className="override">
              <Toggle checked={!!current} onChange={(on) => onChange(on ? [...value, { rule: rid, reason: "" }] : value.filter((o) => o.rule !== rid))} label={`${rid}: ${r.text.slice(0, 90)}${r.text.length > 90 ? "…" : ""}`} />
              {current && <Text value={current.reason} placeholder="Why not here?" onChange={(v) => onChange(value.map((o) => (o.rule === rid ? { ...o, reason: v } : o)))} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Ways out
// ---------------------------------------------------------------------------

function WaysOut({ draft, step, issues, update, go }: { draft: Draft; step: string; issues: Issue[]; update: Update; go: (r: Route) => void }) {
  const order = checkOrder(draft, step);
  const own = order.filter((c) => !c.global).map((c) => c.t);
  const [problem, setProblem] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const { isOpen, toggle, openOne, setAll, renamed } = useOpen(own.filter((t) => wayIssues(issues, draft, t).some((i) => i.severity === "error")).map((t) => t.id));
  const reorder = (next: Checked[], movedId: string) => {
    const p = prioritiesAfterMove(next, movedId);
    if (!p) { setProblem("There's no room between those two ways out from any step. Move one of them first."); return; }
    setProblem(null);
    const moved = next.find((c) => c.t.id === movedId);
    setInfo(moved?.global ? `"${movedId}" works in every step, so it moved in every step's list, not only in this one.` : null);
    update((d) => ({ ...d, transitions: d.transitions.map((t) => (t.id in p ? { ...t, priority: p[t.id] } : t)) }));
  };
  // A new way out goes at the end of the order; it can be moved from there.
  const add = () => {
    const to = Object.keys(draft.states).find((s) => s !== step) ?? step;
    const id = freeName(wayBase({ from: step, to }), draft.transitions.map((t) => t.id));
    update((d) => {
      const last = checkOrder(d, step).at(-1)?.t.priority;
      return {
        ...d,
        transitions: [...d.transitions, { id, from: step, to, when: { always: true }, priority: last === undefined ? 50 : last - 10, reset: [], set: {} }],
      };
    });
    openOne(id);
  };
  return (
    <section className="ways">
      <h3>Ways out of this step</h3>
      <p className="panel__intro">On every message the bot checks these from top to bottom and takes the first one that matches. Drag them, or use the arrows, to change the order.</p>
      {own.length > 1 && <OpenAll ids={own.map((t) => t.id)} isOpen={isOpen} setAll={setAll} />}
      {order.length > 0 && (
        <CheckOrderList items={order} draft={draft} safety={(draft.triggers ?? []).length > 0} onReorder={reorder}
          onOpenGlobal={() => go({ section: "steps", item: "*" })}
          isOpen={isOpen} onToggle={toggle} issuesOf={(t) => wayIssues(issues, draft, t)}
          editor={(t) => <WayOut t={t} draft={draft} step={step} issues={issues} update={update} go={go} onRenamed={renamed} />} />
      )}
      {problem && <p className="notice notice--bad" role="alert">{problem}</p>}
      {info && <p className="notice" role="status">{info}</p>}
      {own.length === 0 && <p className="muted">No ways out of its own yet. Without one, the conversation stays in this step{order.length ? " unless a way out from any step matches" : ""}.</p>}
      <button type="button" className="button" onClick={add}>Add a way out</button>
    </section>
  );
}

/** Which ways out are unfolded. Starts with the given ones (for example those with errors). */
function useOpen(initial: string[]) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(initial));
  return {
    isOpen: (id: string) => open.has(id),
    toggle: (id: string) => setOpen((o) => { const n = new Set(o); n.has(id) ? n.delete(id) : n.add(id); return n; }),
    openOne: (id: string) => {
      setOpen((o) => new Set(o).add(id));
      // After it unfolds, bring it into view.
      requestAnimationFrame(() => document.getElementById(`way-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
    },
    setAll: (ids: string[], on: boolean) => setOpen(on ? new Set(ids) : new Set()),
    /** Keeps a way out unfolded when its automatic name changes. */
    renamed: (from: string, to: string) => setOpen((o) => { if (!o.has(from)) return o; const n = new Set(o); n.delete(from); n.add(to); return n; }),
  };
}

function OpenAll({ ids, isOpen, setAll }: { ids: string[]; isOpen: (id: string) => boolean; setAll: (ids: string[], on: boolean) => void }) {
  const allOpen = ids.every(isOpen);
  return <button type="button" className="link" onClick={() => setAll(ids, !allOpen)}>{allOpen ? "Fold all" : "Unfold all"}</button>;
}

const wayIssues = (issues: Issue[], draft: Draft, t: Transition) => {
  const n = draft.transitions.indexOf(t);
  return issues.filter((i) => i.where === `transitions.${t.id}` || i.where === `transitions.${n}` || i.where.startsWith(`transitions.${n}.`));
};

/**
 * The order a step's ways out are checked in, as one short list. Own ways out can be dragged
 * or moved with the arrows; ways out from any step are shown in place but moved on their own screen.
 */
function CheckOrderList({ items, draft, safety, onReorder, onOpenGlobal, isOpen, onToggle, issuesOf, editor, globalScreen = false }: {
  items: Checked[];
  draft: Draft;
  safety: boolean;
  onReorder: (next: Checked[], movedId: string) => void;
  onOpenGlobal?: () => void;
  /** Each line the user can edit folds open to its editor, inside the list. */
  isOpen: (id: string) => boolean;
  onToggle: (id: string) => void;
  issuesOf: (t: Transition) => Issue[];
  editor: (t: Transition) => ReactNode;
  /** On the "from any step" screen every line can move. */
  globalScreen?: boolean;
}) {
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<{ index: number; after: boolean } | null>(null);
  // Every line can move. Ways out from any step are edited on their own screen, not here.
  const editable = (c: Checked) => globalScreen || !c.global;
  const drop = () => {
    if (dragging !== null && over) {
      let to = over.index + (over.after ? 1 : 0);
      if (dragging < to) to -= 1;
      if (to !== dragging) onReorder(move(items, dragging, to), items[dragging].t.id);
    }
    setDragging(null);
    setOver(null);
  };
  return (
    <ol className="order" aria-label="Order in which the ways out are checked">
      {safety && <li className="order__item order__item--fixed order__item--safety"><div className="order__row"><span className="order__text">Safety and boundaries are always checked first.</span></div></li>}
      {items.map((c, i) => {
        const phase = phaseOf(c.t.when, draft);
        const canEdit = editable(c);
        const open = canEdit && isOpen(c.t.id);
        const cls = ["order__item", `order__item--${lineOf(c.t.when)}`, !canEdit && "order__item--general", dragging === i && "order__item--dragging",
          over?.index === i && (over.after ? "order__item--drop-after" : "order__item--drop-before")].filter(Boolean).join(" ");
        return (
          <li key={c.t.id} id={`way-${c.t.id}`} className={cls}
            onDragOver={(e) => { if (dragging === null) return; e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); setOver({ index: i, after: e.clientY > r.top + r.height / 2 }); }}
            onDrop={(e) => { e.preventDefault(); drop(); }}>
            <div className="order__row">
              <span className="order__handle" draggable aria-hidden title="Drag to change the order"
                onDragStart={(e) => { setDragging(i); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", c.t.id); const li = e.currentTarget.closest("li"); if (li) e.dataTransfer.setDragImage(li, 16, 16); }}
                onDragEnd={() => { setDragging(null); setOver(null); }}>⠿</span>
              <span className="order__text">
                {canEdit ? (
                  <button type="button" className="order__open" aria-expanded={open} onClick={() => onToggle(c.t.id)}>
                    <span className="order__chevron" aria-hidden>{open ? "▾" : "▸"}</span>
                    <span>Go to <strong>{c.t.to}</strong> <span className="muted">when {describe(c.t.when)}</span></span>
                  </button>
                ) : <span>Go to <strong>{c.t.to}</strong> <span className="muted">when {describe(c.t.when)}</span></span>}
                {c.global && !globalScreen && <span className="tag">from any step</span>}
                {phase === "after" && <span className="tag">after the reply</span>}
                {phase === "both" && <span className="tag">also after the reply</span>}
                <IssueCount issues={issuesOf(c.t)} />
              </span>
              <span className="order__buttons">
                {!canEdit && onOpenGlobal && <button type="button" className="link order__edit" onClick={onOpenGlobal}>Edit</button>}
                <button type="button" className="icon-button" aria-label={`Move "${c.t.id}" up`} disabled={i === 0} onClick={() => onReorder(move(items, i, i - 1), c.t.id)}>↑</button>
                <button type="button" className="icon-button" aria-label={`Move "${c.t.id}" down`} disabled={i === items.length - 1} onClick={() => onReorder(move(items, i, i + 1), c.t.id)}>↓</button>
              </span>
            </div>
            {canEdit && open && <div className="order__editor">{editor(c.t)}</div>}
          </li>
        );
      })}
    </ol>
  );
}

function GlobalWays({ draft, issues, update, go }: { draft: Draft; issues: Issue[]; update: Update; go: (r: Route) => void }) {
  const list = globalWays(draft).map((t) => ({ t, i: draft.transitions.indexOf(t) })).sort((a, b) => b.t.priority - a.t.priority || a.i - b.i).map(({ t }) => t);
  const { isOpen, toggle, openOne, setAll, renamed } = useOpen(list.filter((t) => wayIssues(issues, draft, t).some((i) => i.severity === "error")).map((t) => t.id));
  const reorder = (next: Checked[]) => {
    const p = globalPriorities(next.map((c) => c.t));
    update((d) => ({ ...d, transitions: d.transitions.map((t) => (t.id in p ? { ...t, priority: p[t.id] } : t)) }));
  };
  const add = () => {
    const to = Object.keys(draft.states)[0];
    const id = freeName(wayBase({ from: "*", to }), draft.transitions.map((t) => t.id));
    update((d) => {
      const lowest = Math.min(...globalWays(d).map((t) => t.priority), 110);
      return { ...d, transitions: [...d.transitions, { id, from: "*", to, when: { always: true }, priority: lowest - 10, reset: [], set: {} }] };
    });
    openOne(id);
  };
  return (
    <section className="panel">
      <header className="panel__head">
        <button type="button" className="back" onClick={() => go({ section: "steps" })}>All steps</button>
        <h2>Ways out from any step</h2>
        <p className="panel__intro">For things a user can say anywhere, like wanting to stop. Each step shows these in its own list of ways out; there you can place the step's own ways out above or below them.</p>
      </header>
      {list.length > 1 && <OpenAll ids={list.map((t) => t.id)} isOpen={isOpen} setAll={setAll} />}
      {list.length > 0 && <CheckOrderList items={list.map((t) => ({ t, global: true }))} draft={draft} safety={(draft.triggers ?? []).length > 0} onReorder={reorder} globalScreen
        isOpen={isOpen} onToggle={toggle} issuesOf={(t) => wayIssues(issues, draft, t)}
        editor={(t) => <WayOut t={t} draft={draft} step="*" issues={issues} update={update} go={go} onRenamed={renamed} />} />}
      <button type="button" className="button" onClick={add}>Add a way out from any step</button>
    </section>
  );
}

function WayOut({ t, draft, step, issues, update, go, onRenamed }: { t: Transition; draft: Draft; step: string; issues: Issue[]; update: Update; go: (r: Route) => void; onRenamed: (from: string, to: string) => void }) {
  const set = (patch: Partial<Transition>) => update((d) => ({ ...d, transitions: d.transitions.map((x) => (x.id === t.id ? { ...x, ...patch } : x)) }));
  // The name follows where the way out goes; tests that expect it follow too.
  const setTo = (to: string) => {
    const id = freeName(wayBase({ from: t.from, to }), draft.transitions.map((x) => x.id), t.id);
    update((d) => renameFired({ ...d, transitions: d.transitions.map((x) => (x.id === t.id ? { ...x, to } : x)) }, "transition", t.id, id));
    if (id !== t.id) onRenamed(t.id, id);
  };
  const own = wayIssues(issues, draft, t);
  const others = t.from !== "*" ? sources(draft, t.from).filter((s) => s !== step) : [];
  const keepable = [...Object.keys(draft.slots ?? {}), ...Object.keys(draft.counters ?? {})];
  return (
    <div className="way">
        <div className="way__sentence">
          <span>Go to</span>
          <Choice value={t.to} options={Object.keys(draft.states).map((s) => [s, s])} onChange={setTo} />
        </div>
        {own.length > 0 && <IssueList issues={own} draft={draft} go={go} compact />}
        <ConditionEditor value={t.when} draft={draft} signals={step === "*" ? [] : signalsOf(draft, step)} onChange={(when) => set({ when })} />
        <div className="way__settings">
          <Field label="Forget when taking this way" hint={t.reset.length ? undefined : "Nothing is forgotten: everything the bot knows is kept."}>
            <PickMany value={t.reset} options={keepable} onChange={(reset) => set({ reset })} empty="The bot doesn't keep any information yet." />
          </Field>
          <Field label="Why (note for designers)">
            <Text value={t.note} onChange={(v) => set({ note: v || undefined })} placeholder="Optional" />
          </Field>
        </div>
        {others.length > 0 && <p className="muted">Also a way out of: {others.join(", ")}.</p>}
        <div className="way__actions">
          <button type="button" className="button button--quiet button--danger" onClick={() => update((d) => ({ ...d, transitions: d.transitions.filter((x) => x.id !== t.id) }))}>Remove this way out</button>
        </div>
    </div>
  );
}
