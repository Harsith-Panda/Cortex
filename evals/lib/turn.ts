import { openLedger } from "../../src/core/ledger/db";
import { handleTurn } from "../../src/core/orchestrator/turn";
import type { Clock } from "../../src/core/time/clock";
import type { FetchDeps } from "../../src/search/fetch";
import type { SearchClient, SearchResult } from "../../src/search/tavily";
import type { CortexEvent } from "../../src/shared/events";

const ZONE = "Asia/Kolkata";

export type ScriptedSearch = SearchClient & {
  calls: number;
  queries: string[];
  setHits(hits: Array<{ url: string; domain: string; snippet: string; title?: string }>): void;
  fail?: "credits" | "http" | "missing_key" | "invalid";
};

export function scriptedSearch(
  hits: Array<{ url: string; domain: string; snippet: string; title?: string }> = [],
): ScriptedSearch {
  const state = {
    calls: 0,
    queries: [] as string[],
    hits,
    fail: undefined as ScriptedSearch["fail"],
  };
  return {
    get calls() {
      return state.calls;
    },
    get queries() {
      return state.queries;
    },
    setHits(next) {
      state.hits = next;
    },
    get fail() {
      return state.fail;
    },
    set fail(value) {
      state.fail = value;
    },
    async search(query: { query: string }): Promise<SearchResult> {
      state.calls += 1;
      state.queries.push(query.query);
      if (state.fail) return { ok: false, reason: state.fail, creditsUsed: 0 };
      return {
        ok: true,
        cached: false,
        creditsUsed: 1,
        hits: state.hits.map((hit) => ({
          url: hit.url,
          title: hit.title ?? hit.domain,
          snippet: hit.snippet,
          domain: hit.domain,
        })),
      };
    },
  };
}

export function speakerEcho(fallback = "Based on the passages [1]."): TurnComplete {
  return async (role, messages = []) => {
    if (role !== "speaker") return { ok: false };
    const blob = messages.map((message) => message.content).join("\n");
    const line = blob.match(/\[1\]\s+([^\n]+)/)?.[1]?.trim();
    return { ok: true, text: line ? `${line} [1]` : fallback };
  };
}

export type TurnComplete = (
  role: "router" | "reader" | "speaker",
  messages?: Array<{ role?: string; content: string }>,
) => Promise<{ ok: true; text: string } | { ok: false }>;

export function failingLlm(): TurnComplete {
  return async () => ({ ok: false });
}

export function blockedFetch(seen: string[] = []): FetchDeps {
  return {
    lookupHost: async () => ["1.1.1.1"],
    fetchImpl: async (input) => {
      seen.push(String(input));
      return new Response("blocked", { status: 403, headers: { "content-type": "text/html" } });
    },
  };
}

export function pagesFetch(pages: Record<string, string>, seen: string[] = []): FetchDeps {
  return {
    lookupHost: async (host) => {
      if (host === "127.0.0.1" || host === "localhost") return ["127.0.0.1"];
      return ["1.1.1.1"];
    },
    allowLoopback: true,
    fetchImpl: async (input, init) => {
      const url = String(input);
      seen.push(url);
      const body = pages[url] ?? pages[url.replace(/\/$/, "")];
      if (!body) return new Response("missing", { status: 404, headers: { "content-type": "text/plain" } });
      const headers = init?.headers as Record<string, string> | undefined;
      if (headers?.["if-none-match"] && body.includes("etag-stable")) {
        return new Response(null, { status: 304, headers: { etag: '"stable"' } });
      }
      return new Response(body, { status: 200, headers: { "content-type": "text/html", etag: '"v1"' } });
    },
  };
}

export function mutableClock(iso: string): Clock & { advance: (ms: number) => void; set: (iso: string) => void } {
  let time = Date.parse(iso);
  return {
    now: () => new Date(time),
    advance(ms) {
      time += ms;
    },
    set(next) {
      time = Date.parse(next);
    },
  };
}

export async function runTurn(input: {
  message: string;
  threadId?: string;
  clock?: Clock;
  search: SearchClient;
  fetchDeps?: FetchDeps;
  complete?: TurnComplete;
}): Promise<CortexEvent[]> {
  const db = openLedger(":memory:");
  const clock = input.clock ?? { now: () => new Date("2026-11-28T12:00:00.000Z") };
  const events: CortexEvent[] = [];
  try {
    for await (const event of handleTurn(
      { message: input.message, threadId: input.threadId ?? "eval", timeZone: ZONE },
      {
        db,
        clock,
        search: input.search,
        fetchDeps: input.fetchDeps ?? blockedFetch(),
        complete: (input.complete ?? speakerEcho()) as never,
      },
    )) {
      events.push(event);
    }
  } finally {
    db.close();
  }
  return events;
}

/** Shared in-memory DB across turns in one case. */
export async function runThread(options: {
  clock: Clock;
  search: SearchClient;
  fetchDeps?: FetchDeps;
  complete?: TurnComplete;
  threadId?: string;
  turns: string[];
}): Promise<{ events: CortexEvent[][]; db: ReturnType<typeof openLedger> }> {
  const db = openLedger(":memory:");
  const events: CortexEvent[][] = [];
  try {
    for (const message of options.turns) {
      const batch: CortexEvent[] = [];
      for await (const event of handleTurn(
        { message, threadId: options.threadId ?? "eval", timeZone: ZONE },
        {
          db,
          clock: options.clock,
          search: options.search,
          fetchDeps: options.fetchDeps ?? blockedFetch(),
          complete: (options.complete ?? speakerEcho()) as never,
        },
      )) {
        batch.push(event);
      }
      events.push(batch);
    }
    return { events, db };
  } catch (error) {
    db.close();
    throw error;
  }
}

export function doneText(events: CortexEvent[]): string {
  const done = events.find((event) => event.event === "done");
  return done && done.event === "done" ? done.text : "";
}

export function workLog(events: CortexEvent[]) {
  const log = events.find((event) => event.event === "work_log");
  return log && log.event === "work_log" ? log : null;
}

export function cardRows(events: CortexEvent[]) {
  const card = [...events].reverse().find((event) => event.event === "card" || event.event === "card_patch");
  if (!card) return [];
  if (card.event === "card" || card.event === "card_patch") return card.rows;
  return [];
}

export function airlockEvents(events: CortexEvent[]) {
  return events.filter((event) => event.event === "airlock");
}
