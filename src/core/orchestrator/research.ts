import type { CortexEvent } from "../../shared/events";
import { filterQuery } from "../airlock/filter";
import { pastPrivateText, webTerms } from "../airlock/provenance";
import { isFirstParty } from "../freshness/party";
import { locateEvidence } from "../freshness/region";
import { probeClaim, type ProbeTarget } from "../freshness/probe";
import { persistProbe } from "../freshness/store";
import { verdictForNewSince } from "../freshness/verdict";
import { classifyVolatility, isLiveQuestion } from "../freshness/volatility";
import { readBatch, readEvidence } from "../reader/read";
import type { RoutedIntent } from "../router/intent";
import { fetchPage } from "../../search/fetch";
import type { SearchHit } from "../../search/rank";
import { searchMany, type SearchQuery } from "../../search/tavily";
import type { TimeWindow } from "../time/resolve";
import type { TurnDeps, TurnInput } from "./turn";
import { WINDOWS } from "../freshness/volatility";
import { isShortlistAsk, type WorkingRow } from "./rows";

export type WorkLog = {
  queries: string[];
  resultsRead: number;
  fetched: Array<{ url: string }>;
  blocked: Array<{ url: string; reason: string }>;
  probes: Array<{ entity: string; verdict: string }>;
  dropped: number;
  cacheHits: number;
  memoryNote?: string;
  elapsedMs?: number;
  stages?: StageTimes;
};

export type StageTimes = {
  ledgerMs: number;
  probeMs: number;
  searchMs: number;
  readerMs: number;
  speakerMs: number;
};

export function since(now: Date, start: number): number {
  return Math.max(0, now.getTime() - start);
}

export function stampStage(log: WorkLog, key: keyof StageTimes, ms: number): void {
  log.stages = { ledgerMs: 0, probeMs: 0, searchMs: 0, readerMs: 0, speakerMs: 0, ...log.stages, [key]: ms };
}

export function emptyWorkLog(): WorkLog {
  return { queries: [], resultsRead: 0, fetched: [], blocked: [], probes: [], dropped: 0, cacheHits: 0 };
}

/** "AMD and Intel", "Postgres vs MySQL": two names to search separately. */
export function comparisonPair(message: string): { text: string; left: string; right: string } | null {
  const match = message.match(/\b([A-Z][\w+.#-]*)\s+(?:and|vs\.?|versus|or)\s+([A-Z][\w+.#-]*)/);
  if (!match || !match[1] || !match[2]) return null;
  return { text: match[0], left: match[1], right: match[2] };
}

export function queryBudget(message: string): number {
  if (/\bshortlisted\b/i.test(message)) return 3;
  if (comparisonPair(message)) return 2;
  if (/\b(compare|versus|vs\.?)\b/i.test(message)) return 2;
  const names = message.match(/\b[A-Z][a-z]{2,}\b/g) ?? [];
  if (new Set(names).size >= 2) return 2;
  return 1;
}

export async function probeRows(rows: WorkingRow[], deps: TurnDeps): Promise<WorkingRow[]> {
  return Promise.all(
    rows.map(async (row) => {
      const claim = row.claim!;
      if (claim.evidenceKind === "snippet" || !claim.evidenceHash) {
        row.probe = false;
        return row;
      }
      const target: ProbeTarget = {
        url: claim.sourceUrl ?? "",
        quote: claim.quote ?? "",
        value: claim.value,
        firstParty: claim.firstParty,
        evidenceHash: claim.evidenceHash ?? "",
        etag: claim.etag,
        lastModified: claim.lastModified,
      };
      const result = await probeClaim(target, {
        fetchDeps: deps.fetchDeps,
        readRegion: (region) => readRegion(region, deps),
      });
      const probedAt = deps.clock.now();
      persistProbe(deps.db, claim.id, probedAt, result);
      row.verdict = result.verdict.verdict;
      row.verdictAt = probedAt.toISOString();
      row.residualRisk = false;
      if (result.verdict.verdict === "changed") {
        row.priorValue = row.value;
        row.value = result.verdict.newValue;
        row.quote = result.verdict.quote;
      }
      if (result.verdict.verdict === "confirmed_live") row.ageS = 0;
      if (result.verdict.verdict === "unverifiable" || result.verdict.verdict === "gone") {
        row.note = [row.note, result.verdict.reason].filter(Boolean).join(" ");
      }
      return row;
    }),
  );
}

export async function researchGaps(
  input: TurnInput,
  deps: TurnDeps,
  routed: RoutedIntent,
  rows: WorkingRow[],
  windows: TimeWindow[],
  extras: { live: boolean; stated: string[]; assumed: boolean } = { live: false, stated: [], assumed: false },
): Promise<{ rows: WorkingRow[]; events: CortexEvent[]; notes: string[]; log: WorkLog; hits: SearchHit[] }> {
  const events: CortexEvent[] = [];
  const notes: string[] = [];
  const log = emptyWorkLog();
  const shortlist = isShortlistAsk(input.message);
  const needsSearch =
    routed.intent === "fresh"
    || rows.every((row) => !row.claim)
    || /\bshipped\b/i.test(input.message)
    || (shortlist && /\bpric/i.test(input.message))
    || extras.assumed
    || extras.live;
  const unverified = rows.filter((row) => row.verdict === "unverifiable" || row.verdict === "gone");
  if (!needsSearch && unverified.length === 0) return { rows: [], events, notes, log, hits: [] };

  const budget = extras.assumed ? 3 : queryBudget(input.message);
  const kind = extras.live ? "live" : /\bpric/i.test(input.message) ? "price" : "general";
  const fromIntent: SearchQuery[] = extras.assumed
    ? [{ query: "CRM tools pricing HubSpot Salesforce Pipedrive for sales team".slice(0, 200), kind: "price" }]
    : extras.stated.length > 0 && rows.every((row) => !row.claim)
      ? extras.stated.slice(0, 3).map((name) => ({ query: `${name} pricing`.slice(0, 200), kind: "price" }))
      : buildQueries(input.message, routed, rows, windows);
  const built: SearchQuery[] = fromIntent.length > 0 ? fromIntent : [{ query: input.message.slice(0, 200), kind }];
  const seeded = built.slice(0, budget).map((query) => ({ ...query, kind: query.kind ?? kind }));
  const past = pastPrivateText(deps.db);
  const publicTerms = [
    ...webTerms(deps.db),
    ...rows.map((row) => `${row.entity} ${row.attribute}`),
  ];
  const filtered = seeded.map((query) => {
    const clean = filterQuery(query.query, input.message, past, publicTerms);
    return { ...query, query: clean.query, removed: clean.removed };
  });
  const removed = filtered.flatMap((query) => query.removed);
  if (removed.length > 0) {
    events.push({
      event: "airlock",
      removed,
      query: filtered.map((query) => query.query).filter((query) => query.length > 0).join(" · "),
      before: seeded.map((query) => query.query).join(" · "),
    });
  }
  const usable = filtered.filter((query) => query.query.length > 0);
  if (usable.length === 0) return { rows: [], events, notes, log, hits: [] };

  const searchAt = deps.clock.now().getTime();
  const searched = await searchMany(deps.search, usable, routed.intent === "fresh" ? "fresh" : "recheck");
  stampStage(log, "searchMs", since(deps.clock.now(), searchAt));
  log.queries = usable.map((query) => query.query);
  log.cacheHits = searched.filter((result) => result.ok && result.cached).length;
  if (searched.some((result) => !result.ok && result.reason === "credits")) {
    notes.push("Search credits are used up for today. Showing the ledger and probes only.");
    events.push({ event: "status", text: "Search credits are used up for today" });
    return { rows: [], events, notes, log, hits: [] };
  }

  const hits = searched.flatMap((result) => (result.ok ? result.hits : [])).slice(0, 4);
  log.resultsRead = hits.length;
  if (hits.length === 0 && /\bshipped\b/i.test(input.message)) {
    notes.push("No recorded launch since the stored answer.");
  }
  const upgrade = hits.filter((hit) => shouldFetch(hit, input.message));
  const fetched = await Promise.all(upgrade.map(async (hit) => ({ hit, page: await fetchPage(hit.url, deps.fetchDeps) })));
  const pageByUrl = new Map(fetched.map((item) => [item.hit.url, item.page]));
  const pieces: Array<{ key: string; hit: SearchHit; text: string; kind: "page" | "snippet" }> = [];
  for (const hit of hits) {
    const page = pageByUrl.get(hit.url);
    if (page?.ok && page.text.trim().length > 0) {
      pieces.push({ key: hit.url, hit, text: page.text, kind: "page" });
      log.fetched.push({ url: hit.url });
      continue;
    }
    if (page && !page.ok) log.blocked.push({ url: hit.url, reason: page.reason });
    if (hit.snippet.trim().length > 0) pieces.push({ key: hit.url, hit, text: hit.snippet, kind: "snippet" });
  }

  const readAt = deps.clock.now().getTime();
  const read = await readBatch({
    pieces: pieces.map((piece) => ({ key: piece.key, text: piece.text })),
    complete: async (messages) => {
      const result = await deps.complete("reader", messages);
      return result.ok ? result : { ok: false };
    },
  });
  log.dropped += read.dropped;
  stampStage(log, "readerMs", since(deps.clock.now(), readAt));
  if (read.failed) {
    notes.push("The reader model hit its free-tier limit, so I could not extract claims from the pages.");
    events.push({ event: "degraded", reason: "The reader model is busy or out of free quota. Answering from the search results directly." });
  }

  const created: WorkingRow[] = [];
  const shipped = /\bshipped\b/i.test(input.message);
  for (const claim of read.claims) {
    const piece = pieces.find((item) => item.key === claim.sourceKey);
    if (!piece) continue;
    const classified = classifyVolatility({
      entity: claim.entity,
      attribute: claim.attribute,
      quote: claim.quote,
      hint: claim.volatilityHint,
    });
    const tier = sourceTier(claim.entity, piece.hit.url);
    const launch = shipped && tier !== "other" && piece.kind === "page";
    if (launch) {
      const checked = verdictForNewSince({ quote: claim.quote, url: piece.hit.url, asOf: deps.clock.now().toISOString(), tier });
      if (checked.verdict !== "new_since") continue;
    }
    const cited = piece.kind === "snippet" || tier !== "first";
    const window = WINDOWS[classified.volatility];
    created.push({
      id: `n${created.length + 1}`,
      entity: claim.entity,
      attribute: claim.attribute,
      value: claim.value,
      quote: claim.quote,
      sourceUrl: piece.hit.url,
      zone: "green",
      asOf: null,
      verdict: launch ? "new_since" : "served",
      seeded: false,
      kind: claim.value === claim.quote ? "statement" : "figure",
      residualRisk: false,
      note: cited ? `per ${piece.hit.domain}` : launch ? "lower confidence than a probe" : undefined,
      ageS: 0,
      trustS: window.trustS,
      shelfS: window.shelfS,
      pendingClaim: {
        entity: claim.entity,
        attribute: claim.attribute,
        value: claim.value,
        quote: claim.quote,
        url: piece.hit.url,
        domain: piece.hit.domain,
        volatility: classified.volatility,
        hash: piece.kind === "page" ? locateEvidence(piece.text, claim.quote)?.hash ?? "" : "",
        firstParty: isFirstParty(claim.entity, piece.hit.url),
        evidenceKind: piece.kind,
      },
    });
  }
  return { rows: created, events, notes: notes.filter((note) => note.length > 0), log, hits };
}

function shouldFetch(hit: SearchHit, message: string): boolean {
  if (isLiveQuestion(message)) return false;
  if (/\b(pric(?:e|es|ing)|plans?|fees?)\b/i.test(`${message} ${hit.snippet} ${hit.url}`)) return true;
  const label = hit.domain.split(".")[0] ?? "";
  return label.length > 2 && message.toLowerCase().includes(label.toLowerCase());
}

function buildQueries(message: string, routed: RoutedIntent, rows: WorkingRow[], windows: TimeWindow[]): SearchQuery[] {
  if (routed.queries.length > 0) return routed.queries.map((query) => ({ query }));
  if (/\bshipped\b/i.test(message)) {
    const startDate = windows[0]?.startDate;
    return rows
      .filter((row) => row.claim)
      .slice(0, 3)
      .map((row) => ({ query: `${row.entity} CRM changelog pricing`, startDate, kind: "general" as const }));
  }
  if (isShortlistAsk(message) && /\bpric/i.test(message)) {
    const named = rows.filter((row) => row.claim).slice(0, 3);
    if (named.length > 0) {
      return named.map((row) => ({ query: `${row.entity} pricing`.slice(0, 200), kind: "price" as const }));
    }
  }
  if (routed.intent === "fresh") return [{ query: message.slice(0, 200) }];
  return rows
    .filter((row) => row.verdict === "unverifiable" || row.verdict === "gone" || (row.seeded && row.claim))
    .slice(0, 3)
    .map((row) => ({ query: `${row.entity} ${row.attribute}`.slice(0, 200) }));
}

async function readRegion(region: string, deps: TurnDeps): Promise<{ value: string; quote: string } | null> {
  const read = await readEvidence({
    pageText: region,
    complete: (messages) => deps.complete("reader", messages),
  });
  const claim = read.claims[0];
  if (!claim) return null;
  return { value: claim.value, quote: claim.quote };
}

function sourceTier(entity: string, url: string): "first" | "second" | "other" {
  if (isFirstParty(entity, url)) return "first";
  const host = new URL(url).hostname.replace(/^www\./, "");
  if (host === "github.com" || host === "wikipedia.org" || host.endsWith(".gov")) return "second";
  return "other";
}
