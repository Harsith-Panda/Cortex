import { Shuttlecock } from "./Shuttlecock";

export function ProbeStrip({ label, counts }: { label: string; counts: string }) {
  return (
    <p className="probe" aria-live="polite">
      <span className="probe-shuttle" aria-hidden="true"><Shuttlecock /></span>
      <span>{label}{counts ? ` · ${counts}` : ""}</span>
    </p>
  );
}
