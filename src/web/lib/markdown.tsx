import type { ReactNode } from "react";
import { CiteChip } from "../components/Citations";
import type { SourceView } from "./present";

/**
 * A tiny markdown subset: paragraphs, bullets, **bold**, and [n] citation chips.
 * It builds React elements and never sets HTML, so model output cannot inject markup.
 * Links and images are not supported on purpose; the sources list carries every URL.
 */
export function Markdown({
  text,
  sources,
  stepMs = 0,
  fadeMs = 0,
  skipped = false,
  startAt = 0,
}: {
  text: string;
  sources: SourceView[];
  stepMs?: number;
  fadeMs?: number;
  skipped?: boolean;
  startAt?: number;
}) {
  const clock = { n: startAt };
  const blocks = text.split(/\n{2,}/).map((block) => block.trim()).filter(Boolean);
  return (
    <div className="narrative">
      {blocks.map((block, index) => (
        <Block key={index} block={block} sources={sources} clock={clock} stepMs={stepMs} fadeMs={fadeMs} skipped={skipped} />
      ))}
    </div>
  );
}

function Block({
  block,
  sources,
  clock,
  stepMs,
  fadeMs,
  skipped,
}: {
  block: string;
  sources: SourceView[];
  clock: { n: number };
  stepMs: number;
  fadeMs: number;
  skipped: boolean;
}) {
  const normalized = block.replace(/\s+\*\s+(?=\*\*)/g, "\n* ");
  const lines = normalized.split("\n");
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
      {intro.length > 0 ? <p className="leading-relaxed">{inline(intro.join(" "), sources, clock, stepMs, fadeMs, skipped)}</p> : null}
      {items.length > 0 ? (
        <ul className="ml-5 flex list-disc flex-col gap-1.5 leading-relaxed marker:text-muted-foreground">
          {items.map((item, index) => (
            <li key={index}>{inline(item, sources, clock, stepMs, fadeMs, skipped)}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function inline(
  text: string,
  sources: SourceView[],
  clock: { n: number },
  stepMs: number,
  fadeMs: number,
  skipped: boolean,
): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /\*\*([^*]+)\*\*|\[(\d{1,2})\]/g;
  let last = 0;
  let match: RegExpExecArray | null;
  const paint = (chunk: string) => words(chunk, clock, stepMs, fadeMs, skipped, out.length);
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push(...paint(text.slice(last, match.index)));
    if (match[1]) out.push(<strong key={out.length}>{paint(match[1])}</strong>);
    else {
      const n = Number(match[2]);
      out.push(<CiteChip key={out.length} n={n} source={sources.find((item) => item.n === n)} />);
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(...paint(text.slice(last)));
  return out;
}

/** The fade is presentation. The number guard already checked the whole text. */
function words(
  text: string,
  clock: { n: number },
  stepMs: number,
  fadeMs: number,
  skipped: boolean,
  key: number,
): ReactNode[] {
  return text.split(/(\s+)/).map((part, index) => {
    if (!part.trim()) return part;
    const delay = clock.n * stepMs;
    clock.n += 1;
    return (
      <span
        key={`${key}-${index}`}
        className={skipped || stepMs === 0 ? "word shown" : "word"}
        style={skipped || stepMs === 0 ? undefined : { animationDelay: `${delay}ms`, animationDuration: `${fadeMs}ms` }}
      >
        {part}
      </span>
    );
  });
}

export function InlineMarkdown({
  text,
  sources,
  stepMs = 0,
  fadeMs = 0,
  skipped = false,
  startAt = 0,
}: {
  text: string;
  sources: SourceView[];
  stepMs?: number;
  fadeMs?: number;
  skipped?: boolean;
  startAt?: number;
}) {
  const clock = { n: startAt };
  return <>{inline(text, sources, clock, stepMs, fadeMs, skipped)}</>;
}

export function RevealWords({
  text,
  stepMs,
  fadeMs,
  skipped,
  startAt = 0,
}: {
  text: string;
  stepMs: number;
  fadeMs: number;
  skipped: boolean;
  startAt?: number;
}) {
  const clock = { n: startAt };
  return <>{words(text, clock, stepMs, fadeMs, skipped, 0)}</>;
}

export function isHttp(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}
