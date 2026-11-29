import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Clock } from "../core/time/clock";
import { readUsage, recordUsage, utcDay } from "../llm/usage";
import { domainOf, rankHits, type SearchHit } from "./rank";

export const SEARCH_DAILY_CREDITS = 250;
const GENERAL_TTL_MS = 6 * 60 * 60 * 1000;
const FAST_TTL_MS = 30 * 60 * 1000;
const LIVE_TTL_MS = 60 * 1000;
const TAVILY_URL = "https://api.tavily.com/search";

export type SearchKind = "general" | "price" | "live";

export type SearchQuery = {
  query: string;
  kind?: SearchKind;
  startDate?: string;
  /** news asks the provider for recent news sources. */
  topic?: "general" | "news";
};

export type SearchResult =
  | { ok: true; hits: SearchHit[]; cached: boolean; creditsUsed: number }
  | { ok: false; reason: "credits" | "http" | "invalid" | "missing_key"; creditsUsed: number };

const hitSchema = z.object({
  title: z.string().optional().default(""),
  url: z.string().url(),
  content: z.string().optional().default(""),
});

const responseSchema = z.object({
  results: z.array(z.unknown()).optional().default([]),
});

export type SearchClient = {
  search(query: SearchQuery): Promise<SearchResult>;
};

export function createTavilyClient(options: {
  apiKey: string;
  db: DatabaseSync;
  clock: Clock;
  fetchImpl?: typeof fetch;
  endpoint?: string;
  dailyCredits?: number;
}): SearchClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = options.endpoint ?? TAVILY_URL;
  const inflight = new Map<string, Promise<SearchResult>>();
  const gate = { tail: Promise.resolve() };

  return {
    search(query) {
      const key = cacheKey(query, options.clock.now());
      const existing = inflight.get(key);
      if (existing) return existing;
      const pending = runSearch(query, key, options, fetchImpl, endpoint, () => reserveCredit(gate, options, options.dailyCredits ?? SEARCH_DAILY_CREDITS)).finally(
        () => {
          inflight.delete(key);
        },
      );
      inflight.set(key, pending);
      return pending;
    },
  };
}

function reserveCredit(
  gate: { tail: Promise<void> },
  options: { db: DatabaseSync; clock: Clock },
  dailyCredits: number,
): Promise<{ ok: true; spent: number } | { ok: false; creditsUsed: number }> {
  const run = gate.tail.then(() => {
    const creditsUsed = readUsage(options.db, "tavily", "basic", utcDay(options.clock.now())).requests;
    if (creditsUsed >= dailyCredits) return { ok: false as const, creditsUsed };
    recordUsage(options.db, {
      provider: "tavily",
      model: "basic",
      day: utcDay(options.clock.now()),
      requests: 1,
      tokensIn: 0,
      tokensOut: 0,
    });
    return { ok: true as const, spent: creditsUsed + 1 };
  });
  gate.tail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Fresh turns spend at most 3 searches. A shortlist recheck spends at most 6. */
export async function searchMany(
  client: SearchClient,
  queries: SearchQuery[],
  mode: "fresh" | "recheck",
): Promise<SearchResult[]> {
  const cap = mode === "fresh" ? 3 : 6;
  return Promise.all(queries.slice(0, cap).map((query) => client.search(query)));
}

async function runSearch(
  query: SearchQuery,
  key: string,
  options: { apiKey: string; db: DatabaseSync; clock: Clock },
  fetchImpl: typeof fetch,
  endpoint: string,
  reserve: () => Promise<{ ok: true; spent: number } | { ok: false; creditsUsed: number }>,
): Promise<SearchResult> {
  const creditsUsed = readUsage(options.db, "tavily", "basic", utcDay(options.clock.now())).requests;
  const cached = readCache(options.db, key, options.clock.now().getTime(), query.kind ?? "general");
  if (cached) return { ok: true, hits: cached, cached: true, creditsUsed };
  if (options.apiKey.length === 0) return { ok: false, reason: "missing_key", creditsUsed };
  const reserved = await reserve();
  if (!reserved.ok) return { ok: false, reason: "credits", creditsUsed: reserved.creditsUsed };
  const spent = reserved.spent;

  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(requestBody(query)),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { ok: false, reason: "http", creditsUsed: spent };
  }
  if (!response.ok) return { ok: false, reason: "http", creditsUsed: spent };
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, reason: "invalid", creditsUsed: spent };
  }
  const parsed = responseSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, reason: "invalid", creditsUsed: spent };
  const hits = rankHits(
    parsed.data.results.flatMap((item) => {
      const hit = hitSchema.safeParse(item);
      if (!hit.success) return [];
      return [{ url: hit.data.url, title: hit.data.title, snippet: hit.data.content, domain: domainOf(hit.data.url) }];
    }),
  );
  writeCache(options.db, key, options.clock.now().toISOString(), hits);
  return { ok: true, hits, cached: false, creditsUsed: spent };
}

function requestBody(query: SearchQuery): Record<string, unknown> {
  const body: Record<string, unknown> = {
    query: query.query,
    search_depth: "basic",
    topic: query.topic ?? "general",
    max_results: 8,
    include_answer: false,
    include_raw_content: false,
  };
  if (query.startDate) body.start_date = query.startDate;
  return body;
}

function cacheKey(query: SearchQuery, now: Date): string {
  const kind = query.kind ?? "general";
  const ttl = ttlMs(kind);
  const bucket = Math.floor(now.getTime() / ttl);
  const normalized = query.query.toLowerCase().replace(/\s+/g, " ").trim();
  return createHash("sha256")
    .update(`${kind}|${bucket}|${normalized}|${query.startDate ?? ""}|${query.topic ?? ""}`)
    .digest("hex");
}

function readCache(db: DatabaseSync, key: string, now: number, kind: SearchKind): SearchHit[] | null {
  const row = db.prepare("SELECT ts, payload FROM search_cache WHERE key = ?").get(key) as
    | { ts: string; payload: string }
    | undefined;
  if (!row) return null;
  const age = now - Date.parse(row.ts);
  const ttl = ttlMs(kind);
  if (!Number.isFinite(age) || age > ttl) return null;
  try {
    const payload = JSON.parse(row.payload) as SearchHit[];
    return Array.isArray(payload) ? payload : null;
  } catch {
    return null;
  }
}

function ttlMs(kind: SearchKind): number {
  if (kind === "live") return LIVE_TTL_MS;
  if (kind === "general") return GENERAL_TTL_MS;
  return FAST_TTL_MS;
}

function writeCache(db: DatabaseSync, key: string, ts: string, hits: SearchHit[]): void {
  db.prepare(
    `INSERT INTO search_cache (key, ts, payload) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET ts = excluded.ts, payload = excluded.payload`,
  ).run(key, ts, JSON.stringify(hits));
}
