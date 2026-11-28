import type { SourceView } from "../lib/present";
import { EvidencePeek } from "./EvidencePeek";

export function Citations({ sources }: { sources: SourceView[] }) {
  const shown = sources.filter((source) => source.n > 0);
  if (shown.length === 0) return null;
  return (
    <ol className="cites">
      {shown.map((source) => (
        <li key={source.id}>
          {source.peek ? (
            <EvidencePeek peek={source.peek}>
              <span className="cite-n">[{source.n}]</span>
              <span>{source.line}</span>
            </EvidencePeek>
          ) : (
            <span className="cite-static">
              <span className="cite-n">[{source.n}]</span>
              <span>{source.line}</span>
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

export function CiteChip({ n, source }: { n: number; source: SourceView | undefined }) {
  const chip = <span className="cite-n">{n}</span>;
  if (!source?.peek) return chip;
  return <EvidencePeek peek={source.peek}>{chip}</EvidencePeek>;
}
