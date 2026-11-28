import type { RowView } from "../lib/present";
import { EvidencePeek } from "./EvidencePeek";
import { ShelfBar } from "./ShelfBar";
import { Stamp } from "./Stamp";

export function LedgerTable({
  rows,
  footer,
  onRecheck,
}: {
  rows: RowView[];
  footer: string | null;
  onRecheck: (item: string) => void;
}) {
  if (rows.length === 0) return null;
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
            <tr
              key={row.id}
              className={`row-ink rule-${row.rule}${row.dashed ? " dashed" : ""}`}
              style={{ animationDelay: `${index * 40}ms` }}
            >
              <th scope="row">{row.item}{row.demo ? <span className="demo"> DEMO</span> : null}</th>
              <td className="num">{row.prior ? <s className={row.struck ? "strike" : ""}>{row.prior}</s> : "—"}</td>
              <td className={`num ink${row.hatch ? " hatch" : ""}`} style={{ ["--age" as string]: row.age }}>{row.now}</td>
              <td>{row.shelf ? <ShelfBar shelf={row.shelf} /> : null}</td>
              <td>
                {row.stamp ? <Stamp stamp={row.stamp} /> : null}
                <span className="row-actions">
                  <button type="button" onClick={() => onRecheck(row.item)}>Re-check</button>
                  {row.peek ? <EvidencePeek peek={row.peek}>Source</EvidencePeek> : null}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {footer ? <p className="ledger-foot">{footer}</p> : null}
    </div>
  );
}
