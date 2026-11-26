/**
 * Why the bot answered the way it did, for one message: the step, the way out it took and why,
 * safety checks, what the reply checks changed, what it collected, and self-check questions
 * answered "no". Written in the studio's own words, with links to the parts of the bot involved.
 */
import { Fragment } from "react";
import type { Draft, Fired, Reply } from "../api";
import { describe, type Route } from "../model";

const GUARD_LABELS: [RegExp, string][] = [
  [/^strip_numbers removed/, "Removed a sentence with a number (\"Never let the bot write any number itself\")."],
  [/^strip_contact_details removed/, "Removed a sentence with contact details (\"Never let the bot write contact details itself\")."],
  [/^strip_phone_numbers removed/, "Removed a sentence with a phone number."],
  [/^strip_lettered_options removed/, "Removed written-out A) B) C) options."],
  [/^max_words: truncated to (\d+)/, "Cut the reply to the word limit ($1 words)."],
  [/^word_range: accepted at (\d+) words \(target ([\d-]+)\)/, "Accepted the reply at $1 words, outside the target of $2."],
  [/^max_questions: kept (\d+)/, "Removed extra questions (kept $1)."],
  [/^fixed_text of (\w+) added/, "Added the fixed text of \"$1\"."],
];
const guardLabel = (note: string) => {
  for (const [re, label] of GUARD_LABELS) {
    const m = note.match(re);
    if (m) return label.replace(/\$(\d)/g, (_, i: string) => m[Number(i)] ?? "");
  }
  return note;
};

export function Explain({ reply, draft, go }: { reply: Reply | undefined; draft: Draft; go: (r: Route) => void }) {
  if (!reply) {
    return (
      <aside className="explain" aria-label="Why the bot answered this way">
        <h2>Why this answer?</h2>
        <p className="muted">Send a message. For each answer you'll see which step answered, which way out the bot took and why, and what it noticed and collected.</p>
      </aside>
    );
  }
  const t = reply.trace;
  const step = (id: string) => (
    <button type="button" className="link" onClick={() => go({ section: "steps", item: id })}>{id}</button>
  );
  const fired = (f: Fired | null) => {
    if (!f) return null;
    if (f.kind === "return") return <>A safety check had answered; the conversation went back to {step(f.to)}.</>;
    if (f.kind === "trigger") {
      const trig = (draft.triggers ?? []).find((x) => x.id === f.id);
      const via = f.via === "keywords" ? "its phrases matched" : f.via === "intent" ? "the intent matched" : "the model flagged a safety concern in its own reply";
      return <>The {trig?.kind === "boundary" ? "boundary" : "safety"} check <strong>{f.id}</strong> fired ({via}) and went to {step(trig?.action.goto ?? "")}.</>;
    }
    const way = (draft.transitions ?? []).find((x) => x.id === f.id);
    const from = way?.from === "*" ? "from any step" : "";
    return <>Took the way out to {step(way?.to ?? "?")} {from && <span className="tag">{from}</span>} because the user <strong>{way ? describe(way.when).replace(/^says/, "said").replace(/^means/, "meant") : f.id}</strong>.</>;
  };
  const signals = t.model?.signals ?? [];
  const updates = Object.entries(t.model?.slotUpdates ?? {});
  const misses = Object.entries(t.model?.checklist ?? {}).filter(([, ok]) => !ok).map(([id]) => id);
  const guards = t.guards.filter((g) => !g.startsWith("fixed_text"));
  const slots = Object.entries(t.slots).filter(([, v]) => v !== null && v !== "");
  const counters = Object.entries(t.counters).filter(([, v]) => v > 0);

  return (
    <aside className="explain" aria-label="Why the bot answered this way">
      <h2>Why this answer?</h2>
      <p className="explain__user">Message {t.turn}: <q>{t.user}</q></p>

      <ol className="explain__steps">
        <li>
          <h3>Before the answer</h3>
          {t.before ? <p>{fired(t.before)}</p> : <p>Stayed in {step(t.stateBefore)}: no way out matched.</p>}
          {t.clarified && <p>The bot wasn't sure what the user meant ({t.facts.unsureOf}), so it asked.</p>}
        </li>
        <li>
          <h3>The answer</h3>
          <p>Answered in {step(t.answeredIn)}.</p>
          {guards.length > 0 && <ul className="explain__list">{guards.map((g) => <li key={g}>{guardLabel(g)}</li>)}</ul>}
          {(t.model?.attempts ?? 1) > 1 && (
            <p className="explain__warn">The model needed {t.model!.attempts} tries: {t.model!.problems.join(" ")}</p>
          )}
          {misses.length > 0 && <p className="explain__warn">Self-check answered "no": {misses.join(", ")}.</p>}
        </li>
        <li>
          <h3>After the answer</h3>
          {t.after ? <p>{fired(t.after)}</p> : t.stateAfter === t.answeredIn ? <p>Stays in {step(t.stateAfter)} for the next message.</p> : <p>The next message arrives in {step(t.stateAfter)}.</p>}
        </li>
      </ol>

      <h3>What the bot noticed</h3>
      <dl className="explain__facts">
        <dt>Phrases</dt><dd>{t.facts.keywordHits.length ? t.facts.keywordHits.join(", ") : <span className="muted">none matched</span>}</dd>
        <dt>Intent</dt><dd>{t.facts.intent ? `${t.facts.intent} (${Math.round(t.facts.intentConfidence * 100)}% sure)` : t.facts.unsureOf ? `maybe ${t.facts.unsureOf}` : <span className="muted">none</span>}</dd>
        <dt>Model judged</dt><dd>{signals.length ? signals.map((s) => `${s.name} (${Math.round(s.confidence * 100)}%)`).join(", ") : <span className="muted">nothing</span>}</dd>
        {t.model?.safetyConcern && <><dt>Safety</dt><dd className="explain__warn">The model flagged a safety concern.</dd></>}
      </dl>

      <h3>Information the bot keeps</h3>
      {slots.length === 0 && counters.length === 0 ? <p className="muted">Nothing yet.</p> : (
        <dl className="explain__facts">
          {slots.map(([k, v]) => (
            <Fragment key={`s${k}`}><dt>{k}</dt><dd>{String(v)}{updates.some(([u]) => u === k) && <span className="tag">new</span>}</dd></Fragment>
          ))}
          {counters.map(([k, v]) => (<Fragment key={`c${k}`}><dt>{k}</dt><dd>{v}</dd></Fragment>))}
        </dl>
      )}
    </aside>
  );
}
