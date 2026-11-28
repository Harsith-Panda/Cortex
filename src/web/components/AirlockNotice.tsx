import { useState } from "react";

/** The bar is the redaction. The removed word is not in the DOM. */
export function AirlockNotice({ parts }: { parts: Array<{ bar: boolean; text: string }> }) {
  const [why, setWhy] = useState(false);
  if (parts.length === 0) return null;
  return (
    <p className="airlock">
      <button type="button" aria-expanded={why} onClick={() => setWhy((value) => !value)}>
        outbound query: “{parts.map((part, index) => part.bar
          ? <span key={index} className="redact" aria-label="redacted" />
          : <span key={index}>{part.text}</span>)}”
      </button>
      {why ? <span className="airlock-why">only appeared in private memory</span> : null}
    </p>
  );
}
