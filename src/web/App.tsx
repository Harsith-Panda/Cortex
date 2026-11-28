import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { AssistantMessage, UserMessage } from "./components/Message";
import { applyEvent, emptyReply, streamTurn, type Reply } from "./lib/stream";

type Health = {
  mode: "live" | "replay";
  setup: { ready: boolean; missing: string[] };
  demoTimeZone: string;
};

type Entry = { id: string; user: string; reply: Reply; fresh: boolean };

const LINKS: Record<string, { href: string; label: string }> = {
  GROQ_API_KEY: { href: "https://console.groq.com", label: "Groq console" },
  TAVILY_API_KEY: { href: "https://app.tavily.com", label: "Tavily" },
};

const SUGGESTIONS = [
  "What's the AQI in Delhi right now?",
  "What is the latest CPU from AMD and Intel?",
  "On Monday we shortlisted 5 CRM tools for a 20-person sales team. Has any of them changed pricing or shipped something big since?",
  "What did I ask you on 3 November? Is your answer still correct today?",
];

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [threadId, setThreadId] = useState(() => crypto.randomUUID());
  const latest = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void fetch("/api/health")
      .then((response) => response.json())
      .then((body: Health) => setHealth(body))
      .catch(() => setHealth(null));
  }, []);

  // Bring the newest question to the top once, so a long answer is read from its first line.
  useEffect(() => {
    latest.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [entries.length]);

  const ask = useCallback(
    async (text: string) => {
      const message = text.trim();
      if (!message || busy) return;
      const id = crypto.randomUUID();
      setBusy(true);
      setDraft("");
      setEntries((current) => [...current, { id, user: message, reply: emptyReply(), fresh: true }]);
      const patch = (update: (reply: Reply) => Reply) =>
        setEntries((current) => current.map((entry) => (entry.id === id ? { ...entry, reply: update(entry.reply) } : entry)));
      try {
        await streamTurn(
          { message, threadId, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
          (event) => patch((reply) => applyEvent(reply, event)),
        );
        patch((reply) => (reply.done ? reply : { ...reply, done: true }));
      } catch (error) {
        patch((reply) => ({ ...reply, done: true, error: error instanceof Error ? error.message : "Something went wrong." }));
      } finally {
        setBusy(false);
      }
    },
    [busy, threadId],
  );

  if (!health) return <main className="p-6 text-muted-foreground">Loading Cortex…</main>;

  if (!health.setup.ready && health.mode !== "replay") {
    return (
      <main className="mx-auto flex min-h-svh max-w-lg flex-col justify-center gap-4 p-6">
        <h1 className="text-2xl font-semibold">Add the free keys to .env</h1>
        <p className="text-muted-foreground">Copy .env.example to .env and fill the missing lines. Restart the server after saving.</p>
        <ul className="flex flex-col gap-3">
          {health.setup.missing.map((key) => (
            <li key={key} className="rounded-lg border p-3">
              <p className="font-mono text-sm">{key}</p>
              {LINKS[key] ? (
                <a className="text-sm underline" href={LINKS[key].href} target="_blank" rel="noopener noreferrer">
                  {LINKS[key].label}
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      </main>
    );
  }

  return (
    <div className="flex min-h-svh flex-col">
      <header className="sticky top-0 z-10 border-b bg-background/80 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-3">
          <div>
            <h1 className="text-base font-semibold">Cortex</h1>
            <p className="text-xs text-muted-foreground">Searches the web. Every answer has a shelf life.{health.mode === "replay" ? " Replay mode." : ""}</p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setEntries([]);
              setThreadId(crypto.randomUUID());
            }}
            disabled={busy || entries.length === 0}
          >
            New chat
          </Button>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-4 py-6">
        {entries.length === 0 ? (
          <div className="my-auto flex flex-col gap-4">
            <h2 className="text-2xl font-semibold tracking-tight">Ask anything. I will search, cite, and remember.</h2>
            <p className="text-sm text-muted-foreground">
              I read the web every time you ask a factual question, show the sources, and keep what I told you so I can say later whether it still holds.
            </p>
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.map((suggestion) => (
                <button key={suggestion} type="button" className="rounded-full border px-3 py-1.5 text-left text-xs hover:bg-muted" onClick={() => void ask(suggestion)}>
                  {suggestion.length > 70 ? `${suggestion.slice(0, 68)}…` : suggestion}
                </button>
              ))}
            </div>
          </div>
        ) : (
          entries.map((entry, index) => (
            <div key={entry.id} ref={index === entries.length - 1 ? latest : undefined} className="flex scroll-mt-20 flex-col gap-4">
              <UserMessage text={entry.user} />
              <AssistantMessage reply={entry.reply} fresh={entry.fresh} onRecheck={(question) => void ask(question)} />
            </div>
          ))
        )}
        <div aria-hidden className="h-[40vh]" />
      </main>

      <footer className="sticky bottom-0 border-t bg-background/90 backdrop-blur">
        <form
          className="mx-auto flex max-w-3xl items-end gap-2 px-4 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            void ask(draft);
          }}
        >
          <textarea
            className="max-h-40 min-h-10 flex-1 resize-none rounded-xl border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            rows={1}
            value={draft}
            placeholder="Ask about anything, or about what we discussed before"
            aria-label="Message"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void ask(draft);
              }
            }}
          />
          <Button type="submit" disabled={busy || draft.trim().length === 0}>
            {busy ? "Working" : "Send"}
          </Button>
        </form>
      </footer>
    </div>
  );
}
