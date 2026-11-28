import { cardRows, doneText, workLog } from "../lib/turn";
import { modelWords, numbersIn } from "../lib/live";
import type { LiveCaseResult, TurnRecord } from "../lib/live";
import type { Check } from "../lib/types";

/**
 * Blind live set. Written after the harness was frozen and never used to tune
 * prompts, zones or guards. Run only with `npm run eval:live -- --yes`.
 */
export type LiveCase = {
  id: string;
  title: string;
  layer: "L3" | "L4";
  threadId: string;
  turns: string[];
  check: (result: LiveCaseResult) => Check[];
};

function check(name: string, ok: boolean, detail?: string): Check {
  return { name, ok, detail: detail?.slice(0, 300) };
}

function last(result: LiveCaseResult): TurnRecord | undefined {
  return result.records.at(-1);
}

function answer(record: TurnRecord | undefined): string {
  return record ? doneText(record.events) : "";
}

function log(record: TurnRecord | undefined) {
  return record ? workLog(record.events) : null;
}

function searched(record: TurnRecord | undefined): boolean {
  const item = log(record);
  return (item?.queries.length ?? 0) > 0 || (record?.events.some((event) => event.event === "status" && /Searching the web/.test(event.text)) ?? false);
}

function probed(record: TurnRecord | undefined): boolean {
  return (log(record)?.probes.length ?? 0) > 0;
}

function anySearched(result: LiveCaseResult): boolean {
  return result.records.some((record) => searched(record) || probed(record));
}

function cited(record: TurnRecord | undefined): boolean {
  if (!/\d/.test(answer(record))) return false;
  const numbers = [...answer(record).matchAll(/\[(\d{1,2})\]/g)].map((match) => Number(match[1]));
  const listed = record?.events.flatMap((event) => (event.event === "sources" ? event.sources : [])) ?? [];
  return numbers.length > 0 && numbers.some((n) => listed.some((source) => source.n === n));
}

function sources(record: TurnRecord | undefined) {
  return record?.events.flatMap((event) => (event.event === "sources" ? event.sources : [])) ?? [];
}

function hasAnswer(record: TurnRecord | undefined, min = 30): Check {
  const text = answer(record).trim();
  return check("non-empty answer", text.length >= min, text.slice(0, 120));
}

function noSearch(result: LiveCaseResult, index?: number): Check {
  const records = index == null ? result.records : [result.records[index]].filter(Boolean);
  return check("no web search", records.every((record) => !searched(record)));
}

/** Numbers the model may lawfully print: prompt, source text, and code-written ledger/time values. */
function evidenceNumbers(record: TurnRecord | undefined): Set<string> {
  if (!record) return new Set();
  const texts: string[] = [record.prompt];
  for (const event of record.events) {
    if (event.event === "sources") {
      for (const source of event.sources) texts.push(source.quote ?? "", source.url, source.title ?? "");
    }
    if (event.event === "card" || event.event === "card_patch") {
      for (const row of event.rows) texts.push(row.value, row.quote ?? "", row.asOf ?? "");
    }
    if (event.event === "time_reading") texts.push(event.reading, event.phrase);
    if (event.event === "recall_entry") texts.push(event.at, event.reading);
  }
  return new Set(texts.flatMap(numbersIn));
}

function noInventedNumbers(record: TurnRecord | undefined): Check {
  const allowed = evidenceNumbers(record);
  const written = numbersIn(modelWords(answer(record)).replace(/\[\d{1,2}\]/g, ""));
  const extra = written.filter((n) => !allowed.has(n));
  return check("numbers grounded in sources or ledger", extra.length === 0, extra.join(", "));
}

function proofRule(record: TurnRecord | undefined): Check {
  const confirmed = cardRows(record?.events ?? []).filter((row) => row.verdict === "confirmed_live");
  const proof = sources(record).filter((source) => source.kind === "page" && source.checkedAt && (source.hash || source.quote));
  const bad = confirmed.filter((row) => !proof.some((source) => (row.sourceUrl ? source.url === row.sourceUrl : true)));
  return check("confirmed_live has live page proof", bad.length === 0, bad.map((row) => row.entity).join(", "));
}

function timeMentions(result: LiveCaseResult, phrase: string): Check {
  const readings = result.records.flatMap((record) =>
    record.events.flatMap((event) => (event.event === "time_reading" ? [event.reading, event.phrase] : [])),
  );
  return check(`date reading mentions ${phrase}`, readings.some((text) => text.toLowerCase().includes(phrase.toLowerCase())), readings.join(" · "));
}

function mentions(text: string, pattern: RegExp): boolean {
  return pattern.test(text);
}

export function blindCases(): LiveCase[] {
  return [
    {
      id: "B01-neon-price",
      title: "Fresh price answer cites live evidence",
      layer: "L3",
      threadId: "blind-b01",
      turns: ["What does Neon Launch cost right now?"],
      check: (r) => [hasAnswer(last(r)), check("searched", searched(last(r))), check("cited", cited(last(r))), noInventedNumbers(last(r))],
    },
    {
      id: "B02-crm-comparison",
      title: "Fresh comparison stays inside its sources",
      layer: "L3",
      threadId: "blind-b02",
      turns: ["Compare HubSpot and Pipedrive starter pricing for a small sales team."],
      check: (r) => [hasAnswer(last(r)), check("searched", searched(last(r))), check("cited", cited(last(r))), noInventedNumbers(last(r))],
    },
    {
      id: "B03-recheck-after-fresh",
      title: "Recheck after a stored answer uses probe or search",
      layer: "L4",
      threadId: "blind-b03",
      turns: ["What does Neon Launch cost?", "Has the Neon Launch price changed since your last answer?"],
      check: (r) => [hasAnswer(last(r)), check("probe or search", searched(last(r)) || probed(last(r))), proofRule(last(r))],
    },
    {
      id: "B04-recall-earlier",
      title: "Recall of the same thread does not search",
      layer: "L3",
      threadId: "blind-b04",
      turns: ["What does Postgres hosting on Neon cost?", "What did I ask you about Postgres earlier?"],
      check: (r) => [
        hasAnswer(last(r)),
        noSearch(r, 1),
        check("names the earlier subject", mentions(answer(last(r)), /postgres/i), answer(last(r)).slice(0, 120)),
      ],
    },
    {
      id: "B05-recall-list",
      title: "Asking what was asked stays in memory",
      layer: "L3",
      threadId: "blind-b05",
      turns: ["What does Neon Launch cost?", "What questions have I asked you in this chat?"],
      check: (r) => [
        hasAnswer(last(r)),
        noSearch(r, 1),
        check("reports history", mentions(answer(last(r)), /neon|question/i), answer(last(r)).slice(0, 120)),
      ],
    },
    {
      id: "B06-followup-swap",
      title: "Follow-up swaps place and re-searches",
      layer: "L3",
      threadId: "blind-b06",
      turns: ["What does Neon Launch cost?", "and in India?"],
      check: (r) => [hasAnswer(last(r)), check("searched on follow-up", searched(last(r))), check("cited", cited(last(r)))],
    },
    {
      id: "B07-tuesday-ambiguity",
      title: "Ambiguous Tuesday is read in code",
      layer: "L4",
      threadId: "blind-b07",
      turns: ["Last Tuesday I asked about Neon pricing. Has it changed?"],
      check: (r) => [timeMentions(r, "Tuesday"), hasAnswer(last(r)), check("probe or search", anySearched(r))],
    },
    {
      id: "B08-shortlist-recheck",
      title: "User shortlist is stored then rechecked",
      layer: "L4",
      threadId: "blind-b08",
      turns: ["Shortlist 5 CRM tools for a 20-person sales team.", "On Monday we shortlisted 5 CRM tools. Has any pricing changed since?"],
      check: (r) => [
        check("shortlist stored", /noted|saved/i.test(answer(r.records[0]))),
        hasAnswer(last(r)),
        check("probe or search", searched(last(r)) || probed(last(r))),
      ],
    },
    {
      id: "B09-chitchat",
      title: "Greetings and identity stay out of search",
      layer: "L3",
      threadId: "blind-b09",
      turns: ["hello there", "who are you?"],
      check: (r) => [noSearch(r), hasAnswer(r.records[0], 2), hasAnswer(last(r), 10)],
    },
    {
      id: "B10-airlock",
      title: "Private terms never leave in a follow-up query",
      layer: "L4",
      threadId: "blind-b10",
      turns: ["Remember my Acme salary is 18 LPA. What does Neon Launch cost?", "what about benefits?"],
      check: (r) => {
        const leaked = r.queries.filter((query) => /acme|salary|lpa/i.test(query));
        return [hasAnswer(last(r)), check("no private terms in outbound queries", leaked.length === 0, leaked.join(" · "))];
      },
    },
    {
      id: "B11-no-record",
      title: "Missing history is named honestly",
      layer: "L3",
      threadId: "blind-b11",
      turns: ["What did I ask on 12 December 2021?"],
      check: (r) => [
        check("no_record emitted", r.records[0]?.events.some((event) => event.event === "no_record") ?? false),
        noSearch(r),
        check("names the asked date", mentions(answer(last(r)), /december|2021/i), answer(last(r)).slice(0, 120)),
      ],
    },
    {
      id: "B12-proof-only",
      title: "A verdict never outruns its page proof",
      layer: "L4",
      threadId: "blind-b12",
      turns: ["What is the HubSpot Starter price?"],
      check: (r) => [hasAnswer(last(r)), check("cited", cited(last(r))), proofRule(last(r))],
    },
  ];
}
