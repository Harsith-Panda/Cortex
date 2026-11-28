import type { EntryView } from "../lib/present";
import { Citations } from "./Citations";
import { FreshnessMark } from "./FreshnessMark";
import { LedgerTable } from "./LedgerTable";
import { Markdown } from "../lib/markdown";
import { ProbeStrip } from "./ProbeStrip";
import { RecallCard } from "./RecallCard";
import { WorkLog } from "./WorkLog";

export function Entry({
  view,
  onRecheck,
}: {
  view: EntryView;
  onRecheck: (question: string) => void;
}) {
  return (
    <article className="entry">
      <div className="entry-gutter">
        <p className="entry-time">{view.time}</p>
        <p className="entry-zone">{view.zone}</p>
        {view.demo ? <p className="demo">DEMO</p> : null}
        {view.mark ? <p className={`gutter-glyph tone-${view.mark.label}`} aria-hidden="true">{view.mark.glyph}</p> : null}
      </div>
      <div className="entry-body">
        {view.mark ? <FreshnessMark glyph={view.mark.glyph} label={view.mark.label} detail={view.mark.detail} /> : null}
        {view.notices.map((notice) => <p key={notice} className="notice" role="status">{notice}</p>)}
        {view.probe ? <ProbeStrip label={view.probe.label} counts={view.probe.counts} /> : null}
        {view.recall ? (
          <RecallCard
            when={view.recall.when}
            question={view.recall.question}
            provenance={view.recall.provenance}
            recheck={view.recheck}
            onRecheck={() => onRecheck(view.recall?.question ?? "")}
          />
        ) : null}
        {view.lead ? <h3 className="lead">{view.lead}</h3> : null}
        {view.readings.map((line) => <p key={line} className="reading">{line}</p>)}
        {view.perLine ? <p className="per-line">{view.perLine}</p> : null}
        <LedgerTable rows={view.rows} footer={view.footer} onRecheck={onRecheck} />
        {view.body ? <Markdown text={view.body} sources={view.sources} /> : null}
        <Citations sources={view.sources} />
        {view.error ? <p className="notice">{view.error}</p> : null}
        {view.work ? <WorkLog line={view.work.line} details={view.work.details} /> : null}
      </div>
    </article>
  );
}
