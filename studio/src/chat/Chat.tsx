/**
 * Chatting with a bot: speech bubbles, suggestion chips, fixed text that
 * stays pinned, going back to an earlier message, and exporting the conversation.
 *
 * Used twice: in the studio's "Try it" screen (with the explanation panel next to it) and on the
 * chat-only page for testers (#/chat/<bot>). Both talk to the bot as it was last saved.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Marked } from "marked";
import { api, type ChatStart, type Reply } from "../api";

// The model's text is shown as Markdown, but any HTML in it is shown as text, never run.
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const md = new Marked({ gfm: true, breaks: true, renderer: { html: ({ text }) => escapeHtml(text) } });
export const markdown = (text: string) => md.parse(text, { async: false }) as string;

export type Message =
  | { kind: "user"; turn: number; text: string; at: number }
  | { kind: "bot"; turn: number; reply: Reply; at: number };

const time = (at: number) => new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(at);

export interface Conversation {
  start: ChatStart;
  startedAt: number;
  messages: Message[];
}

/** One conversation's state and actions, shared by the chat and the explanation panel. */
export function useConversation(botId: string) {
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const idRef = useRef<string | null>(null);
  // Only the latest start counts: an earlier one that answers late is closed, not shown.
  const startSeq = useRef(0);

  const restart = useCallback(async () => {
    const mine = ++startSeq.current;
    setProblem(null);
    setPending(null);
    if (idRef.current) api.stopChat(idRef.current).catch(() => {});
    idRef.current = null;
    try {
      const start = await api.startChat(botId);
      if (mine !== startSeq.current) { api.stopChat(start.id).catch(() => {}); return; }
      idRef.current = start.id;
      setConversation({ start, startedAt: Date.now(), messages: [] });
    } catch (e) {
      if (mine !== startSeq.current) return;
      setConversation(null);
      setProblem((e as Error).message);
    }
  }, [botId]);

  useEffect(() => {
    restart();
    return () => {
      startSeq.current++;
      if (idRef.current) api.stopChat(idRef.current).catch(() => {});
      idRef.current = null;
    };
  }, [restart]);

  const send = useCallback(async (text: string) => {
    const c = conversation;
    if (!c || busy || !text.trim()) return false;
    const turn = c.messages.filter((m) => m.kind === "user").length + 1;
    setProblem(null);
    setPending(text);
    setBusy(true);
    const sentAt = Date.now();
    try {
      const reply = await api.send(c.start.id, text);
      setConversation((cur) => cur && cur.start.id === c.start.id
        ? { ...cur, messages: [...cur.messages, { kind: "user", turn, text, at: sentAt }, { kind: "bot", turn: reply.turn, reply, at: Date.now() }] }
        : cur);
      setPending(null);
      return true;
    } catch (e) {
      setPending(null);
      setProblem((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }, [conversation, busy]);

  /** Forgets user message `turn` and everything after it. */
  const goBack = useCallback(async (turn: number) => {
    const c = conversation;
    if (!c || busy) return;
    try {
      await api.rewind(c.start.id, turn);
      setProblem(null);
      setConversation({ ...c, messages: c.messages.filter((m) => m.turn < turn) });
    } catch (e) {
      setProblem((e as Error).message);
    }
  }, [conversation, busy]);

  return { conversation, busy, problem, pending, send, goBack, restart };
}

export type ConversationState = ReturnType<typeof useConversation>;

/** The conversation as a Markdown file, for the debrief. */
function exportText(c: Conversation): string {
  const name = c.start.bot.name;
  const lines = [`# Conversation with ${name}`, "", `${new Date().toLocaleString()} · ${c.start.model.label}`, ""];
  if (c.start.opening) lines.push(`**${name}** (${time(c.startedAt)}): ${c.start.opening}`, "");
  for (const m of c.messages) {
    if (m.kind === "user") lines.push(`**You** (${time(m.at)}): ${m.text}`, "");
    else lines.push(`**${name}** (${time(m.at)}): ${m.reply.reply}`, "");
  }
  return lines.join("\n");
}

function download(c: Conversation) {
  const blob = new Blob([exportText(c)], { type: "text/markdown" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${c.start.bot.id}-conversation.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function ChatView({ state, selected, onSelect, header = true }: {
  state: ConversationState;
  /** In the studio: the bot message whose explanation is shown. */
  selected?: number;
  onSelect?: (turn: number) => void;
  header?: boolean;
}) {
  const { conversation, busy, problem, pending, send, goBack, restart } = state;
  const [text, setText] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastBotRef = useRef<HTMLDivElement>(null);

  const messages = conversation?.messages ?? [];
  const botName = conversation?.start.bot.name ?? "Bot";
  const lastBot = [...messages].reverse().find((m): m is Extract<Message, { kind: "bot" }> => m.kind === "bot");
  const ended = !!lastBot?.reply.ended;
  const suggestions = ended ? [] : lastBot ? lastBot.reply.suggestions : conversation?.start.suggestions ?? [];
  // Fixed text shown once stays pinned at the top, like a crisis banner.
  const pinned = messages.flatMap((m) => (m.kind === "bot" && m.reply.fixed?.once ? [m.reply.fixed] : []));
  const userTurns = messages.filter((m) => m.kind === "user").length;
  const atLimit = !!conversation && userTurns >= conversation.start.maxTurns;

  // A new reply scrolls to its top, so a long answer is read from the start.
  useLayoutEffect(() => {
    if (pending) listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
    else lastBotRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [messages.length, pending]);

  const submit = async (value = text) => {
    const ok = await send(value);
    if (ok && value === text) setText("");
    inputRef.current?.focus();
  };
  const edit = async (turn: number, original: string) => {
    await goBack(turn);
    setText(original);
    inputRef.current?.focus();
  };
  const grow = (el: HTMLTextAreaElement) => { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 180)}px`; };

  return (
    <section className="chat" aria-label={`Conversation with ${conversation?.start.bot.name ?? "the bot"}`}>
      {header && (
        <header className="chat__head">
          <span className="chat__avatar" aria-hidden>{(conversation?.start.bot.name ?? "?").slice(0, 1)}</span>
          <div className="chat__title">
            <h2>{conversation?.start.bot.name ?? "…"}</h2>
            {conversation && <p className={`chat__model chat__model--${conversation.start.model.provider}`}>{conversation.start.model.label}</p>}
          </div>
          <div className="chat__tools">
            <button type="button" className="chat__tool" onClick={() => conversation && download(conversation)} disabled={!messages.length}>Export</button>
            <button type="button" className="chat__tool" onClick={restart} disabled={busy}>New conversation</button>
          </div>
        </header>
      )}

      {pinned.length > 0 && <Pinned texts={pinned.map((f) => [f.before, f.after].filter(Boolean).join("\n\n"))} />}

      <div className="chat__list" ref={listRef} aria-live="polite">
        {conversation?.start.opening && (
          <div className="chat__row chat__row--bot">
            <div className="bubble bubble--bot">
              <p className="bubble__head">
                <span className="chat__avatar chat__avatar--small" aria-hidden>{botName.slice(0, 1)}</span>
                <span className="bubble__sender">{botName}</span><time>{time(conversation.startedAt)}</time>
              </p>
              <div className="chat__md" dangerouslySetInnerHTML={{ __html: markdown(conversation.start.opening) }} />
            </div>
          </div>
        )}
        {conversation && !conversation.start.opening && messages.length === 0 && !pending && (
          <div className="chat__intro">
            <span className="chat__avatar chat__avatar--big" aria-hidden>{conversation.start.bot.name.slice(0, 1)}</span>
            <p className="chat__intro-name">{conversation.start.bot.name}</p>
            <p className="chat__intro-purpose">{conversation.start.bot.purpose}</p>
          </div>
        )}
        {messages.map((m) =>
          m.kind === "user" ? (
            <div key={`u${m.turn}`} className="chat__row chat__row--user">
              <div className="bubble bubble--user">
                <p className="bubble__head"><span className="bubble__sender">You</span><time>{time(m.at)}</time></p>
                <p className="bubble__text">{m.text}</p>
              </div>
              <button type="button" className="chat__back" onClick={() => edit(m.turn, m.text)} disabled={busy}
                title="Remove this message and everything after it, and put it back in the box to change it">Change this message</button>
            </div>
          ) : (
            <div key={`b${m.turn}`} ref={m === lastBot ? lastBotRef : undefined} className="chat__row chat__row--bot">
              <div className={`bubble bubble--bot${selected === m.turn ? " bubble--selected" : ""}`}>
                <p className="bubble__head">
                  <span className="chat__avatar chat__avatar--small" aria-hidden>{botName.slice(0, 1)}</span>
                  <span className="bubble__sender">{botName}</span><time>{time(m.at)}</time>
                </p>
                {m.reply.fixed?.before && <div className="bubble__fixed chat__md" dangerouslySetInnerHTML={{ __html: markdown(m.reply.fixed.before) }} />}
                <div className="chat__md" dangerouslySetInnerHTML={{ __html: markdown(stripFixed(m.reply)) }} />
                {m.reply.fixed?.after && <div className="bubble__fixed chat__md" dangerouslySetInnerHTML={{ __html: markdown(m.reply.fixed.after) }} />}
              </div>
              {onSelect && (
                <button type="button" className={`chat__why${selected === m.turn ? " chat__why--on" : ""}`} onClick={() => onSelect(m.turn)} aria-pressed={selected === m.turn}>
                  Why this answer?
                </button>
              )}
            </div>
          ),
        )}
        {pending && (
          <div className="chat__row chat__row--user">
            <div className="bubble bubble--user bubble--pending">
              <p className="bubble__head"><span className="bubble__sender">You</span></p>
              <p className="bubble__text">{pending}</p>
            </div>
          </div>
        )}
        {busy && (
          <div className="chat__row chat__row--bot">
            <div className="bubble bubble--bot bubble--typing" aria-label="The bot is answering"><span /><span /><span /></div>
          </div>
        )}
        {ended && (
          <p className="chat__end">The conversation has ended. <button type="button" className="chat__link" onClick={restart}>Start a new one</button></p>
        )}
      </div>

      <footer className="chat__foot">
        {problem && (
          <p className="chat__problem" role="alert">{problem} {!conversation && <button type="button" className="chat__link" onClick={restart}>Try again</button>}</p>
        )}
        {suggestions.length > 0 && (
          <div className="chat__chips">
            {suggestions.map((s) => (
              <button key={s} type="button" className="chip" disabled={busy || !conversation} onClick={() => submit(s)}>{s}</button>
            ))}
          </div>
        )}
        <form className="chat__input" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <label htmlFor="chat-message" className="sr-only">Your message</label>
          <textarea id="chat-message" ref={inputRef} rows={1} value={text} disabled={!conversation || ended || atLimit}
            placeholder={atLimit ? "This conversation has reached its limit. Start a new one." : ended ? "The conversation has ended." : "Type your message…"}
            onChange={(e) => { setText(e.target.value); grow(e.target); }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }} />
          <button type="submit" className="chat__send" disabled={busy || !text.trim() || !conversation || ended || atLimit} aria-label="Send">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden><path d="M3 11.5 20 4l-7.5 17-2.2-7.3L3 11.5Z" fill="currentColor" /></svg>
          </button>
        </form>
      </footer>
    </section>
  );
}

/**
 * Fixed text shown once stays at the top for the rest of the conversation, like a crisis
 * banner. It can't be closed, but it folds to two lines so it doesn't fill a phone screen.
 */
function Pinned({ texts }: { texts: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`chat__pinned${open ? " chat__pinned--open" : ""}`} role="note">
      <div className="chat__pinned-text">
        {texts.map((t, i) => <div key={i} className="chat__md" dangerouslySetInnerHTML={{ __html: markdown(t) }} />)}
      </div>
      <button type="button" className="chat__link chat__pinned-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show less" : "Show all"}</button>
    </div>
  );
}

/** The reply without its fixed text, which the bubble shows apart. */
function stripFixed(r: Reply): string {
  let text = r.reply;
  if (r.fixed?.before && text.startsWith(r.fixed.before)) text = text.slice(r.fixed.before.length);
  if (r.fixed?.after && text.endsWith(r.fixed.after)) text = text.slice(0, -r.fixed.after.length);
  return text.trim();
}
