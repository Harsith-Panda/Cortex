import { useEffect, useState } from "react";
import type { CardRow } from "../../shared/events";
import { presentRow } from "../lib/present";
import { Dialog } from "./Dialog";
import { ShelfBar } from "./ShelfBar";
import { Stamp } from "./Stamp";

type ShelfClaim = CardRow & { attention?: boolean };

export function ShelfDrawer({ onClose, onRecheck }: { onClose: () => void; onRecheck: (question: string) => void }) {
  const [tab, setTab] = useState<"all" | "attention">("all");
  const [claims, setClaims] = useState<ShelfClaim[]>([]);

  useEffect(() => {
    void fetch("/api/ledger?thread=*")
      .then((response) => response.json())
      .then((body: { claims?: ShelfClaim[] }) => setClaims(body.claims ?? []))
      .catch(() => setClaims([]));
  }, []);

  const shown = tab === "attention" ? claims.filter((claim) => claim.attention) : claims;

  return (
    <Dialog title="Shelf" labelledBy="shelf-title" side="bottom" onClose={onClose}>
      <div className="tabs" role="tablist" aria-label="Shelf">
        <button type="button" role="tab" aria-selected={tab === "all"} onClick={() => setTab("all")}>All</button>
        <button type="button" role="tab" aria-selected={tab === "attention"} onClick={() => setTab("attention")}>Needs attention</button>
      </div>
      {shown.length === 0 ? <p className="sheet-empty">Nothing recorded yet. Ask something and I'll keep it.</p> : (
        <ul className="shelf-list">
          {shown.map((claim) => {
            const row = presentRow(claim);
            return (
              <li key={claim.id} className="ink" style={{ ["--age" as string]: row.age }}>
                <p>{row.item}</p>
                <p className="num">{row.now}</p>
                {row.shelf ? <ShelfBar shelf={row.shelf} /> : null}
                {row.stamp ? <Stamp stamp={row.stamp} /> : null}
                <button type="button" onClick={() => onRecheck(`Is the ${row.item} still ${row.now}?`)}>Re-check</button>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
