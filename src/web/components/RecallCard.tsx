export function RecallCard({
  when,
  question,
  provenance,
  recheck,
  onRecheck,
}: {
  when: string;
  question: string;
  provenance: string;
  recheck: string | null;
  onRecheck: () => void;
}) {
  return (
    <section className="recall">
      <p className="recall-when">You asked · {when}</p>
      <p className="recall-q">“{question}”</p>
      <p className="recall-from">{provenance}</p>
      {recheck ? <button type="button" onClick={onRecheck}>{recheck}</button> : null}
    </section>
  );
}
