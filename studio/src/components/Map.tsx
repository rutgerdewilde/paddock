/**
 * The conversation map: steps are stations, ways out are lines. The colour of a line says
 * what moves the conversation along it. Drawn from the draft on every change.
 */
import { useEffect, useRef, useState } from "react";
import mermaid from "mermaid";
import type { Draft } from "../api";
import { describe, lineOf, sources, type Route } from "../model";

const LINE = { user: "#2563C9", model: "#7A45C2", count: "#B87A0B", else: "#8796A0", safety: "#C23A2E" } as const;
const RANK = { user: 3, model: 2, count: 1, else: 0 } as const;

let initialised = false;
function init() {
  if (initialised) return;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "base",
    flowchart: { curve: "basis", htmlLabels: false, nodeSpacing: 34, rankSpacing: 54, padding: 10, useMaxWidth: false },
    themeVariables: {
      fontFamily: "'Atkinson Hyperlegible Next', system-ui, sans-serif",
      fontSize: "14px",
      primaryColor: "#FFFFFF",
      primaryBorderColor: "#1E2A33",
      primaryTextColor: "#1E2A33",
      lineColor: "#8796A0",
      edgeLabelBackground: "#F2F5F4",
    },
  });
  initialised = true;
}

const nodeId = (s: string) => `s_${s}`;
const label = (s: string) => (s.length > 34 ? `${s.slice(0, 33)}…` : s).replace(/"/g, "#quot;");

/** Mermaid source for the draft, plus the steps in drawing order. */
export function mapSource(d: Draft, selected?: string): string {
  const states = Object.keys(d.states ?? {});
  const lines: string[] = ["flowchart TB"];
  const styles: string[] = [];
  let edge = 0;

  lines.push(`  start((" ")):::begin`);
  for (const s of states) {
    const st = d.states[s];
    lines.push(`  ${nodeId(s)}${st.terminal ? `(["${label(s)}"])` : `["${label(s)}"]`}:::${st.terminal ? "finish" : "station"}${s === selected ? "Sel" : ""}`);
  }
  if (d.bot?.start_state && d.states?.[d.bot.start_state]) {
    lines.push(`  start --> ${nodeId(d.bot.start_state)}`);
    styles.push(`  linkStyle ${edge++} stroke:#1E2A33,stroke-width:2px`);
  }

  // Merge parallel ways out between the same two steps into one line.
  const merged = new Map<string, { from: string; to: string; labels: string[]; kind: keyof typeof RANK }>();
  const global = (d.transitions ?? []).filter((t) => t.from === "*");
  for (const t of d.transitions ?? []) {
    if (t.from === "*" || !d.states?.[t.to]) continue;
    for (const from of sources(d, t.from)) {
      if (!d.states[from] || from === t.to) continue;
      const key = `${from}>${t.to}`;
      const kind = lineOf(t.when);
      const m = merged.get(key) ?? { from, to: t.to, labels: [], kind };
      m.labels.push(describe(t.when));
      if (RANK[kind] > RANK[m.kind]) m.kind = kind;
      merged.set(key, m);
    }
  }
  for (const m of merged.values()) {
    const text = m.labels.length > 1 ? `${label(m.labels[0])} (+${m.labels.length - 1})` : label(m.labels[0]);
    lines.push(`  ${nodeId(m.from)} -->|"${text}"| ${nodeId(m.to)}`);
    styles.push(`  linkStyle ${edge++} stroke:${LINE[m.kind]},stroke-width:3px`);
  }

  const triggers = (d.triggers ?? []).filter((t) => d.states?.[t.action.goto]);
  if (global.length || triggers.length) lines.push(`  anywhere(["any step"]):::anywhere`);
  for (const t of global) {
    if (!d.states?.[t.to]) continue;
    lines.push(`  anywhere -->|"${label(describe(t.when))}"| ${nodeId(t.to)}`);
    styles.push(`  linkStyle ${edge++} stroke:${LINE[lineOf(t.when)]},stroke-width:2px,stroke-dasharray:6 4`);
  }
  for (const t of triggers) {
    lines.push(`  anywhere -.->|"${label(t.kind === "safety" ? `safety: ${t.id}` : `boundary: ${t.id}`)}"| ${nodeId(t.action.goto)}`);
    styles.push(`  linkStyle ${edge++} stroke:${LINE.safety},stroke-width:2px`);
  }

  lines.push(
    "  classDef station fill:#FFFFFF,stroke:#1E2A33,stroke-width:2px,color:#1E2A33",
    "  classDef stationSel fill:#1E2A33,stroke:#1E2A33,stroke-width:2px,color:#FFFFFF",
    "  classDef finish fill:#E4EAE8,stroke:#1E2A33,stroke-width:2px,color:#1E2A33",
    "  classDef finishSel fill:#1E2A33,stroke:#1E2A33,stroke-width:2px,color:#FFFFFF",
    "  classDef begin fill:#1E2A33,stroke:#1E2A33",
    "  classDef anywhere fill:#F2F5F4,stroke:#8796A0,stroke-width:1px,stroke-dasharray:4 3,color:#56656F",
  );
  return [...lines, ...styles].join("\n");
}

let counter = 0;

export function ConversationMap({ draft, selected, go }: { draft: Draft; selected?: string; go: (r: Route) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [fit, setFit] = useState(true);
  const source = mapSource(draft, selected);

  useEffect(() => {
    init();
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const { svg } = await mermaid.render(`map-${++counter}`, source);
        if (cancelled || !box.current) return;
        box.current.innerHTML = svg;
        setProblem(null);
        const el = box.current.querySelector("svg");
        if (el && fit) { el.style.width = "100%"; el.style.height = "auto"; el.style.maxHeight = "70vh"; }
        // Clicking a station opens that step.
        box.current.querySelectorAll<SVGGElement>("g.node").forEach((g) => {
          const m = /flowchart-s_(.+)-\d+$/.exec(g.id);
          if (!m) return;
          const step = m[1];
          g.style.cursor = "pointer";
          g.setAttribute("tabindex", "0");
          g.setAttribute("role", "link");
          g.setAttribute("aria-label", `Open step ${step}`);
          const open = () => go({ section: "steps", item: step });
          g.addEventListener("click", open);
          g.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
          if (step === selected && !fit) g.scrollIntoView({ block: "center", inline: "center" });
        });
      } catch (e) {
        if (!cancelled) setProblem("The map can't be drawn right now. It comes back once the steps are complete.");
        console.warn(e);
      }
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [source, go, fit, selected]);

  return (
    <section className="map" aria-labelledby="map-title">
      <div className="map__head">
        <div className="map__title">
          <h2 id="map-title">The conversation</h2>
          <button type="button" className="link" onClick={() => setFit(!fit)}>{fit ? "Show at full size" : "Fit in the panel"}</button>
        </div>
        <ul className="legend" aria-label="What the line colours mean">
          <li><span className="legend__line legend__line--user" />the user says</li>
          <li><span className="legend__line legend__line--model" />the model signals</li>
          <li><span className="legend__line legend__line--count" />a turn limit or counter</li>
          <li><span className="legend__line legend__line--safety" />safety or boundary</li>
        </ul>
      </div>
      <div className={`map__canvas${fit ? " map__canvas--fit" : ""}`} ref={box} />
      {problem && <p className="muted">{problem}</p>}
    </section>
  );
}
