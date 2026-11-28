import type { CortexEvent } from "../../shared/events";
import { filterQuery } from "../airlock/filter";
import { pastPrivateText, webTerms } from "../airlock/provenance";
import { compareAnswers } from "../answer/compare";
import { citationsIn } from "../answer/guard";
import { selectPassages, type Evidence, type Passage } from "../answer/passages";
import { looksUnanswered, onTopic } from "../answer/quality";
import { writeAnswer } from "../answer/write";
import { locateEvidence, looksJsOnly } from "../freshness/region";
import { classifyVolatility, isLiveQuestion } from "../freshness/volatility";
import { nextAssistantTurn, topicHistory } from "../ledger/list";
import { topicTerms, type Outcome } from "../ledger/recall";
import { htmlToText } from "../reader/text";
import { fetchPage } from "../../search/fetch";
import type { SearchHit } from "../../search/rank";
import { searchMany, type SearchQuery } from "../../search/tavily";
import { persistTurn, type PersistOptions } from "./persist";
import { comparisonPair, emptyWorkLog, queryBudget, since, stampStage, type WorkLog } from "./research";
import type { WorkingRow } from "./rows";
import type { TurnDeps, TurnInput } from "./turn";
import type { RoutedIntent } from "../router/intent";
import { subjectText } from "../router/memory";
import { WINDOWS } from "../freshness/volatility";

type SourceItem = Extract<CortexEvent, { event: "sources" }>["sources"][number];

const FETCH_TOP = 4;
const MAX_HITS = 10;
const MIN_PAGE_CHARS = 40;

export type WebOptions = {
  routed: RoutedIntent;
  /** The question to search and answer. Defaults to the user's message. */
  question?: string;
  /** Previous question of the chat, for follow-ups such as "what about Mumbai?". */
  context?: string;
  /** Hits already fetched by an earlier step this turn. No second search is spent. */
  hits?: SearchHit[];
  log?: WorkLog;
  /** Earlier answer to compare with, from the ledger. */
  earlier?: { at: string; timeZone: string; answer: string | null; question: string };
};

/**
 * The chat path. Search, read the best passages, write a cited answer, list the sources.
 * Search is the default for any factual question. Memory is only used to say what was said before.
 */
export async function* webAnswer(
  input: TurnInput,
  deps: TurnDeps,
  now: Date,
  options: WebOptions,
): AsyncGenerator<CortexEvent> {
  const started = deps.clock.now().getTime();
  const log = options.log ?? emptyWorkLog();
  const message = input.message.trim();
  const question = options.question ?? message;
  const live = isLiveQuestion(question);
  const standalone = options.context ? `${options.context} ${question}` : question;
  const topicText = subjectText(standalone) || question;
  // What the user typed may be "and in Mumbai?". The turn is stored with the question it was answered as.
  const resolved = standalone !== message ? standalone : undefined;
  const earlier = options.earlier ?? findEarlier(deps, topicText, now);
  let hits = options.hits ?? [];

  if (hits.length === 0) {
    const planned = planQueries(question, options.context, options.routed, live, now, input.timeZone);
    // Whitelist only what the user typed this turn (plus the resolved question). Prior chat
    // context may still shape the planned query string, but past-only private words are stripped.
    const past = pastPrivateText(deps.db);
    const publicTerms = webTerms(deps.db);
    const filtered = planned.map((query) => {
      const clean = filterQuery(query.query, `${message} ${question}`, past, publicTerms);
      return { ...query, query: clean.query, removed: clean.removed };
    });
    const removed = filtered.flatMap((query) => query.removed);
    if (removed.length > 0) {
      yield {
        event: "airlock",
        removed,
        query: filtered.map((query) => query.query).filter((query) => query.length > 0).join(" · "),
        before: planned.map((query) => query.query).join(" · "),
      };
    }
    const usable = filtered.filter((query) => query.query.length > 0);
    yield { event: "status", text: "Searching the web" };
    const searchAt = deps.clock.now().getTime();
    const searched = await searchMany(deps.search, usable, "fresh");
    stampStage(log, "searchMs", since(deps.clock.now(), searchAt));
    log.queries = usable.map((query) => query.query);
    log.cacheHits = searched.filter((result) => result.ok && result.cached).length;
    hits = dedupe(searched.flatMap((result) => (result.ok ? result.hits : []))).slice(0, MAX_HITS);
    const credits = searched.length > 0 && searched.every((result) => !result.ok && result.reason === "credits");
    if (hits.length === 0) {
      const text = credits
        ? "I can't search right now: today's free search credits are used up. I won't answer a factual question from memory. Try again tomorrow, or add a second search key in .env."
        : "I searched, but no results came back. Try rephrasing, or ask again in a minute.";
      if (credits) yield { event: "status", text: "Search credits are used up for today" };
      yield* finish(input, deps, now, log, started, text, [], [], { outcome: "unanswered", topicText, resolved });
      return;
    }
  }
  log.resultsRead = hits.length;

  yield { event: "status", text: `Reading ${Math.min(FETCH_TOP, hits.length)} pages` };
  const readAt = deps.clock.now().getTime();
  const evidence = await gather(hits, deps, log);
  stampStage(log, "readerMs", since(deps.clock.now(), readAt));
  const selected = selectPassages(question, evidence);

  if (selected.passages.length === 0) {
    const text = "I found pages but could not pull a readable passage that answers this. The sources are listed below so you can open them.";
    yield* finish(input, deps, now, log, started, text, evidenceSources(selected.sources, [], now), [], { outcome: "unanswered", topicText, resolved });
    return;
  }

  yield { event: "status", text: "Writing the answer" };
  const speakAt = deps.clock.now().getTime();
  const written = await writeAnswer({
    question,
    userMessage: message,
    now,
    timeZone: input.timeZone,
    passages: selected.passages,
    sourceCount: selected.sources.length,
    earlierQuestion: options.context,
    complete: (messages) => deps.complete("speaker", messages),
  });
  stampStage(log, "speakerMs", since(deps.clock.now(), speakAt));
  if (written.degraded) {
    yield {
      event: "degraded",
      reason: written.reason === "rejected"
        ? "The model's draft added details the sources do not contain, so these are the sources' own words."
        : "The writing model is busy or out of free quota, so these are the sources' own words.",
    };
  }

  const cited = new Set(citationsIn(written.text));
  // Memory keeps only what answers the question. A refusal or an off-topic passage is never stored as a fact.
  const keep = looksUnanswered(written.text)
    ? []
    : onTopic(topicText, selected.passages.filter((passage) => cited.has(passage.sourceN)));
  const outcome: Outcome = keep.length > 0 ? "answered" : "unanswered";
  const comparison = outcome === "answered" && earlier?.answer ? compareAnswers(earlier.answer, written.text) : null;
  const memoryNote = outcome === "answered" && earlier ? earlierLine(earlier, comparison, input.timeZone) : undefined;
  const body = [written.text, memoryNote, `As of ${stamp(now, input.timeZone)}.`].filter(Boolean).join("\n\n");
  if (memoryNote) log.memoryNote = memoryNote;

  const rows = claimRows(topicText, keep, evidence);
  const quotes = new Map<number, string>();
  for (const passage of selected.passages) {
    if (!quotes.has(passage.sourceN)) quotes.set(passage.sourceN, passage.text);
  }
  yield* finish(input, deps, now, log, started, body, evidenceSources(selected.sources, [...cited], now, quotes), rows, {
    outcome,
    topicText,
    resolved,
    coreText: written.text,
  });
}

async function* finish(
  input: TurnInput,
  deps: TurnDeps,
  now: Date,
  log: WorkLog,
  started: number,
  text: string,
  sources: SourceItem[],
  rows: WorkingRow[],
  persist: PersistOptions,
): AsyncGenerator<CortexEvent> {
  yield { event: "token", text };
  if (sources.length > 0) yield { event: "sources", sources };
  log.elapsedMs = Math.max(0, deps.clock.now().getTime() - started);
  const memory = persistTurn(input, deps, "fresh", input.message.trim(), text, rows, now, persist);
  yield { event: "work_log", ...log, memory };
  yield {
    event: "done",
    text,
    shape: "plain",
    checkedAt: deps.clock.now().toISOString(),
    userTurnId: memory.userTurnId,
    assistantTurnId: memory.assistantTurnId,
  };
}

async function gather(hits: SearchHit[], deps: TurnDeps, log: WorkLog): Promise<Evidence[]> {
  const top = hits.slice(0, FETCH_TOP);
  const pages = await Promise.all(top.map((hit) => fetchPage(hit.url, deps.fetchDeps)));
  return hits.map((hit, index) => {
    const page = pages[index];
    if (!page) return { hit, pageText: null };
    if (!page.ok) {
      log.blocked.push({ url: hit.url, reason: page.reason });
      return { hit, pageText: null };
    }
    const text = htmlToText(page.text);
    if (looksJsOnly(page.text) || text.length < MIN_PAGE_CHARS) {
      log.blocked.push({ url: hit.url, reason: "no readable text" });
      return { hit, pageText: null };
    }
    log.fetched.push({ url: hit.url });
    return { hit, pageText: page.text };
  });
}

function planQueries(
  question: string,
  context: string | undefined,
  routed: RoutedIntent,
  live: boolean,
  now: Date,
  timeZone: string,
): SearchQuery[] {
  const budget = queryBudget(question);
  const kind: SearchQuery["kind"] = live ? "live" : /\bpric/i.test(question) ? "price" : "general";
  const topic: SearchQuery["topic"] = /\b(news|headlines?)\b/i.test(question) ? "news" : "general";
  const fromRouter = routed.queries.filter((query) => query.trim().length > 0);
  const pair = comparisonPair(question);
  const texts = fromRouter.length > 0
    ? fromRouter
    : pair && !context
      ? [question.replace(pair.text, pair.left), question.replace(pair.text, pair.right)].map(tidy)
      : [tidy(context ? `${context} ${question}` : question)];
  return texts.slice(0, budget).map((query) => ({ query: withYear(query, now, timeZone).slice(0, 200), kind, topic }));
}

/** "latest" and "best" go stale fast. The year, written by code, steers the search engine to this year. */
export function withYear(query: string, now: Date, timeZone: string): string {
  if (!/\b(latest|newest|recent|current|best|top|new)\b/i.test(query) || /\b20\d{2}\b/.test(query)) return query;
  const year = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric" }).format(now);
  return `${query} ${year}`;
}

/** Drops chat filler so the search engine sees the topic. */
export function tidy(message: string): string {
  const cleaned = message
    .replace(/^\s*(hey|hi|hello|ok|okay|so|please|can you|could you|would you|tell me|i want to know|do you know)\b[\s,:-]*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 0 ? cleaned : message.trim();
}

function dedupe(hits: SearchHit[]): SearchHit[] {
  const seen = new Set<string>();
  return hits.filter((hit) => {
    if (seen.has(hit.url)) return false;
    seen.add(hit.url);
    return true;
  });
}

function evidenceSources(
  sources: ReturnType<typeof selectPassages>["sources"],
  cited: number[],
  now: Date,
  quotes: Map<number, string> = new Map(),
): SourceItem[] {
  return sources.map((source) => ({
    id: `s${source.n}`,
    url: source.url,
    seeded: false,
    n: source.n,
    title: source.title,
    domain: source.domain,
    kind: source.kind,
    cited: cited.includes(source.n),
    checkedAt: now.toISOString(),
    quote: quotes.get(source.n),
    party: source.kind === "snippet" ? "third" as const : "none" as const,
  }));
}

/** Cited passages are stored as claims so a later "is that still right?" has something to re-check. */
function claimRows(question: string, passages: Passage[], evidence: Evidence[]): WorkingRow[] {
  const label = topicTerms(question).slice(0, 3).join(" ") || "answer";
  return passages.slice(0, 6).map((passage, index) => {
    const item = evidence[passage.sourceN - 1];
    const hit = item?.hit;
    const classified = classifyVolatility({ entity: hit?.domain ?? "", attribute: question, quote: passage.text });
    const window = WINDOWS[classified.volatility];
    const page = passage.kind === "page" && item?.pageText ? locateEvidence(item.pageText, passage.text) : null;
    return {
      id: `n${index + 1}`,
      entity: hit?.domain ?? "web",
      attribute: label,
      value: passage.text,
      quote: passage.text,
      sourceUrl: hit?.url ?? null,
      zone: "green" as const,
      asOf: null,
      verdict: "served",
      seeded: false,
      kind: "statement" as const,
      residualRisk: false,
      ageS: 0,
      trustS: window.trustS,
      shelfS: window.shelfS,
      pendingClaim: {
        entity: hit?.domain ?? "web",
        attribute: label,
        value: passage.text,
        quote: passage.text,
        url: hit?.url ?? "",
        domain: hit?.domain ?? "",
        volatility: classified.volatility,
        hash: page?.hash ?? "",
        firstParty: false,
        evidenceKind: page ? ("page" as const) : ("snippet" as const),
      },
    };
  }).filter((row) => (row.pendingClaim?.url.length ?? 0) > 0);
}

/** The newest earlier answer to the same subject, from memory. Only answered, real questions count. */
function findEarlier(deps: TurnDeps, topicText: string, now: Date): WebOptions["earlier"] {
  const match = topicHistory(deps.db, topicText)
    .filter((turn) => !turn.seeded && turn.provenance === "recorded")
    .filter((turn) => now.getTime() - Date.parse(turn.utcTs) > 30_000)
    .sort((a, b) => Date.parse(b.utcTs) - Date.parse(a.utcTs))[0];
  if (!match) return undefined;
  const reply = nextAssistantTurn(deps.db, match);
  return { at: match.utcTs, timeZone: match.timeZone, answer: reply?.text ?? null, question: match.text };
}

function earlierLine(
  earlier: NonNullable<WebOptions["earlier"]>,
  comparison: ReturnType<typeof compareAnswers> | null,
  timeZone: string,
): string {
  const when = stamp(new Date(earlier.at), earlier.timeZone || timeZone);
  const head = `You asked this before, on ${when}.`;
  if (!comparison || comparison.kind === "no_facts") return `${head} Earlier answer is in your history.`;
  if (comparison.kind === "same") return `${head} Nothing in this answer replaces a name or figure from that answer.`;
  const now = comparison.now.join(", ") || "none new";
  const then = comparison.then.join(", ") || "none dropped";
  return `${head} A name or figure differs from that answer. Now: ${now}. Then: ${then}. This replaces the older record in memory.`;
}

export function stamp(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
}
