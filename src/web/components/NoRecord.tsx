import type { StampView } from "../lib/present";
import { Stamp } from "./Stamp";

const NO_RECORD: StampView = { text: "NO RECORD", tone: "graphite", dashed: true, tilt: -1 };

export function NoRecord({
  miss,
  onSearch,
  onPickDate,
}: {
  miss: { for: string; looked: string; nearest: string; search?: string };
  onSearch: () => void;
  onPickDate: () => void;
}) {
  return (
    <div className="no-record">
      <Stamp stamp={NO_RECORD} />
      <p>{miss.search ? `Nothing recorded about “${miss.search}”.` : miss.for ? `Nothing recorded for ${miss.for}.` : "Nothing recorded."}</p>
      {miss.looked ? <p>I looked at {miss.looked}.</p> : null}
      {miss.nearest ? <p>Nearest: {miss.nearest}.</p> : null}
      <div className="chips">
        <button type="button" onClick={onSearch}>Search fresh now</button>
        {miss.search ? null : <button type="button" onClick={onPickDate}>Pick another date</button>}
      </div>
    </div>
  );
}
