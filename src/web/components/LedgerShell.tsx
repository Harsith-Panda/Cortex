import { useEffect, useRef, useState, type ReactNode } from "react";
import { Activity, Library, Moon, PanelLeft, SquarePen, Sun } from "lucide-react";
import { systemClock } from "../../core/time/clock";
import { ledgerCaption } from "../lib/caption";
import { fixtureReply } from "../lib/fixture";
import { gutterClock, presentReply } from "../lib/present";
import { applyEvent, emptyReply, streamTurn, type Reply } from "../lib/stream";
import { Entry } from "./Entry";
import { Shuttlecock } from "./Shuttlecock";

const LINES = [
  "On Monday we shortlisted 5 CRM tools for a 20-person sales team. Has any of them changed pricing or shipped something big since?",
  "What did I ask you on 3 November? Is your answer still correct today?",
  "Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?",
];

type Turn =
  | { kind: "user"; id: string; text: string; at: string }
  | { kind: "agent"; id: string; at: string; reply: Reply };

const FIXTURE = new URLSearchParams(window.location.search).has("fixture");

export function LedgerShell() {
  const [theme, setTheme] = useState<"paper" | "night">(() =>
    window.matchMedia("(prefers-color-scheme: dark)").matches ? "night" : "paper",
  );
  const [draft, setDraft] = useState("");
  const [caption, setCaption] = useState(() => ledgerCaption(systemClock(), timeZone()));
  const [turns, setTurns] = useState<Turn[]>(() => FIXTURE ? fixtureTurns() : []);
  const [busy, setBusy] = useState(false);
  const threadId = useRef(crypto.randomUUID());
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "night");
    document.documentElement.style.colorScheme = theme === "night" ? "dark" : "light";
  }, [theme]);

  useEffect(() => {
    const timer = window.setInterval(() => setCaption(ledgerCaption(systemClock(), timeZone())), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  async function ask(text: string) {
    const message = text.trim();
    if (!message || busy) return;
    const at = new Date().toISOString();
    const agentId = crypto.randomUUID();
    setDraft("");
    setBusy(true);
    setTurns((current) => [
      ...current,
      { kind: "user", id: crypto.randomUUID(), text: message, at },
      { kind: "agent", id: agentId, at, reply: emptyReply() },
    ]);
    const write = (reply: Reply) => {
      setTurns((current) => current.map((turn) => turn.kind === "agent" && turn.id === agentId ? { ...turn, reply } : turn));
    };
    if (FIXTURE) {
      write(fixtureReply());
      setBusy(false);
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    let reply = emptyReply();
    try {
      await streamTurn(
        { message, threadId: threadId.current, timeZone: timeZone() },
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
          <ToolButton label="Threads" icon={<PanelLeft />} />
          <ToolButton label="Shelf" icon={<Library />} />
          <ToolButton label="HUD" icon={<Activity />} />
          <ToolButton label="New chat" icon={<SquarePen />} onClick={() => { abort.current?.abort(); setTurns([]); setDraft(""); setBusy(false); threadId.current = crypto.randomUUID(); }} />
          <ToolButton
            label={theme === "paper" ? "Night ledger" : "Paper"}
            icon={theme === "paper" ? <Moon /> : <Sun />}
            onClick={() => setTheme((current) => (current === "paper" ? "night" : "paper"))}
          />
        </nav>
      </header>
      <div className="ledger-frame">
        <div className="ledger-gutter" aria-hidden="true" />
        <div className="ledger-column">
          <div className="ledger-scroll">
            {turns.length === 0 ? (
              <main className="ledger-empty">
                <div className="court-lines" aria-hidden="true" />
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
                {turns.map((turn) => turn.kind === "user" ? <UserLine key={turn.id} turn={turn} /> : (
                  <Entry
                    key={turn.id}
                    view={presentReply(turn.reply, turn.at, timeZone())}
                    onRecheck={(question) => void ask(question)}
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
              id="ask"
              rows={2}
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
            <button type="submit" className={`shuttle${busy ? " hopping" : ""}`} aria-label="Send" disabled={busy}>
              <Shuttlecock />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

function ToolButton({ label, icon, onClick }: { label: string; icon: ReactNode; onClick?: () => void }) {
  return (
    <button type="button" className="tool" aria-label={label} onClick={onClick}>
      {icon}
    </button>
  );
}

function UserLine({ turn }: { turn: { text: string; at: string } }) {
  const clock = gutterClock(turn.at, timeZone());
  return (
    <article className="entry user-entry">
      <div className="entry-gutter">
        <p className="entry-time">{clock.time}</p>
        <p className="entry-zone">{clock.zone}</p>
      </div>
      <p className="user-line">{turn.text}</p>
    </article>
  );
}

function fixtureTurns(): Turn[] {
  return [
    { kind: "user", id: "u1", text: "What does Supabase's Pro plan cost right now?", at: "2026-11-28T03:50:00.000Z" },
    { kind: "agent", id: "a1", at: "2026-11-28T03:50:00.000Z", reply: fixtureReply() },
  ];
}

function timeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
