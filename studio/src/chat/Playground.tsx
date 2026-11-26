/**
 * "Try it": chat with the bot as it was last saved, with the reasons for each answer next to it.
 * And the chat-only page testers get (#/chat/<bot>), without the studio around it.
 */
import { useEffect, useRef, useState } from "react";
import type { Draft } from "../api";
import type { Route } from "../model";
import { ChatView, useConversation } from "./Chat";
import { Explain } from "./Explain";

export function Playground({ botId, draft, saved, go }: { botId: string; draft: Draft; saved: boolean; go: (r: Route) => void }) {
  const state = useConversation(botId);
  const { conversation } = state;
  const [selected, setSelected] = useState<number | undefined>();
  const [explain, setExplain] = useState(true);
  const [copied, setCopied] = useState(false);

  // Remember the bot as it was when the conversation started, to say when it has changed since.
  const startedWith = useRef<{ id: string; json: string } | null>(null);
  const json = JSON.stringify(draft);
  if (conversation && startedWith.current?.id !== conversation.start.id) startedWith.current = { id: conversation.start.id, json };
  const changed = !!conversation && startedWith.current?.json !== json;

  // Follow the newest answer.
  const replies = (conversation?.messages ?? []).flatMap((m) => (m.kind === "bot" ? [m.reply] : []));
  const latest = replies.at(-1)?.turn;
  useEffect(() => setSelected(latest), [latest]);
  const shown = replies.find((r) => r.turn === selected);

  const link = `${location.origin}${location.pathname}#/chat/${botId}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* the link is visible to copy by hand */ }
  };

  return (
    <div className="playground">
      <header className="playground__head">
        <div>
          <h2>Try it</h2>
          <p className="panel__intro">Chat with the bot as it was last saved. Next to each answer you see why the bot answered that way.</p>
        </div>
        <div className="playground__tools">
          <label className="toggle">
            <input type="checkbox" checked={explain} onChange={(e) => setExplain(e.target.checked)} />
            <span>Show why</span>
          </label>
        </div>
      </header>

      {changed && (
        <p className="notice" role="status">
          You've changed the bot since this conversation started.{" "}
          <button type="button" className="link" onClick={state.restart} disabled={!saved}>{saved ? "Start a new conversation" : "Saving…"}</button> to try the changes.
        </p>
      )}

      <div className={`playground__body${explain ? "" : " playground__body--chat-only"}`}>
        <ChatView state={state} selected={explain ? selected : undefined} onSelect={explain ? setSelected : undefined} />
        {explain && <Explain reply={shown} draft={draft} go={go} />}
      </div>

      <p className="playground__link">
        Chat-only page for testers: <a href={link} target="_blank" rel="noreferrer">{link}</a>{" "}
        <button type="button" className="link" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
      </p>
    </div>
  );
}

/** The page testers open: only the conversation. */
export function ChatPage({ botId }: { botId: string }) {
  const state = useConversation(botId);
  const name = state.conversation?.start.bot.name;
  useEffect(() => { if (name) document.title = name; }, [name]);
  return (
    <div className="chat-page">
      <ChatView state={state} />
    </div>
  );
}
