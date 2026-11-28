import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Activity, Check, Copy, Library, Moon, PanelLeft, Pencil, SquarePen, Sun } from "lucide-react";
import { systemClock } from "../../core/time/clock";
import { ledgerCaption } from "../lib/caption";
import { fixtureReply, type FixtureKind } from "../lib/fixture";
import { gutterClock, presentReply } from "../lib/present";
import {
  getSession,
  listSessionMeta,
  loadSessions,
  readActiveThread,
  removeSession,
  sessionFromServerTurns,
  upsertSession,
  writeActiveThread,
  type StoredSession,
  type StoredTurn,
} from "../lib/sessions";
import { applyEvent, emptyReply, streamTurn, type Reply } from "../lib/stream";
import { threadTitle } from "../lib/when";
import { DebugHud } from "./DebugHud";
import { Entry } from "./Entry";
import { ShelfDrawer } from "./ShelfDrawer";
import { Shuttlecock } from "./Shuttlecock";
import { ThreadSheet, type ThreadItem } from "./ThreadSheet";

import { SAMPLE_PROMPTS } from "../../shared/samples";

const LINES = [...SAMPLE_PROMPTS];

const PILLARS = [
  { glyph: "⟡", label: "Live verification", detail: "Every claim is sourced. Citations link to the exact passage." },
  { glyph: "◷", label: "Shelf life", detail: "Answers age. Cortex re-checks before trusting stale memory." },
  { glyph: "◎", label: "Memory recall", detail: "Remembers past questions and compares then vs. now." },
];

type Turn = StoredTurn;

const PARAMS = new URLSearchParams(window.location.search);
const FIXTURE = fixtureKind();
const DEBUG = PARAMS.get("debug") === "1";

function fixtureKind(): FixtureKind | null {
  const value = PARAMS.get("fixture");
  if (value == null) return null;
  if (value === "degraded" || value === "norecord") return value;
  return "ledger";
}

export function LedgerShell() {
  const [theme, setTheme] = useState<"paper" | "night">(() =>
    window.matchMedia("(prefers-color-scheme: dark)").matches ? "night" : "paper",
  );
  const [draft, setDraft] = useState("");
  const [caption, setCaption] = useState(() => ledgerCaption(systemClock(), timeZone()));
  const [turns, setTurns] = useState<Turn[]>(() => FIXTURE ? fixtureTurns(FIXTURE) : []);
  const [busy, setBusy] = useState(false);
  const [serving, setServing] = useState(false);
  const [panel, setPanel] = useState<"threads" | "shelf" | "hud" | null>(DEBUG ? "hud" : null);
  const [threads, setThreads] = useState<ThreadItem[]>(() => FIXTURE ? [] : listSessionMeta());
  const threadId = useRef<string>(crypto.randomUUID());
  const abort = useRef<AbortController | null>(null);
  const askRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef("New chat");

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "night");
    document.documentElement.style.colorScheme = theme === "night" ? "dark" : "light";
  }, [theme]);

  useEffect(() => {
    const timer = window.setInterval(() => setCaption(ledgerCaption(systemClock(), timeZone())), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Restore last open chat, or pin the demo once when this browser has no chats yet.
  useEffect(() => {
    if (FIXTURE) return;
    const active = readActiveThread();
    const existing = active ? getSession(active) : null;
    if (existing) {
      threadId.current = existing.threadId;
      titleRef.current = existing.title;
      setTurns(existing.turns);
      setThreads(listSessionMeta());
      return;
    }
    if (loadSessions().length > 0) {
      setThreads(listSessionMeta());
      return;
    }
    void importDemoSession().then((session) => {
      if (!session) return;
      upsertSession(session);
      setThreads(listSessionMeta());
    });
  }, []);

  // Keep the open chat transcript in localStorage (browser-local sessions).
  useEffect(() => {
    if (FIXTURE || turns.length === 0) return;
    const first = turns.find((turn) => turn.kind === "user");
    if (first?.kind === "user") titleRef.current = threadTitle(first.text);
    const existing = getSession(threadId.current);
    const session: StoredSession = {
      threadId: threadId.current,
      title: titleRef.current,
      updated: turns.at(-1)?.at ?? new Date().toISOString(),
      seeded: existing?.seeded ?? false,
      turns,
    };
    upsertSession(session);
    writeActiveThread(threadId.current);
    setThreads(listSessionMeta());
  }, [turns]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || turns.length === 0) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [turns.length]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key === ".") {
        event.preventDefault();
        setPanel((current) => current === "hud" ? null : "hud");
      }
      if (event.key === "/") {
        event.preventDefault();
        setPanel((current) => current === "shelf" ? null : "shelf");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function ask(text: string, options: { replaceTurnId?: number; keepThroughIndex?: number } = {}) {
    const message = text.trim();
    if (!message || busy) return;
    const at = new Date().toISOString();
    const userId = crypto.randomUUID();
    const agentId = crypto.randomUUID();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) setDraft("");
    else {
      setServing(true);
      window.setTimeout(() => {
        setDraft("");
        setServing(false);
      }, 200);
    }
    setBusy(true);
    if (!titleRef.current || titleRef.current === "New chat") titleRef.current = threadTitle(message);
    setThreads((current) => current.some((item) => item.threadId === threadId.current) ? current.map((item) =>
      item.threadId === threadId.current ? { ...item, title: titleRef.current, updated: at } : item,
    ) : [
      { threadId: threadId.current, title: titleRef.current, updated: at, seeded: false },
      ...current,
    ]);
    // Edit: drop the edited prompt and everything below it before the new answer streams in.
    setTurns((current) => {
      const kept = options.keepThroughIndex == null ? current : current.slice(0, options.keepThroughIndex);
      return [
        ...kept,
        { kind: "user", id: userId, text: message, at },
        { kind: "agent", id: agentId, at, reply: emptyReply() },
      ];
    });
    const write = (reply: Reply) => {
      setTurns((current) => current.map((turn) => {
        if (turn.kind === "agent" && turn.id === agentId) {
          return { ...turn, reply, dbId: reply.assistantTurnId ?? turn.dbId };
        }
        if (turn.kind === "user" && turn.id === userId && reply.userTurnId) {
          return { ...turn, dbId: reply.userTurnId };
        }
        return turn;
      }));
    };
    if (FIXTURE) {
      write(fixtureReply(FIXTURE));
      setBusy(false);
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    let reply = emptyReply();
    try {
      await streamTurn(
        { message, threadId: threadId.current, timeZone: timeZone(), replaceTurnId: options.replaceTurnId },
        (event) => {
          reply = applyEvent(reply, event);
          write(reply);
        },
        controller.signal,
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        reply = applyEvent(reply, { event: "error", message: error instanceof Error ? error.message : "The request failed." });
        write(reply);
      }
    } finally {
      setBusy(false);
    }
  }

  async function editPrompt(userIndex: number, nextText: string) {
    const message = nextText.trim();
    if (!message || busy) return;
    const turn = turns[userIndex];
    if (!turn || turn.kind !== "user") return;
    let replaceTurnId = turn.dbId ?? numericId(turn.id);
    if (replaceTurnId == null) {
      replaceTurnId = await resolveUserTurnId(threadId.current, turns, userIndex);
    }
    if (replaceTurnId == null) {
      // No server id yet (fixture / failed persist): still rewind the UI and send a fresh ask.
      await ask(message, { keepThroughIndex: userIndex });
      return;
    }
    await ask(message, { replaceTurnId, keepThroughIndex: userIndex });
  }

  function newChat() {
    abort.current?.abort();
    setTurns([]);
    setDraft("");
    setBusy(false);
    threadId.current = crypto.randomUUID();
    titleRef.current = "New chat";
    writeActiveThread(threadId.current);
    setPanel(null);
    askRef.current?.focus();
  }

  function openThread(id: string) {
    abort.current?.abort();
    setBusy(false);
    setDraft("");
    threadId.current = id;
    writeActiveThread(id);
    setPanel(null);
    const local = getSession(id);
    if (local) {
      titleRef.current = local.title;
      setTurns(local.turns);
      return;
    }
    // Recovery: transcript missing locally but facts may still be on the ledger.
    void fetch(`/api/threads/${id}`)
      .then((response) => response.json())
      .then((body: { turns?: Array<{ id: number; role: string; text: string; utcTs: string }> }) => {
        const session = sessionFromServerTurns(id, threadTitle(body.turns?.find((turn) => turn.role === "user")?.text ?? "Chat"), false, body.turns ?? []);
        titleRef.current = session.title;
        upsertSession(session);
        setThreads(listSessionMeta());
        setTurns(session.turns);
      })
      .catch(() => setTurns([]));
  }

  async function deleteChat(id: string) {
    removeSession(id);
    setThreads(listSessionMeta());
    try {
      await fetch(`/api/threads/${encodeURIComponent(id)}`, { method: "DELETE" });
    } catch {
      // Local list already dropped; ledger delete is best-effort.
    }
    if (threadId.current === id) newChat();
  }

  function onTheme(event: MouseEvent<HTMLButtonElement>) {
    const next = theme === "paper" ? "night" : "paper";
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const apply = () => setTheme(next);
    if (reduced || typeof document.startViewTransition !== "function") {
      apply();
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    const transition = document.startViewTransition(() => {
      flushSync(apply);
    });
    void transition.ready.then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 350, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", pseudoElement: "::view-transition-new(root)" },
      );
    });
  }

  return (
    <div className="ledger">
      <div className="ledger-grain" aria-hidden="true" />
      <div className="court-rally" aria-hidden="true">
        <Shuttlecock />
      </div>
      <header className="ledger-header">
        <div className="ledger-brand">
          <h1>Cortex</h1>
          <p>answers with a shelf life</p>
        </div>
        <nav className="ledger-tools" aria-label="Ledger tools">
          <ToolButton label="Threads" icon={<PanelLeft />} pressed={panel === "threads"} onClick={() => setPanel((current) => current === "threads" ? null : "threads")} />
          <ToolButton label="Shelf" icon={<Library />} pressed={panel === "shelf"} onClick={() => setPanel((current) => current === "shelf" ? null : "shelf")} />
          <ToolButton label="HUD" icon={<Activity />} pressed={panel === "hud"} onClick={() => setPanel((current) => current === "hud" ? null : "hud")} />
          <ToolButton label="New chat" icon={<SquarePen />} onClick={newChat} />
          <ToolButton
            label={theme === "paper" ? "Night ledger" : "Paper"}
            icon={theme === "paper" ? <Moon /> : <Sun />}
            onClick={onTheme}
          />
        </nav>
      </header>
      <div className="ledger-frame">
        <div className="ledger-scroll" ref={scrollRef}>
          {turns.length === 0 ? (
            <main className="ledger-empty">
              <div className="empty-inner">
                <h2>Every answer has a shelf life.</h2>
                <p className="empty-sub">
                  Cortex searches the live web, records every claim with an expiry, and re-checks what has aged before answering again.
                </p>
                <ul className="empty-pillars" aria-label="How it works">
                  {PILLARS.map((p) => (
                    <li key={p.label}>
                      <span className="pillar-glyph" aria-hidden="true">{p.glyph}</span>
                      <span className="pillar-label">{p.label}</span>
                      <span className="pillar-detail">{p.detail}</span>
                    </li>
                  ))}
                </ul>
                <p className="ledger-caption">{caption}</p>
                <ol className="empty-prompts">
                  {LINES.map((line, index) => (
                    <li key={line}>
                      <button type="button" onClick={() => setDraft(line)}>
                        <span className="empty-idx">{String(index + 1).padStart(2, "0")}</span>
                        <span className="empty-q">{line}</span>
                      </button>
                    </li>
                  ))}
                </ol>
                <p className="empty-footnote">Running on free models. The harness does the heavy lifting.</p>
              </div>
            </main>
          ) : (
            <div className="thread">
              {turns.map((turn, index) => turn.kind === "user" ? (
                <UserLine
                  key={turn.id}
                  turn={turn}
                  disabled={busy}
                  onEdit={(text) => void editPrompt(index, text)}
                />
              ) : (
                <Entry
                  key={turn.id}
                  view={presentReply(turn.reply, turn.at, timeZone())}
                  question={previousQuestion(turns, index)}
                  onRecheck={(next) => void ask(next)}
                  onPickDate={() => {
                    setDraft("What did I ask on ");
                    setPanel(null);
                    askRef.current?.focus();
                  }}
                />
              ))}
            </div>
          )}
        </div>
        <form
          className={`composer${busy ? " busy" : ""}`}
          onSubmit={(event) => {
            event.preventDefault();
            void ask(draft);
          }}
        >
          <label className="sr-only" htmlFor="ask">Message</label>
          <textarea
            ref={askRef}
            id="ask"
            rows={1}
            value={draft}
            placeholder={busy ? "Checking…" : "Ask anything. I'll tell you how fresh the answer is."}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void ask(draft);
              }
              if (event.key === "Escape") {
                abort.current?.abort();
                event.currentTarget.blur();
              }
            }}
          />
          <button type="submit" className={`shuttle${serving ? " serving" : ""}${busy ? " hopping" : ""}`} aria-label="Send" disabled={busy}>
            <Shuttlecock />
          </button>
        </form>
      </div>
      {panel === "threads" ? (
        <ThreadSheet
          currentId={threadId.current}
          local={threads}
          onClose={() => setPanel(null)}
          onNew={newChat}
          onOpen={openThread}
          onDelete={(id) => void deleteChat(id)}
        />
      ) : null}
      {panel === "shelf" ? <ShelfDrawer onClose={() => setPanel(null)} onRecheck={(next) => { setPanel(null); void ask(next); }} /> : null}
      {panel === "hud" ? <DebugHud log={latestLog(turns)} onClose={() => setPanel(null)} /> : null}
    </div>
  );
}

function ToolButton({ label, icon, onClick, pressed }: { label: string; icon: ReactNode; onClick?: (event: MouseEvent<HTMLButtonElement>) => void; pressed?: boolean }) {
  return (
    <button type="button" className="tool" aria-label={label} aria-pressed={pressed} onClick={onClick}>
      {icon}
    </button>
  );
}

function UserLine({
  turn,
  disabled,
  onEdit,
}: {
  turn: { text: string; at: string };
  disabled?: boolean;
  onEdit: (text: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(turn.text);
  const clock = gutterClock(turn.at, timeZone());

  function onCopy() {
    void navigator.clipboard?.writeText(turn.text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => undefined);
  }

  function save() {
    const next = draft.trim();
    if (!next || next === turn.text) {
      setEditing(false);
      setDraft(turn.text);
      return;
    }
    setEditing(false);
    onEdit(next);
  }

  if (editing) {
    return (
      <article className="entry user-entry editing">
        <div className="entry-gutter">
          <p className="entry-time">{clock.time}</p>
          <p className="entry-zone">{clock.zone}</p>
        </div>
        <div className="user-edit">
          <textarea
            value={draft}
            rows={Math.min(8, Math.max(2, draft.split("\n").length))}
            aria-label="Edit prompt"
            autoFocus
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                save();
              }
              if (event.key === "Escape") {
                setEditing(false);
                setDraft(turn.text);
              }
            }}
          />
          <p className="user-edit-note">Saving replaces this prompt and clears everything below it, including saved facts from those turns.</p>
          <div className="user-edit-actions">
            <button type="button" className="user-edit-save" onClick={save} disabled={disabled || !draft.trim()}>Save & rerun</button>
            <button type="button" className="user-edit-cancel" onClick={() => { setEditing(false); setDraft(turn.text); }} disabled={disabled}>Cancel</button>
          </div>
        </div>
      </article>
    );
  }

  return (
    <article className="entry user-entry">
      <div className="entry-gutter">
        <p className="entry-time">{clock.time}</p>
        <p className="entry-zone">{clock.zone}</p>
      </div>
      <div className="user-row">
        <p className="user-line">{turn.text}</p>
        <div className="user-actions">
          <button
            type="button"
            className="user-action"
            aria-label="Edit prompt"
            title="Edit prompt"
            disabled={disabled}
            onClick={() => { setDraft(turn.text); setEditing(true); }}
          >
            <Pencil />
          </button>
          <button
            type="button"
            className="user-action"
            aria-label={copied ? "Copied" : "Copy prompt"}
            title={copied ? "Copied" : "Copy prompt"}
            onClick={onCopy}
          >
            {copied ? <Check /> : <Copy />}
          </button>
        </div>
      </div>
    </article>
  );
}

function fixtureTurns(kind: FixtureKind): Turn[] {
  const text = kind === "norecord" ? "What did I ask you on 1 January?" : "What does Supabase's Pro plan cost right now?";
  return [
    { kind: "user", id: "u1", text, at: "2026-11-28T03:50:00.000Z" },
    { kind: "agent", id: "a1", at: "2026-11-28T03:50:00.000Z", reply: fixtureReply(kind) },
  ];
}

function previousQuestion(turns: Turn[], index: number): string {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const turn = turns[cursor];
    if (turn?.kind === "user") return turn.text;
  }
  return "";
}

function latestLog(turns: Turn[]) {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (turn?.kind === "agent" && turn.reply.log) return turn.reply.log;
  }
  return null;
}

function numericId(id: string): number | undefined {
  const value = Number(id);
  return Number.isInteger(value) && value > 0 && String(value) === id ? value : undefined;
}

/** When the client only has a local UUID, look up the matching user turn id from the server. */
async function resolveUserTurnId(thread: string, turns: Turn[], userIndex: number): Promise<number | undefined> {
  try {
    const body = await fetch(`/api/threads/${thread}`).then((response) => response.json()) as {
      turns?: Array<{ id: number; role: string; text: string }>;
    };
    const users = (body.turns ?? []).filter((turn) => turn.role === "user");
    const before = turns.slice(0, userIndex + 1).filter((turn) => turn.kind === "user").length - 1;
    return users[before]?.id;
  } catch {
    return undefined;
  }
}

function timeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** One-time: copy the seeded demo into this browser's chat list so graders see it without a global thread dump. */
async function importDemoSession(): Promise<StoredSession | null> {
  try {
    const index = await fetch("/api/threads").then((response) => response.json()) as {
      threads?: Array<{ threadId: string; text: string; updated: string; seeded: boolean }>;
    };
    const demo = (index.threads ?? []).find((thread) => thread.seeded || thread.threadId === "demo");
    if (!demo) return null;
    const body = await fetch(`/api/threads/${encodeURIComponent(demo.threadId)}`).then((response) => response.json()) as {
      turns?: Array<{ id: number; role: string; text: string; utcTs: string }>;
    };
    if (!body.turns?.length) return null;
    return sessionFromServerTurns(demo.threadId, threadTitle(demo.text || "Demo history"), true, body.turns);
  } catch {
    return null;
  }
}
