import type { CortexEvent } from "../../shared/events";
import { filterQuery } from "../airlock/filter";
import { pastUserText } from "../ledger/list";
import { isFirstParty } from "../freshness/party";
import { locateEvidence } from "../freshness/region";
import { probeClaim, type ProbeTarget } from "../freshness/probe";
import { persistProbe } from "../freshness/store";
import { verdictForNewSince } from "../freshness/verdict";
import { classifyVolatility } from "../freshness/volatility";
import { readEvidence } from "../reader/read";
import type { RoutedIntent } from "../router/intent";
import { fetchPage } from "../../search/fetch";
import { searchMany, type SearchQuery } from "../../search/tavily";
import type { TimeWindow } from "../time/resolve";
import type { TurnDeps, TurnInput } from "./turn";
import type { WorkingRow } from "./rows";

export async function probeRows(rows: WorkingRow[], deps: TurnDeps): Promise<WorkingRow[]> {
  return Promise.all(
    rows.map(async (row) => {
      const claim = row.claim!;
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
      persistProbe(deps.db, claim.id, deps.clock.now(), result);
      row.verdict = result.verdict.verdict;
      row.residualRisk = false;
      if (result.verdict.verdict === "changed") {
        row.value = result.verdict.newValue;
        row.quote = result.verdict.quote;
      }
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
): Promise<{ rows: WorkingRow[]; events: CortexEvent[]; notes: string[] }> {
  const events: CortexEvent[] = [];
  const notes: string[] = [];
  const needsSearch = routed.intent === "fresh" || rows.every((row) => !row.claim) || /\bshipped\b/i.test(input.message);
  const unverified = rows.filter((row) => row.verdict === "unverifiable" || row.verdict === "gone");
  if (!needsSearch && unverified.length === 0) return { rows: [], events, notes };

  const queries = buildQueries(input.message, routed, rows, windows).slice(0, routed.intent === "fresh" ? 3 : 6);
  const past = pastUserText(deps.db, input.threadId);
  const filtered = queries.map((query) => {
    const clean = filterQuery(
      query.query,
      input.message,
      past,
      rows.map((row) => `${row.entity} ${row.attribute}`),
    );
    return { ...query, query: clean.query, removed: clean.removed };
  });
  const removed = filtered.flatMap((query) => query.removed);
  if (removed.length > 0) events.push({ event: "airlock", removed });
  const usable = filtered.filter((query) => query.query.length > 0);
  if (usable.length === 0) return { rows: [], events, notes };

  const searched = await searchMany(deps.search, usable, routed.intent === "fresh" ? "fresh" : "recheck");
  if (searched.some((result) => !result.ok && result.reason === "credits")) {
    notes.push("Search credits are used up for today. Showing the ledger and probes only.");
    events.push({ event: "status", text: "Search credits are used up for today" });
    return { rows: [], events, notes };
  }

  const hits = searched.flatMap((result) => (result.ok ? result.hits : [])).slice(0, 3);
  if (hits.length === 0 && /\bshipped\b/i.test(input.message)) {
    notes.push("No recorded launch since the stored answer.");
  }
  const pages = await Promise.all(hits.map(async (hit) => ({ hit, page: await fetchPage(hit.url, deps.fetchDeps) })));
  const created: WorkingRow[] = [];
  let readerFailed = false;
  const shipped = /\bshipped\b/i.test(input.message);
  for (const { hit, page } of pages) {
    if (!page.ok) {
      notes.push(`${hit.domain} could not be fetched (${page.reason}).`);
      continue;
    }
    const read = await readEvidence({
      pageText: page.text,
      complete: async (messages) => {
        const result = await deps.complete("reader", messages);
        if (!result.ok) {
          readerFailed = true;
          return { ok: false };
        }
        return result;
      },
    });
    for (const claim of read.claims) {
      const classified = classifyVolatility({
        entity: claim.entity,
        attribute: claim.attribute,
        quote: claim.quote,
        hint: claim.volatilityHint,
      });
      const tier = sourceTier(claim.entity, hit.url);
      const launch = shipped && tier !== "other";
      if (launch) {
        const checked = verdictForNewSince({ quote: claim.quote, url: hit.url, asOf: deps.clock.now().toISOString(), tier });
        if (checked.verdict !== "new_since") continue;
      }
      const reported = !launch;
      created.push({
        id: `n${created.length + 1}`,
        entity: claim.entity,
        attribute: claim.attribute,
        value: claim.value,
        quote: claim.quote,
        sourceUrl: hit.url,
        zone: "green",
        asOf: null,
        verdict: launch ? "new_since" : "served",
        seeded: false,
        kind: claim.value === claim.quote ? "statement" : "figure",
        residualRisk: false,
        note: reported && tier !== "first" ? `per ${hit.domain}` : launch ? "lower confidence than a probe" : undefined,
        pendingClaim: {
          entity: claim.entity,
          attribute: claim.attribute,
          value: claim.value,
          quote: claim.quote,
          url: hit.url,
          domain: hit.domain,
          volatility: classified.volatility,
          hash: locateEvidence(page.text, claim.quote)?.hash ?? "",
          firstParty: isFirstParty(claim.entity, hit.url),
        },
      });
    }
  }
  if (readerFailed) {
    notes.push("Reader unavailable. Unverified entities are unverifiable (model busy).");
    events.push({ event: "degraded", reason: "Reader unavailable. Probe-only verdicts. unverifiable (model busy)" });
  }
  return { rows: created, events, notes: notes.filter((note) => note.length > 0) };
}

function buildQueries(message: string, routed: RoutedIntent, rows: WorkingRow[], windows: TimeWindow[]): SearchQuery[] {
  if (routed.queries.length > 0) return routed.queries.map((query) => ({ query }));
  if (/\bshipped\b/i.test(message)) {
    const startDate = windows[0]?.startDate;
    return rows
      .filter((row) => row.claim)
      .slice(0, 3)
      .map((row) => ({ query: `${row.entity} changelog`, startDate, kind: "general" as const }));
  }
  if (routed.intent === "fresh") return [{ query: message.slice(0, 200) }];
  return rows
    .filter((row) => row.verdict === "unverifiable" || row.verdict === "gone")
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
