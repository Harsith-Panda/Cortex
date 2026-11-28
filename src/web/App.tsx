import { useEffect, useState } from "react";
import { LedgerShell } from "./components/LedgerShell";

type Health = {
  mode: "live" | "replay";
  setup: { ready: boolean; missing: string[] };
};

const LINKS: Record<string, { href: string; label: string }> = {
  GROQ_API_KEY: { href: "https://console.groq.com", label: "Groq console" },
  TAVILY_API_KEY: { href: "https://app.tavily.com", label: "Tavily" },
};

export function App() {
  const [health, setHealth] = useState<Health | null>(null);

  useEffect(() => {
    void fetch("/api/health")
      .then((response) => response.json())
      .then((body: Health) => setHealth(body))
      .catch(() => setHealth(null));
  }, []);

  if (health && !health.setup.ready && health.mode !== "replay") {
    return (
      <main className="ledger-setup">
        <h1>Add the free keys to .env</h1>
        <p>Copy .env.example to .env and fill the missing lines. Restart the server after saving.</p>
        <ul>
          {health.setup.missing.map((key) => (
            <li key={key}>
              <p>{key}</p>
              {LINKS[key] ? (
                <a href={LINKS[key].href} target="_blank" rel="noopener noreferrer">{LINKS[key].label}</a>
              ) : null}
            </li>
          ))}
        </ul>
      </main>
    );
  }

  return <LedgerShell />;
}
