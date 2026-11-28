import { afterEach, describe, expect, it } from "vitest";
import { openLedger } from "../src/core/ledger/db";
import { insertTurn } from "../src/core/ledger/recall";
import { insertRecordedClaim } from "../src/core/freshness/store";
import { WINDOWS } from "../src/core/freshness/volatility";
import { handleTurn } from "../src/core/orchestrator/turn";
import { estimateTokens } from "../src/llm/budgets";
import type { Clock } from "../src/core/time/clock";
import type { FetchDeps } from "../src/search/fetch";
import type { SearchClient, SearchResult } from "../src/search/tavily";
import { seedDemo } from "../src/server/demo";
import type { CortexEvent } from "../src/shared/events";

const ZONE = "Asia/Kolkata";
const START = "2026-11-28T00:15:00.000Z";
const databases: Array<{ close: () => void }> = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const AQI_SNIPPET = "Delhi's AQI is 312, which is Very Poor.";
const AQI_LATER = "Delhi's AQI is 280, which is Poor.";

describe("replay cases 22-32", () => {
  it("22 answers AQI from the snippet with a citation, and ignores seeded memory", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    seedDemo(db, clockAt(START), ZONE);
    const search = scripted([{ url: "https://www.iqair.com/india/delhi", domain: "iqair.com", snippet: AQI_SNIPPET }]);
    const fetches: string[] = [];
    const roles: string[] = [];
    const events = await run(db, "AQI of Delhi", search, failingFetch(fetches), echoSpeaker(roles));
    expect(search.calls).toBeGreaterThanOrEqual(1);
    expect(rowsOf(events)).toEqual([]);
    const done = doneText(events);
    expect(done).toContain("312");
    expect(done).toContain("[1]");
    expect(done).toMatch(/as of/i);
    expect(done).not.toContain("HubSpot");
    const sources = events.find((event) => event.event === "sources");
    expect(sources && sources.event === "sources" && sources.sources).toMatchObject([
      { n: 1, domain: "iqair.com", kind: "snippet", cited: true },
    ]);
    expect(roles).toEqual(["speaker"]);
    expect(events.some((event) => event.event === "degraded")).toBe(false);
    expect(events.some((event) => event.event === "work_log")).toBe(true);
  });

  it("23 repeats an AQI question: new answer, and what changed since the earlier one", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const clock = mutableClock(START);
    const search = scripted([{ url: "https://www.iqair.com/india/delhi", domain: "iqair.com", snippet: AQI_SNIPPET }]);
    await run(db, "AQI of Delhi", search, failingFetch(), echoSpeaker(), "aqi", clock);
    clock.advance(2 * 60 * 60 * 1000);
    search.pages[0] = { url: "https://www.iqair.com/india/delhi", domain: "iqair.com", snippet: AQI_LATER };
    const again = await run(db, "AQI of Delhi", search, failingFetch(), echoSpeaker(), "aqi-2", clock);
    const done = doneText(again);
    expect(done).toContain("280");
    expect(done).toContain("You asked this before");
    expect(done).toMatch(/name or figure differs/i);
    expect(done).toContain("Then: 312");
    const log = again.find((event) => event.event === "work_log");
    expect(log && log.event === "work_log" && log.memoryNote).toContain("You asked this before");
  });

  it("24 recalls Tamil Nadu across threads and leaves the CRM rows out", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const asked = insertTurn(db, {
      threadId: "chat-a",
      role: "user",
      text: "Who is the current CM of Tamil Nadu?",
      at: new Date(START),
      timeZone: ZONE,
      intent: "fresh",
      seeded: false,
    });
    insertRecordedClaim(db, {
      turnId: asked,
      entity: "Tamil Nadu",
      attribute: "chief minister",
      value: "M.K. Stalin",
      quote: "M.K. Stalin is the Chief Minister of Tamil Nadu.",
      sourceUrl: null,
      sourceDomain: null,
      firstParty: false,
      observedAt: new Date(START),
      volatility: "stable",
      trustS: WINDOWS.stable.trustS,
      shelfS: WINDOWS.stable.shelfS,
      evidenceHash: null,
      evidenceNorm: null,
    });
    insertTurn(db, {
      threadId: "chat-b",
      role: "user",
      text: "On Monday we shortlisted HubSpot and Salesforce.",
      at: new Date(START),
      timeZone: ZONE,
      intent: "fresh",
      seeded: false,
    });
    const events = await run(db, "What did I ask about Tamil Nadu earlier?", scripted([]), failingFetch(), readerFor("312", "live"), "recall");
    const blob = JSON.stringify(events);
    expect(blob).toContain("Tamil Nadu");
    expect(blob).not.toContain("HubSpot");
    expect(blob).not.toContain("Salesforce");
    expect(blob.toLowerCase()).toContain("from memory, not re-checked");
    const entry = events.find((event) => event.event === "recall_entry");
    expect(entry && entry.event === "recall_entry" && entry.question).toContain("Tamil Nadu");
    expect(events.some((event) => event.event === "recheck_action")).toBe(true);
    expect(rowsOf(events).filter((row) => row.entity !== "you asked").length).toBeLessThanOrEqual(3);
  });

  it("25 rechecks a recalled question in the same turn", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    insertTurn(db, {
      threadId: "chat-a",
      role: "user",
      text: "Who is the current CM of Tamil Nadu?",
      at: new Date(new Date(START).getTime() - 3_600_000),
      timeZone: ZONE,
      intent: "fresh",
      seeded: false,
      outcome: "answered",
    });
    insertTurn(db, {
      threadId: "chat-a",
      role: "assistant",
      text: "Stalin is the Chief Minister of Tamil Nadu. [1]",
      at: new Date(new Date(START).getTime() - 3_600_000),
      timeZone: ZONE,
      intent: "fresh",
      seeded: false,
      outcome: "answered",
    });
    const search = scripted([{
      url: "https://www.thehindu.com/news/tamil-nadu",
      domain: "thehindu.com",
      snippet: "Stalin is the Chief Minister of Tamil Nadu.",
    }]);
    const events = await run(
      db,
      "What did I ask about Tamil Nadu earlier? Is it still correct?",
      search,
      failingFetch(),
      readerFor("Stalin", "stable", "Tamil Nadu", "chief minister"),
      "recall-check",
    );
    expect(search.calls).toBeGreaterThanOrEqual(1);
    expect(doneText(events).toLowerCase()).toMatch(/you asked this before.*replaces a name or figure/s);
  });

  it("26 keeps seeded rows out of unrelated fresh questions", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    seedDemo(db, clockAt(START), ZONE);
    const fetches: string[] = [];
    for (const message of ["Weather in Delhi right now", "What is the latest news about Tamil Nadu?", "explain how DNS works"]) {
      const events = await run(
        db,
        message,
        scripted([{ url: "https://example.com/topic", domain: "example.com", snippet: "A public note with no prices." }]),
        failingFetch(fetches),
        readerFor("note", "live", "Topic", "status"),
        `q-${message.slice(0, 8)}`,
      );
      expect(rowsOf(events).some((row) => row.seeded)).toBe(false);
    }
    expect(fetches.some((url) => url.includes("hubspot") || url.includes("salesforce"))).toBe(false);
  });

  it("27 keeps the snippet when the page is blocked, and says it was a snippet", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const fetches: string[] = [];
    const events = await run(
      db,
      "What is the HubSpot Starter price?",
      scripted([{ url: "https://www.hubspot.com/pricing", domain: "hubspot.com", snippet: "The HubSpot Starter plan costs $20 per month." }]),
      failingFetch(fetches, "blocked"),
      echoSpeaker(),
    );
    expect(fetches.length).toBeGreaterThan(0);
    const sources = events.find((event) => event.event === "sources");
    expect(sources && sources.event === "sources" && sources.sources[0]).toMatchObject({ domain: "hubspot.com", kind: "snippet", cited: true });
    const log = events.find((event) => event.event === "work_log");
    expect(log && log.event === "work_log" && log.blocked.some((item) => item.reason === "http")).toBe(true);
    expect(doneText(events)).toContain("$20");
    const stored = db.prepare("SELECT evidence_kind, evidence_hash FROM claims").all() as Array<{ evidence_kind: string; evidence_hash: string | null }>;
    expect(stored).toEqual([{ evidence_kind: "snippet", evidence_hash: null }]);
  });

  it("28 researches an assumed set and then stores the user's list", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const search = scripted([{
      url: "https://example.com/crm",
      domain: "example.com",
      snippet: "HubSpot Starter is $20 per month for a small sales team.",
    }]);
    const first = await run(db, "On Monday we shortlisted 5 CRM tools for a 20-person sales team. Has any of them changed pricing?", search, failingFetch(), readerFor("$20", "price", "HubSpot", "price"));
    const text = doneText(first);
    expect(text.toLowerCase()).toContain("record");
    expect(text).toContain("ASSUMED");
    expect(text).toContain("?");
    expect(text.trim()).not.toMatch(/^I don't have a record/i);
    const listed = await run(db, "HubSpot, Salesforce, Pipedrive, Zoho, Close", scripted([]), failingFetch(), readerFor("$20", "price"));
    expect(doneText(listed).toLowerCase()).toMatch(/recorded|saved|noted/);
    const later = scripted([{ url: "https://example.com/crm", domain: "example.com", snippet: "HubSpot Starter is $20 per month." }]);
    await run(db, "Has pricing changed since?", later, failingFetch(), readerFor("$20", "price", "HubSpot", "price"), "later");
    expect(later.queries.some((query) => /hubspot/i.test(query))).toBe(true);
  });

  it("29 uses the second search provider when the first is out of credits", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const primary = scripted([]);
    primary.fail = "credits";
    const secondary = scripted([{ url: "https://www.iqair.com/india/delhi", domain: "iqair.com", snippet: AQI_SNIPPET }]);
    const events = await run(db, "AQI of Delhi", fallback(primary, secondary), failingFetch(), readerFor("312", "live"));
    expect(secondary.calls).toBeGreaterThanOrEqual(1);
    expect(doneText(events)).toContain("312");

    const none = scripted([]);
    none.fail = "credits";
    const also = scripted([]);
    also.fail = "credits";
    const dark = await run(db, "AQI of Delhi", fallback(none, also), failingFetch(), readerFor("312", "live"), "dark");
    expect(doneText(dark).toLowerCase()).toMatch(/credit|search/);
    expect(dark.some((event) => event.event === "work_log")).toBe(true);
  });

  it("30 searches for explain and define, and skips greeting, rewrite, and arithmetic", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const explain = scripted([{ url: "https://example.com/dns", domain: "example.com", snippet: "DNS turns names into addresses." }]);
    await run(db, "explain how DNS works", explain, failingFetch(), readerFor("names", "stable", "DNS", "definition"));
    expect(explain.calls).toBeGreaterThanOrEqual(1);
    const define = scripted([{ url: "https://example.com/idem", domain: "example.com", snippet: "Idempotent means repeating it changes nothing." }]);
    await run(db, "define idempotent", define, failingFetch(), readerFor("nothing", "stable", "Idempotent", "definition"), "define");
    expect(define.calls).toBeGreaterThanOrEqual(1);
    for (const message of ["hello", "rewrite this paragraph", "2 + 2"]) {
      const quiet = scripted([]);
      await run(db, message, quiet, failingFetch(), readerFor("x", "stable"), message);
      expect(quiet.calls).toBe(0);
    }
  });

  it("31 logs the same counts the doubles recorded", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const search = scripted([
      { url: "https://www.iqair.com/india/delhi", domain: "iqair.com", snippet: AQI_SNIPPET },
      { url: "https://blocked.example/aqi", domain: "blocked.example", snippet: "Delhi AQI is 312." },
    ]);
    const fetches: string[] = [];
    const events = await run(db, "AQI of Delhi", search, failingFetch(fetches, "blocked"), readerFor("312", "live"));
    const log = events.find((event) => event.event === "work_log");
    expect(log && log.event === "work_log").toBe(true);
    if (log && log.event === "work_log") {
      expect(log.queries.length).toBe(search.calls);
      expect(log.resultsRead).toBe(search.hitsReturned);
      expect(log.blocked.length).toBe(fetches.length);
      expect(log.fetched.length).toBe(0);
      expect(log.probes.length).toBe(0);
    }
  });

  it("32 uses one model call for a general question and stays under the input budget", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const roles: string[] = [];
    let tokens = 0;
    const events: CortexEvent[] = [];
    for await (const event of handleTurn(
      { message: "AQI of Delhi", threadId: "budget", timeZone: ZONE },
      {
        db,
        clock: clockAt(START),
        search: scripted([
          { url: "https://www.iqair.com/a", domain: "iqair.com", snippet: AQI_SNIPPET },
          { url: "https://www.aqicn.org/city/delhi", domain: "aqicn.org", snippet: "Delhi AQI is 312, said the monitor." },
        ]),
        fetchDeps: failingFetch(),
        complete: async (role, messages) => {
          roles.push(role);
          tokens = Math.max(tokens, estimateTokens(messages.map((message) => message.content).join("\n")));
          return echoSpeaker()(role, messages);
        },
      },
    )) events.push(event);
    expect(roles).toEqual(["speaker"]);
    expect(tokens).toBeLessThanOrEqual(3_500);
    expect(doneText(events)).toContain("312");
  });

  it("33 falls back to the sources' own words, and says why, when the model is down", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const events = await run(
      db,
      "AQI of Delhi",
      scripted([{ url: "https://www.iqair.com/india/delhi", domain: "iqair.com", snippet: AQI_SNIPPET }]),
      failingFetch(),
      async () => ({ ok: false }),
    );
    expect(doneText(events)).toContain("312");
    expect(doneText(events)).toContain("[1]");
    const degraded = events.find((event) => event.event === "degraded");
    expect(degraded && degraded.event === "degraded" && degraded.reason).toContain("busy or out of free quota");
  });

  it("34 rejects a draft with an invented number, then falls back", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const events = await run(
      db,
      "AQI of Delhi",
      scripted([{ url: "https://www.iqair.com/india/delhi", domain: "iqair.com", snippet: AQI_SNIPPET }]),
      failingFetch(),
      async () => ({ ok: true, text: "Delhi's AQI is 999 [1]." }),
    );
    expect(doneText(events)).not.toContain("999");
    expect(doneText(events)).toContain("312");
    const degraded = events.find((event) => event.event === "degraded");
    expect(degraded && degraded.event === "degraded" && degraded.reason).toContain("added details");
  });

  it("35 recalls a web answer with its sources and the time it was given", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const clock = mutableClock(START);
    await run(db, "What is the AQI of Delhi?", scripted([{ url: "https://www.iqair.com/india/delhi", domain: "iqair.com", snippet: AQI_SNIPPET }]), failingFetch(), echoSpeaker(), "t1", clock);
    clock.advance(24 * 60 * 60 * 1000);
    const events = await run(db, "What did I ask about Delhi AQI earlier?", scripted([]), failingFetch(), echoSpeaker(), "t2", clock);
    const done = doneText(events);
    expect(done).toContain("What is the AQI of Delhi?");
    expect(done).toContain("312");
    expect(done.toLowerCase()).toContain("from memory, not re-checked");
    const sources = events.find((event) => event.event === "sources");
    expect(sources && sources.event === "sources" && sources.sources[0]).toMatchObject({ domain: "iqair.com", kind: "snippet" });
    expect(events.some((event) => event.event === "recheck_action")).toBe(true);
  });

  it("37 re-checks a remembered snippet answer with one fresh search and compares the figures", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const clock = mutableClock(START);
    await run(db, "What is the AQI of Delhi?", scripted([{ url: "https://www.iqair.com/india/delhi", domain: "iqair.com", snippet: AQI_SNIPPET }]), failingFetch(), echoSpeaker(), "t1", clock);
    clock.advance(3 * 24 * 60 * 60 * 1000);
    const later = scripted([{ url: "https://www.iqair.com/india/delhi", domain: "iqair.com", snippet: AQI_LATER }]);
    const events = await run(db, "What did I ask about Delhi AQI earlier? Is it still correct?", later, failingFetch(), echoSpeaker(), "t2", clock);
    expect(later.calls).toBe(1);
    const done = doneText(events);
    expect(done).toContain("280");
    expect(done).toContain("You asked this before");
    expect(done).toMatch(/name or figure differs/i);
    expect(done).toContain("Then: 312");
    expect(done).not.toMatch(/confirmed|unchanged/i);
  });

  it("36 says plainly when search credits are gone, without answering from memory", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const dark = scripted([]);
    dark.fail = "credits";
    const events = await run(db, "Who won the match yesterday?", dark, failingFetch(), echoSpeaker());
    expect(doneText(events).toLowerCase()).toContain("credits");
    expect(doneText(events).toLowerCase()).toContain("won't answer a factual question from memory");
  });
});

function echoSpeaker(roles: string[] = []) {
  return async (role: "router" | "reader" | "speaker", messages: Array<{ content: string }> = []) => {
    roles.push(role);
    if (role !== "speaker") return { ok: false as const };
    const line = messages.at(-1)?.content.match(/\[1\] ([^\n]+)/)?.[1];
    return line ? { ok: true as const, text: `${line} [1]` } : { ok: false as const };
  };
}

function claim(value: string, hint: string, entity = "Delhi", attribute = "aqi") {
  return { entity, attribute, value, volatility_hint: hint, quote_ids: ["s1"] };
}

function readerFor(value: string, hint: string, entity = "Delhi", attribute = "aqi") {
  return async (role: "router" | "reader" | "speaker") => {
    if (role !== "reader") return { ok: false as const };
    return { ok: true as const, text: JSON.stringify({ claims: [claim(value, hint, entity, attribute)] }) };
  };
}

function rowsOf(events: CortexEvent[]) {
  return events.flatMap((event) => event.event === "card" || event.event === "card_patch" ? event.rows : []);
}

function doneText(events: CortexEvent[]): string {
  const done = events.find((event) => event.event === "done");
  return done && done.event === "done" ? done.text : "";
}

async function run(
  db: ReturnType<typeof openLedger>,
  message: string,
  search: SearchClient,
  fetchDeps: FetchDeps,
  complete: (role: "router" | "reader" | "speaker", messages: Array<{ role: string; content: string }>) => Promise<{ ok: true; text: string } | { ok: false }>,
  threadId = "general",
  clock: Clock = clockAt(START),
) {
  const events: CortexEvent[] = [];
  for await (const event of handleTurn(
    { message, threadId, timeZone: ZONE },
    { db, clock, search, fetchDeps, complete },
  )) events.push(event);
  return events;
}

function scripted(pages: Array<{ url: string; domain: string; snippet: string }>): SearchClient & {
  calls: number;
  queries: string[];
  hitsReturned: number;
  pages: Array<{ url: string; domain: string; snippet: string }>;
  fail?: "credits";
} {
  const state = {
    calls: 0,
    queries: [] as string[],
    hitsReturned: 0,
    pages,
    fail: undefined as "credits" | undefined,
    async search(query: { query: string }): Promise<SearchResult> {
      state.calls += 1;
      state.queries.push(query.query);
      if (state.fail) return { ok: false, reason: state.fail, creditsUsed: 0 };
      state.hitsReturned += state.pages.length;
      return {
        ok: true,
        cached: false,
        creditsUsed: 1,
        hits: state.pages.map((page) => ({ url: page.url, title: page.domain, snippet: page.snippet, domain: page.domain })),
      };
    },
  };
  return state;
}

function fallback(primary: SearchClient, secondary: SearchClient): SearchClient {
  return {
    async search(query) {
      const first = await primary.search(query);
      if (first.ok) return first;
      if (first.reason === "credits" || first.reason === "http") return secondary.search(query);
      return first;
    },
  };
}

function failingFetch(seen: string[] = [], reason = "blocked"): FetchDeps {
  return {
    lookupHost: async () => ["1.1.1.1"],
    fetchImpl: async (input) => {
      seen.push(String(input));
      return new Response("no", { status: 403, headers: { "content-type": "text/html" } });
    },
  };
  void reason;
}

function clockAt(iso: string): Clock {
  return { now: () => new Date(iso) };
}

function mutableClock(iso: string): Clock & { advance: (ms: number) => void } {
  let time = Date.parse(iso);
  return {
    now: () => new Date(time),
    advance(ms) {
      time += ms;
    },
  };
}
