import { motion, useReducedMotion } from "motion/react";
import { ledgerEndMs } from "../lib/motion";
import type { RowView } from "../lib/present";
import { EvidencePeek } from "./EvidencePeek";
import { ShelfBar } from "./ShelfBar";
import { Stamp } from "./Stamp";

const RISE = [0.2, 0.8, 0.2, 1] as const;

export function LedgerTable({
  rows,
  footer,
  onRecheck,
}: {
  rows: RowView[];
  footer: string | null;
  onRecheck: (item: string) => void;
}) {
  const reduced = useReducedMotion();
  if (rows.length === 0) return null;
  const changed = rows.some((row) => row.struck);
  const stagger = reduced ? 0 : ledgerEndMs(rows.length, changed).staggerMs;
  return (
    <div className="ledger-wrap">
      <table className="ledger-table">
        <thead>
          <tr>
            <th>Item</th>
            <th>Then</th>
            <th>Now</th>
            <th>Shelf</th>
            <th>Verdict</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <motion.tr
              key={row.id}
              className={`rule-${row.rule}${row.dashed ? " dashed" : ""}`}
              initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: reduced ? 0 : 0.22, delay: (index * stagger) / 1000, ease: RISE }}
            >
              <th scope="row">{row.item}{row.demo ? <span className="demo"> DEMO</span> : null}</th>
              <td className="num">{row.prior ? <s className={row.struck ? "strike" : ""}>{row.prior}</s> : "—"}</td>
              <td className={`num ink now${row.struck ? " slide" : ""}${row.hatch ? " hatch" : ""}`} style={{ ["--age" as string]: row.age }}>{row.now}</td>
              <td>{row.shelf ? <ShelfBar shelf={row.shelf} /> : null}</td>
              <td>
                {row.stamp ? <Stamp stamp={row.stamp} /> : null}
                <span className="row-actions">
                  <button type="button" onClick={() => onRecheck(row.item)}>Re-check</button>
                  {row.peek ? <EvidencePeek peek={row.peek}>Source</EvidencePeek> : null}
                </span>
              </td>
            </motion.tr>
          ))}
        </tbody>
      </table>
      {footer ? <p className="ledger-foot">{footer}</p> : null}
    </div>
  );
}
