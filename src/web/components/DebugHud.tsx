import { useEffect, useState } from "react";
import type { WorkLogItem } from "../lib/stream";
import { Dialog } from "./Dialog";

type Health = {
  mode: string;
  models?: { router: string; reader: string; speaker: string };
  quotas?: {
    searchLeft: number;
    searchCap: number;
    rpd: number;
    tpd: number;
    models: Array<{ model: string; requests: number; tokensIn: number; tokensOut: number; rpdLeft: number; tpdLeft: number }>;
  };
};

export function DebugHud({ log, onClose }: { log: WorkLogItem | null; onClose: () => void }) {
  const [health, setHealth] = useState<Health | null>(null);
  useEffect(() => {
    void fetch("/api/health").then((response) => response.json()).then((body: Health) => setHealth(body)).catch(() => setHealth(null));
  }, []);
  const stages = log?.stages;

  return (
    <Dialog title="HUD" labelledBy="hud-title" side="right" onClose={onClose}>
      <dl className="hud">
        <div><dt>Mode</dt><dd>{health?.mode ?? "…"}</dd></div>
        <div><dt>Router</dt><dd>{health?.models?.router ?? "…"}</dd></div>
        <div><dt>Reader</dt><dd>{health?.models?.reader ?? "…"}</dd></div>
        <div><dt>Speaker</dt><dd>{health?.models?.speaker ?? "…"}</dd></div>
        <div><dt>Ledger</dt><dd>{ms(stages?.ledgerMs)}</dd></div>
        <div><dt>Probes</dt><dd>{ms(stages?.probeMs)}</dd></div>
        <div><dt>Search</dt><dd>{ms(stages?.searchMs)}</dd></div>
        <div><dt>Reader time</dt><dd>{ms(stages?.readerMs)}</dd></div>
        <div><dt>Speaker time</dt><dd>{ms(stages?.speakerMs)}</dd></div>
        <div><dt>Dropped</dt><dd>{log ? String(log.dropped) : "—"}</dd></div>
        <div><dt>Search credits left</dt><dd>{health?.quotas ? `${health.quotas.searchLeft} / ${health.quotas.searchCap}` : "…"}</dd></div>
        {(health?.quotas?.models ?? []).map((model) => (
          <div key={model.model}>
            <dt>{model.model}</dt>
            <dd>{model.tokensIn} in · {model.tokensOut} out · {model.requests} req · RPD left {model.rpdLeft} · TPD left {model.tpdLeft}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}

function ms(value: number | undefined): string {
  return value == null ? "—" : `${value} ms`;
}
