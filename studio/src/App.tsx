/**
 * Paddock Studio: pick or create a bot, then edit it section by section. Every change is saved
 * a moment after typing stops, and the checker's verdict comes back with each save.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type BotSummary, type Draft, type Issue } from "./api";
import { issuesAt, syncSignals, type Route, type Section } from "./model";
import { Field, Text } from "./components/fields";
import { IssuesPanel } from "./components/Issues";
import { ConversationMap } from "./components/Map";
import { BotSection, ExtrasSection, InformationSection, IntentsSection, PhrasesSection, RulesSection, SafetySection, TestsSection, YamlSection } from "./components/Sections";
import { StepEditor, StepList } from "./components/Steps";
import { ChatPage, Playground } from "./chat/Playground";

// ---------------------------------------------------------------------------
// Routing: #/ for the list, #/bot/<id>/<section>/<item>, and #/chat/<id> for testers
// ---------------------------------------------------------------------------

interface Location { botId?: string; route: Route; chatOnly?: boolean }

function readHash(): Location {
  const [, kind, botId, section, ...rest] = decodeURIComponent(location.hash.slice(1)).split("/");
  if (kind === "chat" && botId) return { botId, route: { section: "try" }, chatOnly: true };
  if (kind !== "bot" || !botId) return { route: { section: "steps" } };
  return { botId, route: { section: (section as Section) || "steps", item: rest.join("/") || undefined } };
}

function useLocation(): [Location, (botId: string | undefined, r?: Route) => void] {
  const [loc, setLoc] = useState(readHash);
  useEffect(() => {
    const on = () => setLoc(readHash());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const go = useCallback((botId: string | undefined, r: Route = { section: "steps" }) => {
    location.hash = botId ? `/bot/${botId}/${r.section}${r.item ? `/${encodeURIComponent(r.item)}` : ""}` : "/";
  }, []);
  return [loc, go];
}

export function App() {
  const [loc, go] = useLocation();
  if (loc.chatOnly && loc.botId) return <ChatPage key={loc.botId} botId={loc.botId} />;
  return loc.botId ? <Editor key={loc.botId} botId={loc.botId} route={loc.route} go={(r) => go(loc.botId, r)} home={() => go(undefined)} /> : <BotList open={(id) => go(id)} />;
}

// ---------------------------------------------------------------------------
// The list of bots
// ---------------------------------------------------------------------------

function BotList({ open }: { open: (id: string) => void }) {
  const [bots, setBots] = useState<BotSummary[] | null>(null);
  const [name, setName] = useState("");
  const [template, setTemplate] = useState("blank");
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { api.list().then(setBots).catch((e) => setProblem(e.message)); }, []);
  const create = async () => {
    try { const { id } = await api.create(name, template); open(id); } catch (e) { setProblem((e as Error).message); }
  };
  return (
    <div className="home">
      <header className="home__head">
        <h1 className="wordmark"><img src="/paddock.svg" alt="Paddock" className="wordmark__logo" /><span>Studio</span></h1>
        <p className="home__lead">Design a conversation step by step: what the bot does in each step, how it moves on, and where it must stop. Then check it, test it and chat with it. Every bot is saved as one file in the workspace folder.</p>
      </header>
      <div className="home__grid">
        <section className="panel">
          <h2>Start a new bot</h2>
          <div className="form">
            <Field label="Name of the bot" wide><Text value={name} onChange={setName} placeholder="For example: Bike shop support" /></Field>
            <fieldset className="field field--wide templates">
              <legend className="field__label">Start from</legend>
              {[
                ["blank", "An empty bot", "One step to talk in, one to end, and a way to stop."],
                ["bike-shop", "A bike shop", "Customer support: repairs, warranty, prices and opening hours, without making up prices or policies."],
                ["exam-coach", "An exam coach", "Quizzes students before an exam, explains what they get stuck on, and won't write graded work."],
                ["cafe-practice", "French practice in a café", "The bot plays a waiter so learners can practise, with hints and feedback afterwards."],
                ["interview-practice", "An interview coach", "A complete example with a mock interview, safety checks and tests. Good to look at."],
              ].map(([value, label, hint]) => (
                <label key={value} className={`template${template === value ? " template--on" : ""}`}>
                  <input type="radio" name="template" value={value} checked={template === value} onChange={() => setTemplate(value)} />
                  <span className="template__label">{label}</span>
                  <span className="template__hint">{hint}</span>
                </label>
              ))}
            </fieldset>
          </div>
          {problem && <p className="notice notice--bad" role="alert">{problem}</p>}
          <div className="panel__actions"><button type="button" className="button" onClick={create} disabled={!name.trim()}>Create the bot</button></div>
        </section>
        <section className="panel">
          <h2>Open a bot</h2>
          {bots === null ? <p className="muted">Loading…</p> : bots.length === 0 ? <p className="muted">No bots yet. The first one you create appears here.</p> : (
            <ul className="bot-list">
              {bots.map((b) => (
                <li key={b.id}>
                  <button type="button" className="bot-list__item" onClick={() => open(b.id)}>
                    <span className="bot-list__name">{b.name}</span>
                    <span className="muted">changed {new Date(b.updated).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The editor
// ---------------------------------------------------------------------------

type SaveState = { kind: "saved" } | { kind: "saving" } | { kind: "waiting" } | { kind: "failed"; message: string };

const SECTIONS: [Section, string][] = [
  ["bot", "The bot"],
  ["steps", "Steps"],
  ["phrases", "Phrases"],
  ["intents", "Intents"],
  ["information", "Information"],
  ["rules", "General rules"],
  ["safety", "Safety and boundaries"],
  ["extras", "Extra instructions"],
  ["tests", "Tests"],
  ["try", "Try it"],
  ["yaml", "The file"],
];

function Editor({ botId, route, go, home }: { botId: string; route: Route; go: (r: Route) => void; home: () => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [save, setSave] = useState<SaveState>({ kind: "saved" });
  const [problem, setProblem] = useState<string | null>(null);
  const changed = useRef(false);
  const seq = useRef(0);

  const load = useCallback(() => {
    api.load(botId).then((b) => { setDraft(b.draft); setIssues(b.issues); changed.current = false; setSave({ kind: "saved" }); }).catch((e) => setProblem(e.message));
  }, [botId]);
  useEffect(load, [load]);

  // Save a moment after the last change; only the latest save's verdict is shown.
  useEffect(() => {
    if (!draft || !changed.current) return;
    setSave({ kind: "waiting" });
    const timer = setTimeout(async () => {
      const mine = ++seq.current;
      setSave({ kind: "saving" });
      try {
        const r = await api.save(botId, draft);
        if (mine !== seq.current) return;
        setIssues(r.issues);
        setSave({ kind: "saved" });
      } catch (e) {
        if (mine === seq.current) setSave({ kind: "failed", message: (e as Error).message });
      }
    }, 700);
    return () => clearTimeout(timer);
  }, [draft, botId]);

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    const on = (e: BeforeUnloadEvent) => { if (save.kind !== "saved") e.preventDefault(); };
    addEventListener("beforeunload", on);
    return () => removeEventListener("beforeunload", on);
  }, [save.kind]);

  const update = useCallback((fn: (d: Draft) => Draft) => { changed.current = true; setDraft((d) => (d ? syncSignals(fn(d)) : d)); }, []);
  const goStable = useRef(go);
  goStable.current = go;
  const navigate = useCallback((r: Route) => goStable.current(r), []);

  if (problem) return <div className="home"><p className="notice notice--bad" role="alert">{problem}</p><button className="button" onClick={home}>Back to all bots</button></div>;
  if (!draft) return <div className="home"><p className="muted">Loading the bot…</p></div>;

  const props = { draft, issues, update, go: navigate, item: route.item, botId };
  const selectedStep = route.section === "steps" ? route.item : undefined;
  const errors = issues.filter((i) => i.severity === "error").length;

  return (
    <div className={`studio${route.section === "try" ? " studio--wide" : ""}`}>
      <header className="topbar">
        <button type="button" className="wordmark wordmark--small" onClick={home} aria-label="Paddock Studio: all bots"><img src="/paddock.svg" alt="" className="wordmark__logo" /><span>Studio</span></button>
        <h1 className="topbar__bot">{draft.bot?.name || botId}</h1>
        <p className={`save save--${save.kind}`} role="status" aria-live="polite">
          {save.kind === "saved" ? (errors ? `Saved. ${errors} thing${errors > 1 ? "s" : ""} to fix before the bot can run.` : "Saved. The bot can run.")
            : save.kind === "saving" ? "Saving…" : save.kind === "waiting" ? "Changes not saved yet" : `Not saved: ${save.message}`}
        </p>
      </header>

      <nav className="sidenav" aria-label="Parts of the bot">
        <ul>
          {SECTIONS.map(([s, label]) => {
            const own = s === "yaml" || s === "try" ? [] : issuesAt(issues, draft, { section: s });
            const bad = own.filter((i) => i.severity !== "note").length;
            return (
              <li key={s}>
                <a href={`#/bot/${botId}/${s}`} className={`sidenav__link${route.section === s ? " sidenav__link--on" : ""}`} aria-current={route.section === s ? "page" : undefined}>
                  <span>{label}</span>
                  {bad > 0 && <span className="sidenav__badge" aria-label={`${bad} to fix or check`}>{bad}</span>}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>

      <main className="main">
        {route.section === "bot" && <BotSection {...props} />}
        {route.section === "steps" && (route.item ? <StepEditor {...props} id={route.item} /> : <StepList {...props} />)}
        {route.section === "phrases" && <PhrasesSection {...props} />}
        {route.section === "intents" && <IntentsSection {...props} />}
        {route.section === "information" && <InformationSection {...props} />}
        {route.section === "rules" && <RulesSection {...props} />}
        {route.section === "safety" && <SafetySection {...props} />}
        {route.section === "extras" && <ExtrasSection {...props} />}
        {route.section === "tests" && <TestsSection {...props} saved={save.kind === "saved"} />}
        {route.section === "yaml" && <YamlSection botId={botId} onApplied={load} />}
        {route.section === "try" && <Playground botId={botId} draft={draft} saved={save.kind === "saved"} go={navigate} />}
      </main>

      {route.section !== "try" && (
        <aside className="aside">
          <ConversationMap draft={draft} selected={selectedStep} go={navigate} />
          <IssuesPanel issues={issues} draft={draft} go={navigate} />
        </aside>
      )}
    </div>
  );
}
