import { useState } from "react";

export function WorkLog({ line, details }: { line: string; details: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="worklog">
      <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{line}</button>
      {open && details.length > 0 ? (
        <ul>
          {details.map((detail) => <li key={detail}>{detail}</li>)}
        </ul>
      ) : null}
    </div>
  );
}
