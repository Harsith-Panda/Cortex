import { useState, type ReactNode } from "react";
import type { PeekView } from "../lib/present";

export function EvidencePeek({ peek, children }: { peek: PeekView; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span className={`peek${open ? " open" : ""}`}>
      <button type="button" className="peek-trigger" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {children}
      </button>
      {open ? (
        <span className="peek-panel" role="dialog" aria-label="Evidence">
          <Quote quote={peek.quote} value={peek.value} />
          <p className="peek-meta">
            {peek.domain}
            {peek.party ? ` · ${peek.party}` : ""}
            {peek.fetched ? ` · ${peek.fetched}` : ""}
            {peek.hash ? ` · ${peek.hash}` : ""}
            {peek.live ? " · verified live" : ""}
          </p>
          {peek.href ? (
            <a href={peek.href} target="_blank" rel="noopener noreferrer">Open source ↗</a>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

function Quote({ quote, value }: { quote: string; value: string }) {
  const at = value ? quote.indexOf(value) : -1;
  if (at < 0) return <p className="peek-quote">{quote}</p>;
  return (
    <p className="peek-quote">
      {quote.slice(0, at)}
      <mark><span className="marker" aria-hidden="true" />{quote.slice(at, at + value.length)}</mark>
      {quote.slice(at + value.length)}
    </p>
  );
}
