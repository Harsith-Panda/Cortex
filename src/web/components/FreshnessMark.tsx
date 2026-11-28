export function FreshnessMark({ glyph, label, detail }: { glyph: string; label: string; detail: string }) {
  return (
    <p className={`freshness tone-${label}`} title={detail}>
      <span aria-hidden="true">{glyph}</span> {label} · {detail}
    </p>
  );
}
