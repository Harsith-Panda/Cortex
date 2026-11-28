import type { ShelfView } from "../lib/present";

export function ShelfBar({ shelf }: { shelf: ShelfView }) {
  return (
    <div className="shelf">
      <div className="shelf-track" aria-hidden="true">
        <i className="seg fresh" style={{ width: `${shelf.trust}%` }} />
        <i className="seg aging" style={{ width: `${shelf.hold}%` }} />
        <i className="seg stale" style={{ width: `${shelf.tail}%` }} />
        <b className="shelf-mark" style={{ left: `${shelf.marker}%` }} />
      </div>
      <p>{shelf.caption}</p>
    </div>
  );
}
