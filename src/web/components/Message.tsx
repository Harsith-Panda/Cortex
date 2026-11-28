import { useEffect, useState } from "react";
import { Markdown } from "../lib/markdown";
import { memoryLine, presentSource } from "../lib/present";
import type { Reply } from "../lib/stream";
import { Sources } from "./Sources";

/** The text is verified first, then revealed word by word. Reduced motion shows it at once. */
function useReveal(text: string, active: boolean): string {
  const [shown, setShown] = useState(active ? 0 : text.length);
  useEffect(() => {
    if (!active || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(text.length);
      return;
    }
    let frame = 0;
    const started = performance.now();
    const duration = Math.min(1_400, 250 + text.length * 4);
    const tick = (time: number) => {
      const progress = Math.min(1, (time - started) / duration);
      setShown(Math.floor(text.length * progress));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [text, active]);
  return text.slice(0, shown);
}

export function UserMessage({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <p className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-sm whitespace-pre-wrap text-primary-foreground">{text}</p>
    </div>
  );
}

export function AssistantMessage({ reply, fresh, onRecheck }: { reply: Reply; fresh: boolean; onRecheck: (question: string) => void }) {
  const revealed = useReveal(reply.text, fresh && reply.done);
  const working = !reply.done;
  return (
    <div className="flex gap-3">
      <div aria-hidden className="mt-1 flex size-7 shrink-0 items-center justify-center rounded-lg bg-foreground text-xs font-semibold text-background">
        C
      </div>
      <div className="min-w-0 flex-1 text-[0.95rem]">
        {reply.readings.map((line) => (
          <p key={line} className="mb-1 text-xs text-muted-foreground">{line}</p>
        ))}
        {working ? <Working status={reply.status} /> : null}
        {reply.rows.length > 0 ? (
          <ul className="mb-3 flex flex-col gap-1.5">
            {reply.rows.map((row) => (
              <li key={row.id} className="rounded-lg border px-3 py-2 text-sm">
                <p className="font-medium">{row.entity} · {row.attribute}: {row.value}</p>
                <p className="text-xs text-muted-foreground">
                  {[row.seeded ? "demo history" : "", row.zone, row.asOf ? `as of ${row.asOf}` : "", row.verdict?.replace("_", " ")].filter(Boolean).join(" · ")}
                </p>
              </li>
            ))}
          </ul>
        ) : null}
        {reply.text ? <Markdown text={revealed} sources={reply.sources.map((source) => presentSource(source))} /> : null}
        {reply.notices.map((notice) => (
          <p key={notice} className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
            {notice}
          </p>
        ))}
        {reply.error ? <p className="mt-3 text-sm text-destructive">{reply.error}</p> : null}
        {reply.done && reply.recheck && reply.recall ? (
          <button
            type="button"
            className="mt-3 rounded-full border px-3 py-1 text-xs hover:bg-muted"
            onClick={() => onRecheck(reply.recall?.question ?? "")}
          >
            {reply.recheck}
          </button>
        ) : null}
        <Sources sources={reply.sources} />
        {reply.done && reply.log ? <WorkLine log={reply.log} /> : null}
      </div>
    </div>
  );
}

function Working({ status }: { status: string }) {
  return (
    <p className="mb-2 flex items-center gap-2 text-sm text-muted-foreground" role="status">
      <span aria-hidden className="flex gap-0.5">
        {[0, 1, 2].map((dot) => (
          <span key={dot} className="size-1.5 animate-bounce rounded-full bg-muted-foreground" style={{ animationDelay: `${dot * 120}ms` }} />
        ))}
      </span>
      {status}
    </p>
  );
}

function WorkLine({ log }: { log: NonNullable<Reply["log"]> }) {
  const parts = [
    log.queries.length > 0 ? `searched ${log.queries.length} ${log.queries.length === 1 ? "query" : "queries"}` : "",
    log.resultsRead > 0 ? `${log.resultsRead} results` : "",
    log.fetched.length > 0 ? `opened ${log.fetched.length} ${log.fetched.length === 1 ? "page" : "pages"}` : "",
    log.blocked.length > 0 ? `${log.blocked.length} blocked or too big` : "",
    log.cacheHits > 0 ? "cached search" : "",
    log.memoryNote ?? "",
    memoryLine(log).replace(/^Memory · /, "memory: "),
    log.elapsedMs ? `${(log.elapsedMs / 1000).toFixed(1)}s` : "",
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return <p className="mt-3 text-xs text-muted-foreground">{parts.join(" · ")}</p>;
}
