import { Shuttlecock } from "./Shuttlecock";

export function ProbeStrip({
  label,
  counts,
  ticks,
  done,
}: {
  label: string;
  counts: string;
  ticks: Array<{ id: string; tone: string }>;
  done: boolean;
}) {
  return (
    <div className={`probe${done ? " done" : ""}`} aria-live="polite">
      <p>
        {done ? null : <span className="probe-shuttle" aria-hidden="true"><Shuttlecock /></span>}
        <span>{label}{counts ? ` · ${counts}` : ""}</span>
      </p>
      {ticks.length > 0 ? (
        <div className="probe-ticks" aria-hidden="true">
          {ticks.map((tick) => <i key={tick.id} className={tick.tone ? `tone-${tick.tone}` : ""} />)}
        </div>
      ) : null}
    </div>
  );
}
