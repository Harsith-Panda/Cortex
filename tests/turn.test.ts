import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { openLedger } from "../src/core/ledger/db";
import { insertTurn } from "../src/core/ledger/recall";
import { locateEvidence } from "../src/core/freshness/region";
import { insertRecordedClaim } from "../src/core/freshness/store";
import { WINDOWS } from "../src/core/freshness/volatility";
import { forcedFresh, handleTurn } from "../src/core/orchestrator/turn";
import { isFollowup } from "../src/core/router/followup";
import { heuristicIntent, parseMath } from "../src/core/router/intent";
import { numbersAreGrounded } from "../src/core/speaker/speak";
import { fixedClock } from "../src/core/time/clock";
import { replayFetchDeps, replaySearchClient } from "../src/search/replay";
import type { FetchDeps } from "../src/search/fetch";
import type { SearchHit } from "../src/search/rank";
import type { SearchClient } from "../src/search/tavily";
import { createApp } from "../src/server/app";
import { DEMO_PAGES, DEMO_THREAD, demoClock, expectedDemoDates, seedDemo } from "../src/server/demo";
import { loadEnv } from "../src/server/env";
import type { CortexEvent } from "../src/shared/events";
import { DEMO_SEEDED_ON, DEMO_TODAY_ISO, SAMPLE_PROMPTS } from "../src/shared/samples";

const FRIDAY = fixedClock("2026-11-27T12:00:00.000Z");
const ZONE = "Asia/Kolkata";
const SAMPLES = SAMPLE_PROMPTS;

const databases: Array<{ close: () => void }> = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe("intent heuristics", () => {
  it("routes the three sample prompts without a model", () => {
    expect(heuristicIntent(SAMPLES[0]).intent).toBe("recheck");
    expect(heuristicIntent(SAMPLES[1]).intent).toBe("recheck");
    expect(heuristicIntent(SAMPLES[2]).intent).toBe("recheck");
    for (const sample of SAMPLES) expect(heuristicIntent(sample).confidence).toBeGreaterThanOrEqual(0.8);
    expect(heuristicIntent("hello").intent).toBe("chat");
    expect(heuristicIntent("hello there").intent).toBe("chat");
    expect(heuristicIntent("hey folks").intent).toBe("chat");
    expect(isFollowup("hello there")).toBe(false);
    expect(heuristicIntent("hello pricing").intent).toBe("fresh");
    expect(heuristicIntent("bun production readiness")).toMatchObject({ intent: "fresh", confidence: 0.9 });
    for (const question of ["is bun ready for production?", "AQI of Delhi", "who is the PM of India", "explain how DNS works"]) {
      expect(heuristicIntent(question)).toMatchObject({ intent: "fresh" });
      expect(heuristicIntent(question).confidence).toBeGreaterThanOrEqual(0.8);
    }
    expect(parseMath("2 + 2")).toBe(4);
    expect(heuristicIntent("Which date does yesterday refer to?", ["yesterday"]).intent).toBe("chat");
    expect(heuristicIntent("What was the date yesterday?", ["yesterday"]).intent).toBe("chat");
    expect(heuristicIntent("Who won the match yesterday?", ["yesterday"]).intent).toBe("fresh");
    expect(forcedFresh("Search fresh: What did I ask on 3 November?")).toBe("What did I ask on 3 November?");
    expect(forcedFresh("What did I ask on 3 November?")).toBeNull();
  });

  it("answers pure calendar asks from the clock with no search", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    let searched = 0;
    const search: SearchClient = {
      async search() {
        searched += 1;
        return { ok: true, hits: [], cached: false, creditsUsed: 0 };
      },
    };
    const { events } = await ask(db, "Which date does yesterday refer to?", search);
    expect(searched).toBe(0);
    expect(events.some((event) => event.event === "intent" && event.intent === "chat")).toBe(true);
    expect(events.some((event) => event.event === "time_reading" && /yesterday/i.test(event.phrase))).toBe(true);
    const done = events.find((event) => event.event === "done");
    expect(done && done.event === "done" && done.text).toMatch(/yesterday/i);
    expect(done && done.event === "done" && done.text).toMatch(/26 Nov 2026|Thu/);
    const log = events.find((event) => event.event === "work_log");
    expect(log && log.event === "work_log" && log.queries).toEqual([]);
  });
});

describe("sample prompts in replay", () => {
  it("anchors demo history to the starter prompts (today 28 Nov, pack seeded 27 Nov)", () => {
    const db = openLedger(":memory:");
    databases.push(db);
    expect(DEMO_TODAY_ISO.startsWith("2026-11-28")).toBe(true);
    expect(DEMO_SEEDED_ON).toBe("2026-11-27");
    expect(expectedDemoDates(demoClock(), ZONE)).toEqual([
      "2026-11-23", // On Monday
      "2026-11-03", // 3 November
      "2026-11-24", // Last Tuesday
    ]);
    expect(seedDemo(db, demoClock(), ZONE, { refresh: true })).toBe(true);
    const dates = db
      .prepare("SELECT local_date AS d FROM turns WHERE seeded = 1 AND role = 'user' ORDER BY local_date")
      .all() as Array<{ d: string }>;
    expect(dates.map((row) => row.d)).toEqual(["2026-11-03", "2026-11-23", "2026-11-24"]);
    expect(seedDemo(db, demoClock(), ZONE)).toBe(false);
    expect(seedDemo(db, demoClock(), ZONE, { refresh: true })).toBe(true);
  });

  it("answers all three from seeded history with the card first", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    expect(seedDemo(db, FRIDAY, ZONE)).toBe(true);
    expect(seedDemo(db, FRIDAY, ZONE)).toBe(false);

    for (const sample of SAMPLES) {
      const { events, roles } = await ask(db, sample);
      const names = events.map((event) => event.event);
      expect(names.indexOf("card")).toBeGreaterThanOrEqual(0);
      expect(names.indexOf("card")).toBeLessThan(names.indexOf("token"));
      expect(roles).not.toContain("router");
      const card = events.find((event) => event.event === "card");
      expect(card && card.event === "card" && card.rows.some((row) => row.seeded)).toBe(true);
      const done = events.find((event) => event.event === "done");
      expect(done && done.event === "done").toBe(true);
      if (done && done.event === "done") {
        expect(done.text).toContain("Demo history.");
        expect(numbersAreGrounded(done.text, valueRows(events), sample)).toBe(true);
      }
      expect(events.some((event) => event.event === "degraded")).toBe(true);
    }

    const stored = db.prepare("SELECT quote, source_url, evidence_hash FROM claims").all() as Array<{
      quote: string | null;
      source_url: string | null;
      evidence_hash: string | null;
    }>;
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.every((row) => row.quote == null && row.source_url == null && row.evidence_hash == null)).toBe(true);

    const monday = await ask(db, SAMPLES[0]);
    const card = monday.events.find((event) => event.event === "card");
    const entities = card && card.event === "card" ? [...new Set(card.rows.map((row) => row.entity))].sort() : [];
    expect(entities).toEqual(["Close", "HubSpot", "Pipedrive", "Salesforce", "Zoho"]);
    expect(card && card.event === "card" && card.rows.every((row) => row.seeded)).toBe(true);
    expect(card && card.event === "card" && card.rows.some((row) => /Starter/i.test(row.attribute))).toBe(true);
    expect(monday.events.some((event) => event.event === "card" && event.rows.some((row) => row.verdict === "confirmed_live"))).toBe(false);
    expect(monday.events.some((event) => event.event === "card_patch" && event.rows.some((row) => row.verdict === "confirmed_live"))).toBe(false);
    const mondayDone = monday.events.find((event) => event.event === "done");
    expect(mondayDone && mondayDone.event === "done" && mondayDone.text).toContain("$20");
    expect(mondayDone && mondayDone.event === "done" && mondayDone.text).toContain("can't prove which page");
    expect(mondayDone && mondayDone.event === "done" && mondayDone.text).toMatch(/launch|shipped|Demo history/i);

    const november = await ask(db, SAMPLES[1]);
    expect(november.events.some((event) => event.event === "time_reading" && event.reading.includes("3 Nov"))).toBe(true);
    const novemberDone = november.events.find((event) => event.event === "done");
    expect(novemberDone && novemberDone.event === "done" && novemberDone.text).toContain("Neon Launch plan");

    const tuesday = await ask(db, SAMPLES[2]);
    expect(tuesday.events.filter((event) => event.event === "time_reading")).toHaveLength(2);
    const tuesdayDone = tuesday.events.find((event) => event.event === "done");
    expect(tuesdayDone && tuesdayDone.event === "done" && tuesdayDone.text).toContain("Postgres");
  });

  it("does not search for a greeting, and says when a date has no record", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    seedDemo(db, FRIDAY, ZONE);
    let searches = 0;
    const search: SearchClient = {
      async search() {
        searches += 1;
        return { ok: false, reason: "credits", creditsUsed: 30 };
      },
    };
    const hello = await ask(db, "hello", search);
    expect(searches).toBe(0);
    const helloDone = hello.events.find((event) => event.event === "done");
    expect(helloDone && helloDone.event === "done" && helloDone.text).toMatch(/hi|ask me/i);
    expect(searches).toBe(0);

    // A social tail must not look like the anaphoric "there" and open a search.
    const greeting = await ask(db, "hello there", search);
    expect(searches).toBe(0);
    expect(greeting.events.some((event) => event.event === "intent" && event.intent === "chat")).toBe(true);
    const greetingDone = greeting.events.find((event) => event.event === "done");
    expect(greetingDone && greetingDone.event === "done" && greetingDone.text).toMatch(/hi|ask me/i);

    const identity = await ask(db, "what are we?", search);
    expect(searches).toBe(0);
    const identityDone = identity.events.find((event) => event.event === "done");
    expect(identityDone && identityDone.event === "done" && identityDone.text).toMatch(/cortex|assistant|person chatting/i);
    expect(identity.events.some((event) => event.event === "intent" && event.intent === "meta")).toBe(true);

    const missing = await ask(db, "What did I ask you on 1 January?", search);
    const text = missing.events.find((event) => event.event === "done");
    expect(text && text.event === "done" && text.text).toContain("don't have a record");
    expect(text && text.event === "done" && text.text).toContain("Nearest");
    const miss = missing.events.find((event) => event.event === "no_record");
    expect(miss && miss.event === "no_record" && miss.nearest.length).toBeGreaterThan(0);

    const fresh = await ask(db, "who won yesterday", search);
    expect(fresh.events.some((event) => event.event === "status" && event.text.includes("credits"))).toBe(true);
  });

  it("stores a stated shortlist instead of researching it", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    let searches = 0;
    const search: SearchClient = {
      async search() {
        searches += 1;
        return { ok: false, reason: "credits", creditsUsed: 30 };
      },
    };
    const stated = await ask(db, "Shortlist 5 CRM tools for a 20-person sales team.", search);
    expect(searches).toBe(0);
    expect(stated.events.some((event) => event.event === "intent" && event.intent === "fresh")).toBe(true);
    const storedDone = stated.events.find((event) => event.event === "done");
    expect(storedDone && storedDone.event === "done" && storedDone.text).toMatch(/saved|noted/i);
    const rows = db.prepare("SELECT text FROM turns WHERE thread_id = ? AND role = 'user'").all(DEMO_THREAD) as Array<{ text: string }>;
    expect(rows.some((row) => /Shortlist 5 CRM tools/.test(row.text))).toBe(true);

    // A question still routes to research, never to the store path.
    await ask(db, "Shortlist 5 CRM tools for a 20-person sales team?", search);
    expect(searches).toBeGreaterThan(0);
  });

  it("streams a sample prompt over HTTP", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const env = loadEnv({ CORTEX_MODE: "replay", GROQ_API_KEY: "", TAVILY_API_KEY: "" });
    seedDemo(db, FRIDAY, ZONE);
    const app = await createApp(env, "none", {
      db,
      clock: FRIDAY,
      handle: (input) => handleTurn(input, {
        db,
        clock: FRIDAY,
        search: replaySearchClient(),
        fetchDeps: replayFetchDeps(DEMO_PAGES),
        complete: async () => ({ ok: false }),
      }),
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
      server.once("listening", () => resolve());
      server.once("error", reject);
    });
    try {
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: SAMPLES[2], threadId: DEMO_THREAD, timeZone: ZONE }),
      });
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      const events = parseSse(await response.text());
      expect(events.some((event) => event.event === "card" && event.rows.some((row) => row.seeded))).toBe(true);
      expect(events.at(-1)).toMatchObject({ event: "done" });
      const threads = await fetch(`http://127.0.0.1:${port}/api/threads`).then((res) => res.json());
      expect(threads.threads[0].threadId).toBe(DEMO_THREAD);
      const ledger = await fetch(`http://127.0.0.1:${port}/api/ledger?thread=${DEMO_THREAD}`).then((res) => res.json());
      expect(ledger.claims.length).toBeGreaterThan(0);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});

describe("fresh research and a sourced recheck", () => {
  it("answers a price question from the page, cites it, and stores the cited passage", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const first = await research(db, "https://supabase.com/pricing", "supabase.com");
    const sources = first.find((event) => event.event === "sources");
    expect(sources && sources.event === "sources" && sources.sources[0]).toMatchObject({ n: 1, domain: "supabase.com", kind: "page", cited: true });
    const done = first.find((event) => event.event === "done");
    expect(done && done.event === "done" && done.text).toContain("$25");
    expect(done && done.event === "done" && done.text).toContain("[1]");
    expect(first.some((event) => event.event === "degraded")).toBe(false);
    const stored = db.prepare("SELECT source_url, evidence_kind, evidence_hash, volatility FROM claims").all() as Array<{
      source_url: string;
      evidence_kind: string;
      evidence_hash: string;
      volatility: string;
    }>;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ source_url: "https://supabase.com/pricing", evidence_kind: "page", volatility: "price" });
    expect(stored[0]?.evidence_hash.length).toBeGreaterThan(10);
  });

  it("labels a snippet-only source and keeps working when the page is blocked", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const blocked: FetchDeps = {
      lookupHost: async () => ["1.1.1.1"],
      fetchImpl: async () => new Response("no", { status: 403, headers: { "content-type": "text/html" } }),
    };
    const third = await research(db, "https://techcrunch.com/supabase", "techcrunch.com", "fresh-2", blocked);
    const sources = third.find((event) => event.event === "sources");
    expect(sources && sources.event === "sources" && sources.sources[0]).toMatchObject({ domain: "techcrunch.com", kind: "snippet" });
    const done = third.find((event) => event.event === "done");
    expect(done && done.event === "done" && done.text).toContain("$25");
    const log = third.find((event) => event.event === "work_log");
    expect(log && log.event === "work_log" && log.blocked).toHaveLength(1);
  });

  it("fetches hit pages together", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    let active = 0;
    let max = 0;
    const pages: Record<string, string> = {
      "https://supabase.com/pricing": PAGE,
      "https://supabase.com/docs": PAGE,
    };
    await research(db, "https://supabase.com/pricing", "supabase.com", "parallel", {
      fetchImpl: async (input) => {
        active += 1;
        max = Math.max(max, active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active -= 1;
        const body = pages[String(input)];
        return new Response(body ?? "missing", {
          status: body ? 200 : 404,
          headers: { "content-type": "text/html" },
        });
      },
      lookupHost: async () => ["1.1.1.1"],
    }, [
      { url: "https://supabase.com/pricing", title: "Pricing", snippet: "", domain: "supabase.com" },
      { url: "https://supabase.com/docs", title: "Docs", snippet: "", domain: "supabase.com" },
    ]);
    expect(max).toBe(2);
  });

  it("confirms a shortlist from a page we fetched, and never confirms a seeded row", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    seedDemo(db, FRIDAY, ZONE);
    const quote = "The HubSpot Starter plan costs $20 per month.";
    const page = `<p>${quote}</p>`;
    const url = "https://hubspot.example/pricing";
    const turnId = insertTurn(db, {
      threadId: "shortlist",
      role: "assistant",
      text: "Recorded HubSpot.",
      at: FRIDAY.now(),
      timeZone: ZONE,
      intent: "fresh",
      seeded: false,
    });
    insertRecordedClaim(db, {
      turnId,
      entity: "HubSpot",
      attribute: "price",
      value: "$20",
      quote,
      sourceUrl: url,
      sourceDomain: "hubspot.example",
      firstParty: true,
      observedAt: FRIDAY.now(),
      volatility: "price",
      trustS: WINDOWS.price.trustS,
      shelfS: WINDOWS.price.shelfS,
      evidenceHash: locateEvidence(page, quote)?.hash ?? "",
      evidenceNorm: quote,
    });
    const events: CortexEvent[] = [];
    for await (const event of handleTurn(
      { message: "Has HubSpot pricing changed since?", threadId: "shortlist", timeZone: ZONE },
      {
        db,
        clock: FRIDAY,
        search: replaySearchClient(),
        fetchDeps: {
          lookupHost: async () => ["1.1.1.1"],
          fetchImpl: async () => new Response(page, { status: 200, headers: { "content-type": "text/html" } }),
        },
        complete: async () => ({ ok: false }),
      },
    )) events.push(event);
    const patched = events.filter((event) => event.event === "card_patch").flatMap((event) => event.event === "card_patch" ? event.rows : []);
    expect(patched.find((row) => row.entity === "HubSpot" && !row.seeded)?.verdict).toBe("confirmed_live");
    expect(patched.some((row) => row.seeded && row.verdict === "confirmed_live")).toBe(false);
    expect(events.some((event) => (event.event === "card" || event.event === "card_patch") && event.rows.some((row) => row.seeded && row.verdict === "confirmed_live"))).toBe(false);
  });

  it("does not search incomplete fragments like 'what is'", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    let searches = 0;
    const search: SearchClient = {
      async search() {
        searches += 1;
        return { ok: true, hits: [], cached: false, creditsUsed: 0 };
      },
    };
    const { events } = await ask(db, "what is", search);
    expect(searches).toBe(0);
    expect(events.some((event) => event.event === "intent" && event.intent === "chat")).toBe(true);
    const done = events.find((event) => event.event === "done");
    expect(done && done.event === "done" && done.text).toMatch(/cut off|topic/i);
  });

  it("keeps a shortlist recheck on CRM when unrelated claims share the day", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    seedDemo(db, FRIDAY, ZONE);
    const junk = insertTurn(db, {
      threadId: DEMO_THREAD,
      role: "assistant",
      text: "Arc and Tamil Nadu notes.",
      at: FRIDAY.now(),
      timeZone: ZONE,
      intent: "fresh",
      seeded: false,
    });
    insertRecordedClaim(db, {
      turnId: junk,
      entity: "Arc",
      attribute: "status",
      value: "discontinued December 2025",
      quote: "Arc will be discontinued",
      sourceUrl: "https://en.wikipedia.org/wiki/Arc",
      sourceDomain: "en.wikipedia.org",
      firstParty: false,
      observedAt: FRIDAY.now(),
      volatility: "release",
      trustS: WINDOWS.release.trustS,
      shelfS: WINDOWS.release.shelfS,
      evidenceHash: null,
      evidenceNorm: null,
    });
    insertRecordedClaim(db, {
      turnId: junk,
      entity: "Tamil Nadu",
      attribute: "chief minister",
      value: "Vijay",
      quote: "Vijay is chief minister",
      sourceUrl: "https://en.wikipedia.org/wiki/Tamil_Nadu",
      sourceDomain: "en.wikipedia.org",
      firstParty: false,
      observedAt: FRIDAY.now(),
      volatility: "stable",
      trustS: WINDOWS.stable.trustS,
      shelfS: WINDOWS.stable.shelfS,
      evidenceHash: null,
      evidenceNorm: null,
    });
    const { events } = await ask(
      db,
      "Today we shortlisted 3 CRM tools for a 20-person sales team. Has any of them changed pricing or shipped something big since?",
    );
    const card = events.find((event) => event.event === "card");
    const entities = card && card.event === "card" ? card.rows.map((row) => row.entity) : [];
    expect(entities.some((name) => /Arc|Tamil|Vijay|Udhayanidhi/i.test(name))).toBe(false);
    expect(entities.some((name) => /HubSpot|Salesforce|Pipedrive|Zoho|Close/i.test(name))).toBe(true);
    const done = events.find((event) => event.event === "done");
    expect(done && done.event === "done" && done.text).not.toMatch(/Arc|Tamil Nadu|Vijay|DocsAutomator/i);
  });
});

const PAGE = "<p>The Supabase Pro plan costs $25 per month.</p>";

async function research(
  db: ReturnType<typeof openLedger>,
  url: string,
  domain: string,
  threadId = "fresh",
  fetchDeps?: FetchDeps,
  hits?: SearchHit[],
) {
  const events: CortexEvent[] = [];
  const search: SearchClient = {
    async search() {
      return {
        ok: true,
        hits: hits ?? [{ url, title: "Pricing", snippet: "The Supabase Pro plan costs $25 per month.", domain }],
        cached: false,
        creditsUsed: 1,
      };
    },
  };
  for await (const event of handleTurn(
    { message: "What does the Supabase Pro plan cost?", threadId, timeZone: ZONE },
    {
      db,
      clock: FRIDAY,
      search,
      fetchDeps: fetchDeps ?? {
        lookupHost: async () => ["1.1.1.1"],
        fetchImpl: async () => new Response(PAGE, { status: 200, headers: { "content-type": "text/html" } }),
      },
      complete: async (role, messages) => {
        if (role !== "speaker") return { ok: false };
        const line = messages.at(-1)?.content.match(/\[1\] ([^\n]+)/)?.[1];
        return line ? { ok: true, text: `${line} [1]` } : { ok: false };
      },
    },
  )) events.push(event);
  return events;
}

async function ask(db: ReturnType<typeof openLedger>, message: string, search: SearchClient = replaySearchClient()) {
  const roles: string[] = [];
  const events: CortexEvent[] = [];
  for await (const event of handleTurn(
    { message, threadId: DEMO_THREAD, timeZone: ZONE },
    {
      db,
      clock: FRIDAY,
      search,
      fetchDeps: replayFetchDeps(DEMO_PAGES),
      complete: async (role) => {
        roles.push(role);
        return { ok: false };
      },
    },
  )) {
    events.push(event);
  }
  return { events, roles };
}

function valueRows(events: CortexEvent[]) {
  const rows = events.flatMap((event) => event.event === "card" || event.event === "card_patch" ? event.rows : []);
  return rows.map((row, index) => ({
    id: `r${index + 1}`,
    entity: row.entity,
    attribute: row.attribute,
    value: row.value,
    quote: row.quote ?? "",
    sourceUrl: row.sourceUrl ?? "",
  }));
}

function parseSse(body: string): CortexEvent[] {
  return body
    .split("\n\n")
    .map((block) => block.split("\n").find((line) => line.startsWith("data: "))?.slice(6))
    .filter((line): line is string => Boolean(line))
    .map((line) => JSON.parse(line) as CortexEvent);
}
