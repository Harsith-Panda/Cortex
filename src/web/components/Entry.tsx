import { useEffect, useState } from "react";
import { answerMotionMs, countWords, narrativeTiming } from "../lib/motion";
import { InlineMarkdown, Markdown } from "../lib/markdown";
import type { EntryView } from "../lib/present";
import { AirlockNotice } from "./AirlockNotice";
import { NoRecord } from "./NoRecord";
import { Citations } from "./Citations";
import { FreshnessMark } from "./FreshnessMark";
import { LedgerTable } from "./LedgerTable";
import { ProbeStrip } from "./ProbeStrip";
import { RecallCard } from "./RecallCard";
import { WorkLog } from "./WorkLog";

export function Entry({
  view,
  question,
  onRecheck,
  onPickDate,
}: {
  view: EntryView;
  question: string;
  onRecheck: (question: string) => void;
  onPickDate: () => void;
}) {
  const [skipped, setSkipped] = useState(false);
  const textKey = `${view.lead}\n${view.body}`;
  useEffect(() => setSkipped(false), [textKey]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLTextAreaElement) return;
      setSkipped(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const words = countWords(`${view.lead} ${view.body}`);
  const changed = view.rows.some((row) => row.struck);
  const timing = reduced || skipped ? { stepMs: 0, fadeMs: 0, totalMs: 0 } : narrativeTiming(words);
  const motionMs = answerMotionMs({
    rows: view.rows.length,
    changed,
    words,
    redaction: view.airlock.length > 0,
    reink: false,
    reduced: reduced || skipped,
  });
  const leadWords = countWords(view.lead);
  const showLead = Boolean(view.lead) && !(view.recall && view.lead.startsWith("You asked on "));
  const showCitations = Boolean(view.lead || view.body || view.rows.length > 0 || view.noRecord || view.error);

  return (
    <article className="entry" data-motion-ms={motionMs} onClick={() => setSkipped(true)}>
      {view.degraded ? <p className="degraded" role="status" aria-live="polite">{view.degraded}</p> : null}
      <div className="entry-gutter">
        <p className="entry-time">{view.time}</p>
        <p className="entry-zone">{view.zone}</p>
        {view.demo ? <p className="demo">DEMO</p> : null}
        {view.mark ? <p className={`gutter-glyph tone-${view.mark.label}`} aria-hidden="true">{view.mark.glyph}</p> : null}
      </div>
      <div className="entry-body">
        {view.mark ? <FreshnessMark glyph={view.mark.glyph} label={view.mark.label} detail={view.mark.detail} /> : null}
        {view.demoLine ? <p className="demo-line">{view.demoLine}</p> : null}
        {view.noRecord ? (
          <NoRecord
            miss={view.noRecord}
            onSearch={() => onRecheck(`Search fresh: ${view.noRecord?.search ?? question}`)}
            onPickDate={onPickDate}
          />
        ) : null}
        {view.probe ? <ProbeStrip label={view.probe.label} counts={view.probe.counts} ticks={view.probe.ticks} done={view.probe.done} /> : null}
        {view.recall ? (
          <RecallCard
            when={view.recall.when}
            question={view.recall.question}
            provenance={view.recall.provenance}
            recheck={view.recheck}
            onRecheck={() => onRecheck(view.recall?.question ?? "")}
          />
        ) : null}
        {showLead ? (
          <h3 className="lead">
            <InlineMarkdown text={view.lead} sources={view.sources} stepMs={timing.stepMs} fadeMs={timing.fadeMs} skipped={skipped || reduced} />
          </h3>
        ) : null}
        {view.readings.map((line) => <p key={line} className="reading">{line}</p>)}
        {view.perLine ? <p className="per-line">{view.perLine}</p> : null}
        <LedgerTable rows={view.rows} footer={view.footer} onRecheck={onRecheck} />
        {view.body ? (
          <Markdown
            text={view.body}
            sources={view.sources}
            stepMs={timing.stepMs}
            fadeMs={timing.fadeMs}
            skipped={skipped || reduced}
            startAt={leadWords}
          />
        ) : null}
        {showCitations ? <Citations sources={view.sources} /> : null}
        <AirlockNotice parts={view.airlock} />
        {view.error ? <p className="notice">{view.error}</p> : null}
        {view.work ? <WorkLog line={view.work.line} details={view.work.details} /> : null}
      </div>
    </article>
  );
}
