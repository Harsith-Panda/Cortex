import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Activity, Check, Copy, Library, Moon, PanelLeft, Pencil, SquarePen, Sun } from "lucide-react";
import { systemClock } from "../../core/time/clock";
import { ledgerCaption } from "../lib/caption";
import { fixtureReply, type FixtureKind } from "../lib/fixture";
import { gutterClock, presentReply } from "../lib/present";
import { applyEvent, emptyReply, streamTurn, type Reply } from "../lib/stream";
import { threadTitle } from "../lib/when";
import { DebugHud } from "./DebugHud";
import { Entry } from "./Entry";
import { ShelfDrawer } from "./ShelfDrawer";
import { Shuttlecock } from "./Shuttlecock";
import { ThreadSheet, type ThreadItem } from "./ThreadSheet";

const LINES = [
  "On Monday we shortlisted 5 CRM tools for a 20-person sales team. Has any of them changed pricing or shipped something big since?",
  "What did I ask you on 3 November? Is your answer still correct today?",
  "Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?",
];

type Turn =
  | { kind: "user"; id: string; text: string; at: string; dbId?: number }
  | { kind: "agent"; id: string; at: string; reply: Reply; dbId?: number };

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
  const [threads, setThreads] = useState<ThreadItem[]>([]);
  const [mode, setMode] = useState("");
  const threadId = useRef<string>(crypto.randomUUID());
  const abort = useRef<AbortController | null>(null);
  const askRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "night");
    document.documentElement.style.colorScheme = theme === "night" ? "dark" : "light";
  }, [theme]);

  useEffect(() => {
    const timer = window.setInterval(() => setCaption(ledgerCaption(systemClock(), timeZone())), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    void fetch("/api/health").then((response) => response.json()).then((body: { mode?: string }) => setMode(body.mode ?? "")).catch(() => setMode(""));
  }, []);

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
    setThreads((current) => current.some((item) => item.threadId === threadId.current) ? current : [
      { threadId: threadId.current, title: threadTitle(message), updated: at, seeded: false },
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
    setPanel(null);
    askRef.current?.focus();
  }

  async function openThread(id: string) {
    threadId.current = id;
    setPanel(null);
    try {
      const body = await fetch(`/api/threads/${id}`).then((response) => response.json()) as {
        turns?: Array<{ id: number; role: string; text: string; utcTs: string }>;
      };
      setTurns((body.turns ?? []).map((turn) => {
        if (turn.role === "user") {
          return { kind: "user" as const, id: String(turn.id), text: turn.text, at: turn.utcTs, dbId: turn.id };
        }
        const reply = applyEvent(applyEvent(emptyReply(), { event: "token", text: turn.text }), { event: "done", text: turn.text, shape: "plain" });
        return { kind: "agent" as const, id: String(turn.id), at: turn.utcTs, reply, dbId: turn.id };
      }));
    } catch {
      setTurns([]);
    }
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
          {(panel === "hud" || turns.some((turn) => turn.kind === "agent" && turn.reply.notices.length > 0)) && mode ? <p className="mode-pill">{mode}</p> : null}
          <ToolButton label="New chat" icon={<SquarePen />} onClick={newChat} />
          <ToolButton
            label={theme === "paper" ? "Night ledger" : "Paper"}
            icon={theme === "paper" ? <Moon /> : <Sun />}
            onClick={onTheme}
          />
        </nav>
      </header>
      <div className="ledger-frame">
        <div className="ledger-scroll">
          {turns.length === 0 ? (
            <main className="ledger-empty">
              <h2>Every answer has a shelf life.</h2>
              <p className="ledger-caption">{caption}</p>
              <ol>
                {LINES.map((line, index) => (
                  <li key={line}>
                    <button type="button" onClick={() => setDraft(line)}>
                      <span>{String(index + 1).padStart(2, "0")}</span>
                      {line}
                    </button>
                  </li>
                ))}
              </ol>
              <p className="ledger-note">Running on free models. The harness does the heavy lifting.</p>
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
        <ThreadSheet currentId={threadId.current} local={threads} onClose={() => setPanel(null)} onNew={newChat} onOpen={(id) => void openThread(id)} />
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
