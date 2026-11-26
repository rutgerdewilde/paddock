/** The linter's messages: what's wrong, why, how to fix, and a link to the place it's about. */
import { useState } from "react";
import type { Draft, Issue } from "../api";
import { routeOf, type Route } from "../model";

const LABEL = { error: "To fix", warning: "To check", note: "Note" } as const;

export function IssueList({ issues, draft, go, compact }: { issues: Issue[]; draft: Draft; go: (r: Route) => void; compact?: boolean }) {
  return (
    <ul className={`issues${compact ? " issues--compact" : ""}`}>
      {issues.map((i, n) => <IssueItem key={`${i.rule}-${i.where}-${n}`} issue={i} draft={draft} go={go} compact={compact} />)}
    </ul>
  );
}

function IssueItem({ issue, draft, go, compact }: { issue: Issue; draft: Draft; go: (r: Route) => void; compact?: boolean }) {
  const [open, setOpen] = useState(!compact);
  return (
    <li className={`issue issue--${issue.severity}`}>
      <div className="issue__head">
        <span className="issue__severity">{LABEL[issue.severity]}</span>
        <button type="button" className="issue__where" onClick={() => go(routeOf(issue, draft))} title="Go to this part">
          {issue.where}
        </button>
      </div>
      <p className="issue__message">{issue.message}</p>
      {issue.examples?.length ? <p className="issue__examples">For example: {issue.examples.map((e) => `"${e}"`).join(", ")}</p> : null}
      {open ? (
        <dl className="issue__detail">
          <dt>Why it matters</dt><dd>{issue.why}</dd>
          <dt>How to fix</dt><dd>{issue.fix}</dd>
        </dl>
      ) : (
        <button type="button" className="link" onClick={() => setOpen(true)}>Why, and how to fix</button>
      )}
    </li>
  );
}

export function IssuesPanel({ issues, draft, go }: { issues: Issue[]; draft: Draft; go: (r: Route) => void }) {
  const [showNotes, setShowNotes] = useState(false);
  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");
  const notes = issues.filter((i) => i.severity === "note");
  const shown = [...errors, ...warnings, ...(showNotes ? notes : [])];
  return (
    <section className="side-panel" aria-labelledby="issues-title">
      <div className="side-panel__head">
        <h2 id="issues-title">What the checker found</h2>
        <p className="side-panel__summary">
          {errors.length === 0 && warnings.length === 0
            ? "Nothing to fix or check."
            : [errors.length && `${errors.length} to fix`, warnings.length && `${warnings.length} to check`].filter(Boolean).join(", ") + "."}
        </p>
      </div>
      {shown.length > 0 && <IssueList issues={shown} draft={draft} go={go} compact />}
      {notes.length > 0 && (
        <button type="button" className="link" onClick={() => setShowNotes(!showNotes)}>
          {showNotes ? "Hide notes" : `Show ${notes.length} note${notes.length > 1 ? "s" : ""}`}
        </button>
      )}
    </section>
  );
}
