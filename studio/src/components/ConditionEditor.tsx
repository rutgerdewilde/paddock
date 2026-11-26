/**
 * Builds a condition from plain choices: "the user says one of these phrases", "the model signals",
 * "after 3 turns", combined with all / one of / not. Nested conditions get their own indented block.
 */
import type { Condition } from "@shell/schema";
import type { Draft } from "../api";
import { emptyCondition, KIND_LABEL, kindOf, signalName, type ConditionKind } from "../model";
import { Choice, NumberInput, PickMany } from "./fields";

const ORDER: ConditionKind[] = ["keywords", "intent", "signal", "turns", "counter", "filled", "slot", "any", "all", "not", "always"];

export function ConditionEditor({ value, onChange, draft, signals, depth = 0, onRemove }: {
  value: Condition;
  onChange: (c: Condition) => void;
  draft: Draft;
  /** Signals the step declares, offered for "the model signals". */
  signals?: string[];
  depth?: number;
  onRemove?: () => void;
}) {
  const kind = kindOf(value);
  const ids = (o: Record<string, unknown> | undefined) => Object.keys(o ?? {});

  const body = (() => {
    switch (kind) {
      case "keywords": {
        const v = value as { keywords: string };
        return <Choice value={v.keywords} options={ids(draft.keyword_sets).map((k) => [k, draft.keyword_sets[k].description ? `${k}: ${draft.keyword_sets[k].description}` : k])} onChange={(k) => onChange({ keywords: k })} />;
      }
      case "intent": {
        const v = value as { intent: string };
        return <Choice value={v.intent} options={ids(draft.intents).map((k) => [k, k])} onChange={(k) => onChange({ intent: k })} />;
      }
      case "signal": {
        const v = value as { signal: { name: string; min_confidence?: number; description?: string } };
        const sentence = v.signal.description ?? "";
        return (
          <div className="stack">
            <input className="input" aria-label="What the model judges" value={sentence}
              placeholder={v.signal.name ? v.signal.name.replace(/_/g, " ") : "the user is ready to choose how to practise"}
              onChange={(e) => {
                const description = e.target.value;
                const name = signalName(description) || v.signal.name;
                onChange({ signal: { ...v.signal, name, description } });
              }} />
            <div className="row">
              <label className="inline">
                and is at least
                <NumberInput value={Math.round((v.signal.min_confidence ?? 0.5) * 100)} onChange={(n) => onChange({ signal: { ...v.signal, min_confidence: Math.min(100, n) / 100 } })} />% sure
              </label>
              {v.signal.name && <span className="muted signal-name">Signal: {v.signal.name}</span>}
            </div>
          </div>
        );
      }
      case "turns": {
        const v = value as { turns_in_state: { gte: number } };
        return <label className="inline">after <NumberInput min={1} value={v.turns_in_state.gte} onChange={(n) => onChange({ turns_in_state: { gte: Math.max(1, n) } })} /> messages from the user in this step</label>;
      }
      case "counter": {
        const v = value as { counter: { name: string; gte?: number } };
        return (
          <div className="row">
            <Choice value={v.counter.name} options={ids(draft.counters).map((k) => [k, k])} onChange={(k) => onChange({ counter: { ...v.counter, name: k } })} />
            <label className="inline">reaches <NumberInput value={v.counter.gte} onChange={(n) => onChange({ counter: { name: v.counter.name, gte: n } })} /></label>
          </div>
        );
      }
      case "filled": {
        const v = value as { slots_filled: string[] };
        return <PickMany value={v.slots_filled} options={ids(draft.slots)} onChange={(s) => onChange({ slots_filled: s })} empty="Add information the bot keeps first." />;
      }
      case "slot": {
        const v = value as { slot: { name: string; equals?: string | number | boolean; not_equals?: string | number | boolean } };
        const slot = draft.slots?.[v.slot.name];
        const negate = v.slot.equals === undefined;
        const current = negate ? v.slot.not_equals : v.slot.equals;
        const set = (val: string | number | boolean, neg = negate) => onChange({ slot: neg ? { name: v.slot.name, not_equals: val } : { name: v.slot.name, equals: val } });
        return (
          <div className="row">
            <Choice value={v.slot.name} options={ids(draft.slots).map((k) => [k, k])} onChange={(k) => onChange({ slot: { name: k, equals: draft.slots[k]?.type === "boolean" ? true : "" } })} />
            <Choice value={negate ? "not" : "is"} options={[["is", "is"], ["not", "is not"]]} onChange={(o) => set(current ?? "", o === "not")} />
            {slot?.type === "boolean" ? (
              <Choice value={String(current)} options={[["true", "yes"], ["false", "no"]]} onChange={(b) => set(b === "true")} />
            ) : slot?.type === "enum" ? (
              <Choice value={String(current ?? "")} options={(slot.values ?? []).map((x) => [x, x])} onChange={(x) => set(x)} />
            ) : (
              <input className="input" value={String(current ?? "")} aria-label="Value" onChange={(e) => set(slot?.type === "number" ? Number(e.target.value) : e.target.value)} />
            )}
          </div>
        );
      }
      case "all":
      case "any": {
        const list = (value as { all?: Condition[]; any?: Condition[] })[kind]!;
        const put = (xs: Condition[]) => onChange((kind === "all" ? { all: xs } : { any: xs }) as Condition);
        return (
          <div className="nested">
            {list.map((c, i) => (
              <ConditionEditor key={i} value={c} draft={draft} signals={signals} depth={depth + 1}
                onChange={(n) => put(list.map((x, j) => (j === i ? n : x)))}
                // A group needs two; removing down to one turns the group back into that single condition.
                onRemove={() => { const rest = list.filter((_, j) => j !== i); rest.length === 1 ? onChange(rest[0]) : put(rest); }} />
            ))}
            {kind === "any" && list.some((c) => "always" in c) && (
              <p className="condition__warning" role="alert">
                One of these is "Always (anything else)", so this whole group is always true and the other conditions don't matter. Change it or remove it.
              </p>
            )}
            <button type="button" className="button button--quiet" onClick={() => put([...list, { always: true }])}>Add a condition</button>
          </div>
        );
      }
      case "not":
        return (
          <div className="nested">
            <ConditionEditor value={(value as { not: Condition }).not} draft={draft} signals={signals} depth={depth + 1} onChange={(n) => onChange({ not: n })} />
          </div>
        );
      default:
        return null;
    }
  })();

  return (
    <div className={`condition condition--depth-${Math.min(depth, 3)}`}>
      <div className="condition__head">
        <Choice value={kind} options={ORDER.map((k) => [k, KIND_LABEL[k]])}
          onChange={(k) => onChange(k === kind ? value : emptyCondition(k, draft, signals, value))} />
        {onRemove && <button type="button" className="icon-button" aria-label="Remove this condition" onClick={onRemove}>×</button>}
      </div>
      {body && <div className="condition__body">{body}</div>}
    </div>
  );
}
