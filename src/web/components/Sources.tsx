import { useState } from "react";
import { isHttp } from "../lib/markdown";
import type { SourceItem } from "../lib/stream";
import { cn } from "../lib/utils";

const KIND_LABEL = {
  page: { text: "live page", hint: "Fetched when the answer was written." },
  snippet: {
    text: "search snippet",
    hint: "The search engine's stored copy of the page. The page itself was blocked, too big, or not opened. Re-check fetches it live.",
  },
} as const;

function clock(iso: string | undefined): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(at);
}

export function Sources({ sources }: { sources: SourceItem[] }) {
  const [open, setOpen] = useState(true);
  if (sources.length === 0) return null;
  const cited = sources.filter((source) => source.cited).length;
  return (
    <section className="mt-4 border-t pt-3 text-sm" aria-label="Sources">
      <button
        type="button"
        className="flex items-center gap-2 text-xs font-medium tracking-wide text-muted-foreground uppercase hover:text-foreground"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        Sources ({sources.length}){cited > 0 && cited < sources.length ? ` · ${cited} used in the answer` : ""}
        <span aria-hidden className={cn("transition-transform", open ? "rotate-180" : "")}>⌄</span>
      </button>
      {open ? (
        <>
          <p className="mt-1 text-xs text-muted-foreground">
            <b className="font-medium">Live page:</b> fetched when the answer was written. <b className="font-medium">Search snippet:</b> the search
            engine&apos;s stored copy, which a re-check fetches live.
          </p>
          <ol className="mt-2 flex flex-col">
            {sources.map((source) => (
              <li key={source.id}>
                <Row source={source} />
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </section>
  );
}

function Row({ source }: { source: SourceItem }) {
  const kind = source.kind ? KIND_LABEL[source.kind] : null;
  const body = (
    <>
      <span
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-md text-[0.7rem] font-medium",
          source.cited ? "bg-amber-500/20 text-amber-700 dark:text-amber-300" : "bg-muted text-muted-foreground",
        )}
      >
        {source.n ?? ""}
      </span>
      <span className="shrink-0 font-medium">{source.domain ?? hostOf(source.url)}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{source.title ?? ""}</span>
      <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{source.checkedAt ? `checked ${clock(source.checkedAt)}` : ""}</span>
      {kind ? (
        <span
          className={cn(
            "shrink-0 rounded-full border px-2 py-0.5 text-[0.7rem]",
            source.kind === "page" ? "border-emerald-500/40 text-emerald-700 dark:text-emerald-300" : "text-muted-foreground",
          )}
          title={kind.hint}
        >
          {kind.text}
        </span>
      ) : null}
    </>
  );
  const row = "flex items-center gap-2 rounded-md px-2 py-1.5";
  if (!isHttp(source.url)) return <div className={row}>{body}</div>;
  return (
    <a className={cn(row, "hover:bg-muted")} href={source.url} target="_blank" rel="noopener noreferrer">
      {body}
    </a>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
