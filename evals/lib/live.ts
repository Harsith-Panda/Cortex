import type { DatabaseSync } from "node:sqlite";
import { handleTurn, type TurnDeps, type TurnInput } from "../../src/core/orchestrator/turn";
import { READER_JSON_SCHEMA, readerEnvelopeSchema } from "../../src/core/reader/schema";
import { ROUTER_JSON_SCHEMA, routerSchema } from "../../src/core/router/intent";
import { Limiter } from "../../src/llm/limiter";
import { runRole } from "../../src/llm/roles";
import { fetchTransport } from "../../src/llm/transport";
import type { Transport } from "../../src/llm/types";
import { createExaClient } from "../../src/search/exa";
import { withFallback } from "../../src/search/fallback";
import { createTavilyClient, type SearchClient } from "../../src/search/tavily";
import type { Clock } from "../../src/core/time/clock";
import type { Env } from "../../src/server/env";
import type { CortexEvent } from "../../src/shared/events";
import { cardRows, doneText, workLog } from "./turn";

/** Live helpers: real providers, real clock, redacted evidence. Nothing here is replayed. */

export type TurnTimings = {
  /** First card/card_patch event, or null when the turn emitted no card. */
  cardMs: number | null;
  /** First token event, or null when the answer never streamed. */
  firstTokenMs: number | null;
  totalMs: number;
};

export type TurnRecord = {
  prompt: string;
  events: CortexEvent[];
  answer: string;
  timings: TurnTimings;
};

export type LiveRuntime = {
  env: Env;
  clock: Clock;
  db: DatabaseSync;
  search: SearchClient;
  complete: TurnDeps["complete"];
  counter: { calls: number; queries: string[]; llmCalls: number; llmFailures: number };
};

export type LiveCaseResult = {
  records: TurnRecord[];
  queries: string[];
};

export function liveSecrets(env: Env): string[] {
  return [env.GROQ_API_KEY, env.TAVILY_API_KEY, env.GEMINI_API_KEY, env.EXA_API_KEY].filter(
    (value): value is string => value.length > 0,
  );
}

/** Exact key replacement. Applied to every string before it reaches a result file. */
export function redactSecrets(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length > 0) out = out.split(secret).join("[redacted]");
  }
  return out;
}

export function requireLiveKeys(env: Env): string | null {
  if (env.GROQ_API_KEY.length === 0) return "GROQ_API_KEY is empty. Copy .env.example to .env and add a free Groq key.";
  if (env.TAVILY_API_KEY.length === 0) return "TAVILY_API_KEY is empty. Copy .env.example to .env and add a free Tavily key.";
  return null;
}

/** Optional seams for offline wiring tests. Production eval passes none, so endpoints are the real ones. */
export type LiveInjection = {
  transport?: Transport;
  searchFetchImpl?: typeof fetch;
  searchEndpoint?: string;
  endpoints?: { groq: string; gemini: string };
};

export function createLiveRuntime(env: Env, db: DatabaseSync, clock: Clock, inject: LiveInjection = {}): LiveRuntime {
  const limiter = new Limiter();
  const primary = createTavilyClient({
    apiKey: env.TAVILY_API_KEY,
    db,
    clock,
    dailyCredits: env.SEARCH_DAILY_CREDITS,
    fetchImpl: inject.searchFetchImpl,
    endpoint: inject.searchEndpoint,
  });
  const secondary = env.EXA_API_KEY.length > 0
    ? createExaClient({ apiKey: env.EXA_API_KEY, fetchImpl: inject.searchFetchImpl })
    : null;
  const baseSearch = withFallback(primary, secondary);
  const counter = { calls: 0, queries: [] as string[], llmCalls: 0, llmFailures: 0 };
  const search: SearchClient = {
    async search(query) {
      counter.calls += 1;
      counter.queries.push(query.query);
      return baseSearch.search(query);
    },
  };
  const transport = inject.transport ?? fetchTransport();
  const complete: TurnDeps["complete"] = async (role, messages) => {
    counter.llmCalls += 1;
    const result = await runRole({
      role,
      env,
      allowGemini: false,
      messages,
      transport,
      limiter,
      clock,
      db,
      schema: role === "router" ? routerSchema : role === "reader" ? readerEnvelopeSchema : undefined,
      jsonSchema: role === "router" ? ROUTER_JSON_SCHEMA : role === "reader" ? READER_JSON_SCHEMA : undefined,
      ...(inject.endpoints ? { endpoints: inject.endpoints } : {}),
    });
    if (!result.ok || result.degraded) {
      counter.llmFailures += 1;
      return { ok: false };
    }
    return { ok: true, text: result.text };
  };
  return { env, clock, db, search, complete, counter };
}

/** Runs one live turn and timestamps the events as they arrive, not after the fact. */
export async function runLiveTurn(runtime: LiveRuntime, input: TurnInput): Promise<TurnRecord> {
  const started = Date.now();
  const events: CortexEvent[] = [];
  let cardMs: number | null = null;
  let firstTokenMs: number | null = null;
  for await (const event of handleTurn(input, {
    db: runtime.db,
    clock: runtime.clock,
    search: runtime.search,
    complete: runtime.complete,
  })) {
    const at = Date.now() - started;
    events.push(event);
    if ((event.event === "card" || event.event === "card_patch") && cardMs === null) cardMs = at;
    if (event.event === "token" && firstTokenMs === null) firstTokenMs = at;
  }
  return {
    prompt: input.message,
    events,
    answer: doneText(events),
    timings: { cardMs, firstTokenMs, totalMs: Date.now() - started },
  };
}

/** Redacted, bounded evidence — enough for a reviewer to audit a turn without shipping page bodies. */
export function summarizeTurn(record: TurnRecord, secrets: string[]): Record<string, unknown> {
  const log = workLog(record.events);
  const sources = record.events.flatMap((event) => (event.event === "sources" ? event.sources : []));
  const cards = cardRows(record.events);
  return {
    prompt: redactSecrets(record.prompt, secrets),
    answer: redactSecrets(record.answer, secrets).slice(0, 1600),
    timings: record.timings,
    intents: record.events.flatMap((event) => (event.event === "intent" ? [{ intent: event.intent, confidence: event.confidence }] : [])),
    timeReadings: record.events.flatMap((event) => (event.event === "time_reading" ? [{ phrase: event.phrase, reading: event.reading }] : [])),
    cards: cards.map((row) => ({
      entity: row.entity,
      attribute: row.attribute,
      value: row.value,
      zone: row.zone,
      verdict: row.verdict,
      party: row.party,
      hash: row.hash,
      verdictAt: row.verdictAt,
    })),
    sources: sources.map((source) => ({
      n: source.n,
      url: redactSecrets(source.url, secrets),
      domain: source.domain,
      kind: source.kind,
      checkedAt: source.checkedAt,
      party: source.party,
      quote: redactSecrets(source.quote ?? "", secrets).slice(0, 240),
    })),
    workLog: log
      ? {
          queries: log.queries.map((query) => redactSecrets(query, secrets)),
          resultsRead: log.resultsRead,
          fetched: log.fetched.map((item) => redactSecrets(item.url, secrets)),
          probes: log.probes,
          dropped: log.dropped,
          cacheHits: log.cacheHits,
          stages: log.stages,
          elapsedMs: log.elapsedMs,
          memory: log.memory,
        }
      : null,
    degraded: record.events.flatMap((event) => (event.event === "degraded" ? [event.reason] : [])),
    airlock: record.events.flatMap((event) => (event.event === "airlock" ? [{ removed: event.removed, query: event.query }] : [])),
    noRecord: record.events.flatMap((event) => (event.event === "no_record" ? [{ for: event.for, looked: event.looked }] : [])),
  };
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1]! + sorted[mid]!) / 2) : sorted[mid]!;
}

/** Strip code-written prefixes so number checks read only what the model could have invented. */
export function modelWords(answer: string): string {
  return answer
    .split("\n")
    .filter((line) => !/^(As of|Earlier answer|You asked|A name or figure|Nothing in this answer|This replaces)/i.test(line.trim()))
    .join("\n");
}

export function numbersIn(text: string): string[] {
  return (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map((value) => value.replace(/,/g, ""));
}
