/** Small form building blocks, all keyboard-usable and labelled. */
import { cloneElement, isValidElement, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";
import { ID_PATTERN } from "../model";

export function Field({ label, hint, children, wide }: { label: string; hint?: ReactNode; children: ReactNode; wide?: boolean }) {
  const id = useId();
  return (
    <div className={`field${wide ? " field--wide" : ""}`}>
      <label htmlFor={id} className="field__label">{label}</label>
      {hint && <p className="field__hint">{hint}</p>}
      <div className="field__control" data-for={id}>{withId(children, id)}</div>
    </div>
  );
}

/** Gives the form control the label's id, so clicking the label focuses it. */
function withId(children: ReactNode, id: string): ReactNode {
  if (!isValidElement(children)) return children;
  const el = children as ReactElement<{ id?: string }>;
  return cloneElement(el, { id: el.props.id ?? id });
}

export function Text({ value, onChange, placeholder, id }: { value: string | undefined; onChange: (v: string) => void; placeholder?: string; id?: string }) {
  return <input id={id} className="input" value={value ?? ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
}

export function NumberInput({ value, onChange, min = 0, id }: { value: number | undefined; onChange: (v: number) => void; min?: number; id?: string }) {
  return (
    <input id={id} className="input input--number" type="number" min={min} value={value ?? ""}
      onChange={(e) => onChange(e.target.value === "" ? min : Number(e.target.value))} />
  );
}

export function LongText({ value, onChange, placeholder, rows = 4, id }: { value: string | undefined; onChange: (v: string) => void; placeholder?: string; rows?: number; id?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 640)}px`;
  }, [value]);
  return <textarea id={id} ref={ref} className="input input--long" rows={rows} value={value ?? ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
}

export function Choice<T extends string>({ value, options, onChange, id }: { value: T | undefined; options: [T, string][]; onChange: (v: T) => void; id?: string }) {
  return (
    <select id={id} className="input input--select" value={value ?? ""} onChange={(e) => onChange(e.target.value as T)}>
      {value === undefined || !options.some(([v]) => v === value) ? <option value="">Choose…</option> : null}
      {options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
    </select>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean | undefined; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={!!checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

/** A list of short texts: one per line, with a field to add more. */
export function Phrases({ value, onChange, placeholder, render, id }: {
  value: string[] | undefined; onChange: (v: string[]) => void; placeholder?: string; render?: (item: string) => ReactNode; id?: string;
}) {
  const [draft, setDraft] = useState("");
  const items = value ?? [];
  const add = () => {
    const v = draft.trim();
    if (!v) return;
    onChange([...items, v]);
    setDraft("");
  };
  return (
    <div className="phrases">
      {items.length > 0 && (
        <ul className="phrases__list">
          {items.map((item, i) => (
            <li key={`${item}-${i}`} className="phrases__item">
              <input className="input input--bare" value={item} aria-label="Edit"
                onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))} />
              {render?.(item)}
              <button type="button" className="icon-button" aria-label={`Remove "${item}"`} onClick={() => onChange(items.filter((_, j) => j !== i))}>×</button>
            </li>
          ))}
        </ul>
      )}
      <div className="phrases__add">
        <input id={id} className="input" value={draft} placeholder={placeholder ?? "Type and press Enter"}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
        <button type="button" className="button button--quiet" onClick={add} disabled={!draft.trim()}>Add</button>
      </div>
    </div>
  );
}

/** Several ids picked from a known list. */
export function PickMany({ value, options, onChange, empty }: { value: string[] | undefined; options: string[]; onChange: (v: string[]) => void; empty?: string }) {
  const set = new Set(value ?? []);
  if (!options.length) return <p className="muted">{empty ?? "Nothing to choose from yet."}</p>;
  return (
    <div className="pick-many">
      {options.map((o) => (
        <label key={o} className={`chip${set.has(o) ? " chip--on" : ""}`}>
          <input type="checkbox" checked={set.has(o)} onChange={(e) => onChange(e.target.checked ? [...set, o] : [...set].filter((x) => x !== o))} />
          {o}
        </label>
      ))}
    </div>
  );
}

/** An id that can be renamed; the change is applied on blur or Enter, and only if it is valid and free. */
export function IdInput({ value, taken, onRename, label = "Name", hideLabel = false }: { value: string; taken: string[]; onRename: (v: string) => void; label?: string; hideLabel?: boolean }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const problem =
    draft === value ? null
      : !ID_PATTERN.test(draft) ? "Use lowercase letters, digits and underscores, starting with a letter."
        : taken.includes(draft) ? "That name is already used." : null;
  const commit = () => { if (draft !== value && !problem) onRename(draft); else if (problem) setDraft(value); };
  return (
    <div className="id-input">
      {!hideLabel && <span className="id-input__label">{label}</span>}
      <input className="input input--id" value={draft} aria-label={label} aria-invalid={!!problem}
        onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />
      {problem && <span className="id-input__problem" role="alert">{problem}</span>}
    </div>
  );
}

/** The name of a step, phrase set, intent or rule, as the first field of its form. Renamed everywhere it's used. */
export function NameField({ value, taken, onRename, hint }: { value: string; taken: string[]; onRename: (v: string) => void; hint?: string }) {
  const [draft, setDraft] = useState(value);
  const id = useId();
  useEffect(() => setDraft(value), [value]);
  const problem =
    draft === value ? null
      : !ID_PATTERN.test(draft) ? "Use lowercase letters, digits and underscores, starting with a letter."
        : taken.includes(draft) ? "That name is already used." : null;
  const commit = () => { if (draft !== value && !problem) onRename(draft); else if (problem) setDraft(value); };
  return (
    <div className="field">
      <label htmlFor={id} className="field__label">Name</label>
      {hint && <p className="field__hint">{hint}</p>}
      <input id={id} className="input" value={draft} aria-invalid={!!problem}
        onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />
      {problem && <span className="id-input__problem" role="alert">{problem}</span>}
    </div>
  );
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="empty"><p>{children}</p>{action}</div>;
}
