import type { DatabaseSync } from "node:sqlite";
import { filterQuery } from "../airlock/filter";
import { isFirstParty } from "../freshness/party";
import { probeClaim, type ProbeTarget } from "../freshness/probe";
import { insertRecordedClaim, persistProbe } from "../freshness/store";
import { classifyVolatility, VOLATILITY, WINDOWS, type Volatility } from "../freshness/volatility";
import { freshnessDecision } from "../freshness/zone";
import { locateEvidence } from "../freshness/region";
import {
  claimsInRange,
  latestClaims,
  listThreadTurns,
  nearestUserTurns,
  pastUserText,
  turnsInRange,
  type ListedClaim,
  type ListedTurn,
} from "../ledger/list";
import { insertTurn } from "../ledger/recall";
import { readEvidence } from "../reader/read";
import { speak, templateSummary, type SpeakerRow } from "../speaker/speak";
import type { Clock } from "../time/clock";
import { resolveTimePhrase, type TimeWindow } from "../time/resolve";
import type { FetchDeps } from "../../search/fetch";
import { fetchPage } from "../../search/fetch";
import { searchMany, type SearchClient, type SearchQuery } from "../../search/tavily";
import type { ChatMessage } from "../../llm/types";
import type { CardRow, CortexEvent } from "../../shared/events";
import { heuristicIntent, parseMath, routerSchema, type RoutedIntent } from "../router/intent";
import { verdictForNewSince } from "../freshness/verdict";

const BUSY = "Model busy, showing verified facts only";
const NO_SOURCE = "I recorded this answer but can't prove which page it came from.";

export type TurnInput = {
  message: string;
  threadId: string;
  timeZone: string;
};

export type TurnDeps = {
  db: DatabaseSync;
  clock: Clock;
  search: SearchClient;
  fetchDeps?: FetchDeps;
  complete: (
    role: "router" | "reader" | "speaker",
    messages: ChatMessage[],
  ) => Promise<{ ok: true; text: string } | { ok: false }>;
};

type WorkingRow = CardRow & {
  claim?: ListedClaim;
  probe?: boolean;
  pendingClaim?: PendingClaim;
};

type PendingClaim = {
  entity: string;
  attribute: string;
  value: string;
  quote: string;
  url: string;
  domain: string;
  volatility: Volatility;
  hash: string;
  firstParty: boolean;
};

export async function* handleTurn(input: TurnInput, deps: TurnDeps): AsyncGenerator<CortexEvent> {
  const message = input.message.trim();
  if (!message) {
    yield { event: "error", message: "Message is empty." };
    return;
  }
  const now = deps.clock.now();
  yield { event: "status", text: "Checking the ledger" };

  const windows = resolveTimePhrase(message, deps.clock, input.timeZone);
  for (const window of windows) {
    yield { event: "time_reading", phrase: window.phrase, reading: window.reading };
  }

  const routed = await route(message, deps);
  yield { event: "intent", intent: routed.intent, confidence: routed.confidence };

  if (routed.intent === "chat" || routed.intent === "meta") {
    yield* chatTurn(input, deps, routed.intent, now);
    return;
  }

  const stored = loadStored(deps.db, input.threadId, routed.intent, windows);
  let rows = stored.claims.map((claim) => toRow(claim, message, now, input.timeZone));
  if (/what did i ask|i asked/i.test(message)) {
    rows = [...questionRows(stored.turns), ...rows];
  }
  markConflicts(rows);
  yield { event: "card", rows: rows.map(publicRow) };

  const probed = rows.filter((row) => row.probe && row.claim);
  if (probed.length > 0) {
    yield { event: "status", text: "Checking the stored pages" };
    const results = await Promise.all(
      probed.map(async (row) => {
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
    yield { event: "card_patch", rows: results.map(publicRow) };
  }

  const research = await researchGaps(input, deps, routed, rows, windows);
  for (const event of research.events) yield event;
  rows = [...rows, ...research.rows];
  if (research.rows.length > 0) yield { event: "card_patch", rows: research.rows.map(publicRow) };

  const narrative = await narrate(input, deps, rows, research.notes, stored.turns.length === 0 && rows.length === 0, windows);
  for (const event of narrative.events) yield event;

  insertTurn(deps.db, {
    threadId: input.threadId,
    role: "user",
    text: message,
    at: now,
    timeZone: input.timeZone,
    intent: routed.intent,
    seeded: false,
  });
  const assistantId = insertTurn(deps.db, {
    threadId: input.threadId,
    role: "assistant",
    text: narrative.text,
    at: deps.clock.now(),
    timeZone: input.timeZone,
    intent: routed.intent,
    seeded: false,
  });
  for (const row of rows) {
    if (!row.pendingClaim) continue;
    const pending = row.pendingClaim;
    const classified = WINDOWS[pending.volatility];
    insertRecordedClaim(deps.db, {
      turnId: assistantId,
      entity: pending.entity,
      attribute: pending.attribute,
      value: pending.value,
      quote: pending.quote,
      sourceUrl: pending.url,
      sourceDomain: pending.domain,
      firstParty: pending.firstParty,
      observedAt: deps.clock.now(),
      volatility: pending.volatility,
      trustS: classified.trustS,
      shelfS: classified.shelfS,
      evidenceHash: pending.hash,
      evidenceNorm: pending.quote,
    });
  }
  yield { event: "done", text: narrative.text };
}

async function route(message: string, deps: TurnDeps): Promise<RoutedIntent> {
  const heuristic = heuristicIntent(message);
  if (heuristic.confidence >= 0.8) return heuristic;
  const result = await deps.complete("router", [
    {
      role: "system",
      content: "Pick an intent. Return JSON only. queries has at most 3 search strings.",
    },
    { role: "user", content: message },
  ]);
  if (!result.ok) return { ...heuristic, intent: heuristic.intent === "fresh" ? "fresh" : heuristic.intent };
  try {
    const parsed = routerSchema.parse(JSON.parse(result.text));
    return { intent: parsed.intent, confidence: 0.8, queries: parsed.queries };
  } catch {
    return heuristic;
  }
}

function loadStored(
  db: DatabaseSync,
  threadId: string,
  intent: RoutedIntent["intent"],
  windows: TimeWindow[],
): { claims: ListedClaim[]; turns: ListedTurn[] } {
  if (intent === "followup" || windows.length === 0) {
    return { claims: latestClaims(db, threadId), turns: listThreadTurns(db, threadId).slice(-6) };
  }
  const claims = windows.flatMap((window) => claimsInRange(db, threadId, window.startDate, window.endDate));
  const turns = windows.flatMap((window) => turnsInRange(db, threadId, window.startDate, window.endDate));
  return { claims: uniqueClaims(claims), turns };
}

async function researchGaps(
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

  const hits = searched.flatMap((result) => (result.ok ? result.hits : []));
  if (hits.length === 0 && /\bshipped\b/i.test(input.message)) {
    notes.push("No recorded launch since the stored answer.");
  }
  const created: WorkingRow[] = [];
  let readerFailed = false;
  for (const hit of hits.slice(0, 3)) {
    const page = await fetchPage(hit.url, deps.fetchDeps);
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
      if (/\bshipped\b/i.test(input.message) && tier === "other") {
        const skipped = verdictForNewSince({ quote: claim.quote, url: hit.url, asOf: deps.clock.now().toISOString(), tier });
        notes.push(skipped.verdict === "unverifiable" ? `per ${hit.domain}, not confirmed` : "");
        continue;
      }
      created.push({
        id: `n${created.length + 1}`,
        entity: claim.entity,
        attribute: claim.attribute,
        value: claim.value,
        quote: claim.quote,
        sourceUrl: hit.url,
        zone: "green",
        asOf: null,
        verdict: tier === "other" ? "unverifiable" : "new_since",
        seeded: false,
        kind: claim.value === claim.quote ? "statement" : "figure",
        residualRisk: false,
        note: tier === "other" ? `per ${hit.domain}` : "lower confidence than a probe",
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

async function narrate(
  input: TurnInput,
  deps: TurnDeps,
  rows: WorkingRow[],
  notes: string[],
  empty: boolean,
  windows: TimeWindow[],
): Promise<{ text: string; events: CortexEvent[] }> {
  const events: CortexEvent[] = [];
  const factual = rows.filter((row) => row.verdict === "served" || row.verdict === "confirmed_live" || row.verdict === "changed" || row.verdict === "new_since" || row.id.startsWith("t"));
  const speakerRows: SpeakerRow[] = factual.map((row, index) => ({
    id: `r${index + 1}`,
    entity: row.entity,
    attribute: row.attribute,
    value: row.value,
    quote: row.quote ?? "",
    sourceUrl: row.sourceUrl ?? "",
  }));
  const prefix: string[] = [];
  if (rows.some((row) => row.seeded)) prefix.push("Demo history.");
  if (empty) {
    const looked = windows.map((window) => window.reading).join(" ");
    const nearest = windows[0] ? nearestUserTurns(deps.db, input.threadId, windows[0].startDate) : [];
    const nearestText = nearest.length > 0 ? ` Nearest: ${nearest.map((turn) => turn.localDate).join(", ")}.` : "";
    const text = `${looked || "I looked through the ledger."} I don't have a record for that day.${nearestText} I can look it up fresh.`;
    events.push({ event: "token", text });
    return { text, events };
  }
  const spoken = await speak({
    userMessage: input.message,
    now: deps.clock.now().toISOString(),
    timeZone: input.timeZone,
    rows: speakerRows,
    notes: [...notes, "Do not say a claim is confirmed unless its verdict is confirmed_live."],
    complete: (messages) => deps.complete("speaker", messages),
  });
  if (spoken.degraded) events.push({ event: "degraded", reason: BUSY });
  const text = [prefix.join(" "), spoken.text, notes.join(" ")].filter((part) => part.trim().length > 0).join(" ");
  events.push({ event: "token", text });
  const sources = factual
    .filter((row) => row.sourceUrl)
    .map((row, index) => ({ id: `r${index + 1}`, url: row.sourceUrl ?? "", seeded: row.seeded }));
  if (sources.length > 0) events.push({ event: "sources", sources });
  const unproven = rows.some((row) => row.claim && (!row.sourceUrl || !row.quote));
  return { text: unproven ? `${text} ${NO_SOURCE}` : text, events };
}

async function* chatTurn(input: TurnInput, deps: TurnDeps, intent: "chat" | "meta", now: Date): AsyncGenerator<CortexEvent> {
  const math = parseMath(input.message);
  const rows: CardRow[] = math == null
    ? []
    : [{
      id: "r1",
      entity: "calculation",
      attribute: "result",
      value: String(math),
      quote: null,
      sourceUrl: null,
      zone: null,
      asOf: null,
      verdict: "served",
      seeded: false,
      kind: "figure",
      residualRisk: false,
      note: "computed, not from the web",
    }];
  yield { event: "card", rows };
  const spoken = await speak({
    userMessage: input.message,
    now: now.toISOString(),
    timeZone: input.timeZone,
    rows: rows.map((row) => ({
      id: row.id,
      entity: row.entity,
      attribute: row.attribute,
      value: row.value,
      quote: "",
      sourceUrl: "",
    })),
    notes: ["No web evidence. Do not invent a source."],
    complete: (messages) => deps.complete("speaker", messages),
  });
  const fallback = intent === "meta"
    ? "Cortex keeps claims with a shelf life. I confirm a claim only after checking its page on this turn."
    : math != null
      ? templateSummary(rows.map((row) => ({
        id: row.id,
        entity: row.entity,
        attribute: row.attribute,
        value: row.value,
        quote: "",
        sourceUrl: "",
      })))
      : "I can answer that without searching the web.";
  const text = spoken.degraded ? fallback : spoken.text;
  if (spoken.degraded) yield { event: "degraded", reason: BUSY };
  yield { event: "token", text };
  insertTurn(deps.db, {
    threadId: input.threadId,
    role: "user",
    text: input.message,
    at: now,
    timeZone: input.timeZone,
    intent,
    seeded: false,
  });
  insertTurn(deps.db, {
    threadId: input.threadId,
    role: "assistant",
    text,
    at: deps.clock.now(),
    timeZone: input.timeZone,
    intent,
    seeded: false,
  });
  yield { event: "done", text };
}

function toRow(claim: ListedClaim, message: string, now: Date, timeZone: string): WorkingRow {
  const volatility = isVolatility(claim.volatility) ? claim.volatility : "release";
  const decision = freshnessDecision({
    volatility,
    observedAt: new Date(claim.observedAt),
    now,
    userText: message,
    timeZone,
  });
  const missingSource = !claim.sourceUrl || !claim.quote;
  return {
    id: `c${claim.id}`,
    entity: claim.entity,
    attribute: claim.attribute,
    value: claim.value,
    quote: claim.quote,
    sourceUrl: claim.sourceUrl,
    zone: decision.zone,
    asOf: decision.asOf,
    verdict: decision.action === "serve" ? "served" : null,
    seeded: claim.seeded,
    kind: claim.value === claim.quote ? "statement" : "figure",
    residualRisk: decision.residualRisk,
    note: [claim.seeded ? "Demo history" : "", missingSource ? NO_SOURCE : ""].filter(Boolean).join(" ") || undefined,
    claim,
    probe: decision.action !== "serve" && Boolean(claim.sourceUrl && claim.quote),
  };
}

function questionRows(turns: ListedTurn[]): WorkingRow[] {
  return turns.filter((turn) => turn.role === "user").map((turn) => ({
    id: `t${turn.id}`,
    entity: "you asked",
    attribute: "question",
    value: turn.text,
    quote: null,
    sourceUrl: null,
    zone: null,
    asOf: null,
    verdict: "served",
    seeded: turn.seeded,
    kind: "statement" as const,
    residualRisk: false,
    note: turn.seeded ? "Demo history" : undefined,
  }));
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

function markConflicts(rows: WorkingRow[]): void {
  const groups = new Map<string, WorkingRow[]>();
  for (const row of rows) {
    const key = `${row.entity.toLowerCase()}|${row.attribute.toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  for (const group of groups.values()) {
    const values = new Set(group.map((row) => row.value));
    if (values.size > 1) {
      for (const row of group) row.note = [row.note, "conflict"].filter(Boolean).join(" ");
    }
  }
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

function publicRow(row: WorkingRow): CardRow {
  return {
    id: row.id,
    entity: row.entity,
    attribute: row.attribute,
    value: row.value,
    quote: row.quote,
    sourceUrl: row.sourceUrl,
    zone: row.zone,
    asOf: row.asOf,
    verdict: row.verdict,
    seeded: row.seeded,
    kind: row.kind,
    residualRisk: row.residualRisk,
    note: row.note,
  };
}

function uniqueClaims(claims: ListedClaim[]): ListedClaim[] {
  const seen = new Set<number>();
  return claims.filter((claim) => {
    if (seen.has(claim.id)) return false;
    seen.add(claim.id);
    return true;
  });
}

function isVolatility(value: string): value is Volatility {
  return VOLATILITY.includes(value as Volatility);
}

