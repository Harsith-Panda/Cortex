import { useEffect, useState } from "react";
import type { CardRow, CortexEvent } from "../shared/events";
import { Button } from "@/components/ui/button";

type Health = {
  mode: "live" | "replay";
  setup: { ready: boolean; missing: string[] };
  demoTimeZone: string;
};

const LINKS: Record<string, { href: string; label: string }> = {
  GROQ_API_KEY: { href: "https://console.groq.com", label: "Groq console" },
  TAVILY_API_KEY: { href: "https://app.tavily.com", label: "Tavily" },
};

const SAMPLES = [
  "On Monday we shortlisted 5 CRM tools for a 20-person sales team. Has any of them changed pricing or shipped something big since?",
  "What did I ask you on 3 November? Is your answer still correct today?",
  "Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?",
];

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [message, setMessage] = useState(SAMPLES[0] ?? "");
  const [rows, setRows] = useState<CardRow[]>([]);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void fetch("/api/health")
      .then((response) => response.json())
      .then((body: Health) => setHealth(body))
      .catch(() => setHealth(null));
  }, []);

  if (!health) {
    return <main className="p-6 text-muted-foreground">Loading Cortex…</main>;
  }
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

  async function ask(text: string) {
    setBusy(true);
    setRows([]);
    setAnswer("");
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: text,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    });
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (reader) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        const event = readEvent(part);
        if (!event) continue;
        if (event.event === "card") setRows(event.rows);
        if (event.event === "card_patch") {
          setRows((current) => {
            const merged = new Map(current.map((row) => [row.id, row]));
            for (const row of event.rows) merged.set(row.id, row);
            return [...merged.values()];
          });
        }
        if (event.event === "token" || event.event === "done") setAnswer(event.text);
      }
    }
    setBusy(false);
  }

  return (
    <main className="mx-auto flex min-h-svh max-w-3xl flex-col gap-4 p-4">
      <header className="flex items-baseline justify-between">
        <h1 className="text-xl font-semibold">Cortex</h1>
        <p className="text-sm text-muted-foreground">
          {health.mode}. Demo history was created for {health.demoTimeZone}.
        </p>
      </header>
      <div className="flex flex-col gap-2">
        {rows.map((row) => (
          <article key={row.id} className="rounded-lg border p-3 text-sm">
            <p className="font-medium">{row.entity} {row.attribute}: {row.value}</p>
            <p className="text-muted-foreground">
              {[row.seeded ? "Demo history" : "", row.zone, row.asOf, row.verdict].filter(Boolean).join(" · ")}
            </p>
          </article>
        ))}
        {answer ? <p className="whitespace-pre-wrap text-sm">{answer}</p> : null}
      </div>
      <form
        className="mt-auto flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void ask(message);
        }}
      >
        <input
          className="flex-1 rounded-md border bg-background px-3 py-2 text-sm"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          aria-label="Message"
        />
        <Button type="submit" disabled={busy}>{busy ? "Checking" : "Ask"}</Button>
      </form>
    </main>
  );
}

function readEvent(block: string): CortexEvent | null {
  const data = block.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
  if (!data) return null;
  return JSON.parse(data) as CortexEvent;
}
