import type { ReactNode } from "react";
import type { SourceItem } from "./stream";

/**
 * A tiny markdown subset: paragraphs, bullets, **bold**, and [n] citation chips.
 * It builds React elements and never sets HTML, so model output cannot inject markup.
 * Links and images are not supported on purpose; the sources list carries every URL.
 */
export function Markdown({ text, sources }: { text: string; sources: SourceItem[] }) {
  const blocks = text.split(/\n{2,}/).map((block) => block.trim()).filter(Boolean);
  return (
    <div className="flex flex-col gap-3">
      {blocks.map((block, index) => (
        <Block key={index} block={block} sources={sources} />
      ))}
    </div>
  );
}

function Block({ block, sources }: { block: string; sources: SourceItem[] }) {
  const lines = block.split("\n");
  const intro: string[] = [];
  const items: string[] = [];
  for (const line of lines) {
    const bullet = line.match(/^\s*(?:[-*•]|\d{1,2}[.)])\s+(.*)$/);
    if (bullet) items.push(bullet[1] ?? "");
    else if (items.length > 0) items[items.length - 1] += ` ${line.trim()}`;
    else intro.push(line.trim());
  }
  return (
    <>
      {intro.length > 0 ? <p className="leading-relaxed">{inline(intro.join(" "), sources)}</p> : null}
      {items.length > 0 ? (
        <ul className="ml-5 flex list-disc flex-col gap-1.5 leading-relaxed marker:text-muted-foreground">
          {items.map((item, index) => (
            <li key={index}>{inline(item, sources)}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function inline(text: string, sources: SourceItem[]): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /\*\*([^*]+)\*\*|\[(\d{1,2})\]/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push(text.slice(last, match.index));
    if (match[1]) out.push(<strong key={out.length}>{match[1]}</strong>);
    else {
      const n = Number(match[2]);
      out.push(<Chip key={out.length} n={n} source={sources.find((item) => item.n === n)} />);
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function Chip({ n, source }: { n: number; source: SourceItem | undefined }) {
  const className =
    "mx-0.5 inline-flex h-[1.25rem] min-w-[1.25rem] items-center justify-center rounded-md bg-amber-500/15 px-1 align-baseline text-[0.7rem] font-medium text-amber-700 no-underline hover:bg-amber-500/30 dark:text-amber-300";
  if (!source || !isHttp(source.url)) return <span className={className}>{n}</span>;
  return (
    <a className={className} href={source.url} target="_blank" rel="noopener noreferrer" title={`${source.domain ?? ""} ${source.title ?? ""}`.trim()}>
      {n}
    </a>
  );
}

export function isHttp(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}
