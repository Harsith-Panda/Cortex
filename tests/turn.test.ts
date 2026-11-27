import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { openLedger } from "../src/core/ledger/db";
import { insertTurn } from "../src/core/ledger/recall";
import { locateEvidence } from "../src/core/freshness/region";
import { insertRecordedClaim } from "../src/core/freshness/store";
import { WINDOWS } from "../src/core/freshness/volatility";
import { handleTurn } from "../src/core/orchestrator/turn";
import { heuristicIntent, parseMath } from "../src/core/router/intent";
import { numbersAreGrounded } from "../src/core/speaker/speak";
import { fixedClock } from "../src/core/time/clock";
import { replayFetchDeps, replaySearchClient } from "../src/search/replay";
import type { FetchDeps } from "../src/search/fetch";
import type { SearchHit } from "../src/search/rank";
import type { SearchClient } from "../src/search/tavily";
import { createApp } from "../src/server/app";
import { DEMO_PAGES, DEMO_THREAD, seedDemo } from "../src/server/demo";
import { loadEnv } from "../src/server/env";
import type { CortexEvent } from "../src/shared/events";

const FRIDAY = fixedClock("2026-11-27T12:00:00.000Z");
const ZONE = "Asia/Kolkata";
const SAMPLES = [
  "On Monday we shortlisted 5 CRM tools for a 20-person sales team. Has any of them changed pricing or shipped something big since?",
  "What did I ask you on 3 November? Is your answer still correct today?",
  "Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?",
] as const;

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
    expect(heuristicIntent("is bun ready for production?").confidence).toBeLessThan(0.8);
    expect(parseMath("2 + 2")).toBe(4);
  });
});

describe("sample prompts in replay", () => {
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
    expect(card && card.event === "card" && card.rows.map((row) => row.entity).sort()).toEqual([
      "Close",
      "HubSpot",
      "Pipedrive",
      "Salesforce",
      "Zoho",
    ]);
    expect(monday.events.some((event) => event.event === "card" && event.rows.some((row) => row.verdict === "confirmed_live"))).toBe(false);
    expect(monday.events.some((event) => event.event === "card_patch" && event.rows.some((row) => row.verdict === "confirmed_live"))).toBe(false);
    const mondayDone = monday.events.find((event) => event.event === "done");
    expect(mondayDone && mondayDone.event === "done" && mondayDone.text).toContain("$20");
    expect(mondayDone && mondayDone.event === "done" && mondayDone.text).toContain("can't prove which page");
    expect(mondayDone && mondayDone.event === "done" && mondayDone.text).toContain("No recorded launch");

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
    expect(hello.events.find((event) => event.event === "done")).toMatchObject({
      text: "I can answer that without searching the web.",
    });

    const missing = await ask(db, "What did I ask you on 1 January?", search);
    const text = missing.events.find((event) => event.event === "done");
    expect(text && text.event === "done" && text.text).toContain("don't have a record");
    expect(text && text.event === "done" && text.text).toContain("Nearest");

    const fresh = await ask(db, "who won yesterday", search);
    expect(fresh.events.some((event) => event.event === "status" && event.text.includes("credits"))).toBe(true);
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
  it("serves a first-party price and a third-party price with a per note", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const first = await research(db, "https://supabase.com/pricing", "supabase.com");
    const firstRows = rowsOf(first);
    expect(firstRows.some((row) => row.verdict === "new_since" || row.verdict === "unverifiable")).toBe(false);
    expect(firstRows.find((row) => row.entity === "Supabase")).toMatchObject({ verdict: "served", value: "$25" });
    expect(firstRows.find((row) => row.entity === "Supabase")?.note ?? "").not.toContain("per ");
    const firstDone = first.find((event) => event.event === "done");
    expect(firstDone && firstDone.event === "done" && firstDone.text).toContain("$25");

    const third = await research(db, "https://techcrunch.com/supabase", "techcrunch.com", "fresh-2");
    const thirdRows = rowsOf(third);
    expect(thirdRows.find((row) => row.entity === "Supabase")).toMatchObject({
      verdict: "served",
      note: "per techcrunch.com",
    });
    const thirdDone = third.find((event) => event.event === "done");
    expect(thirdDone && thirdDone.event === "done" && thirdDone.text).toContain("per techcrunch.com");
    expect(thirdDone && thirdDone.event === "done" && thirdDone.text).toContain("$25");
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
        hits: hits ?? [{ url, title: "Pricing", snippet: "", domain }],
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
      complete: async (role) => {
        if (role !== "reader") return { ok: false };
        return {
          ok: true,
          text: JSON.stringify({
            claims: [{
              entity: "Supabase",
              attribute: "price",
              value: "$25",
              volatility_hint: "price",
              quote_ids: ["s1"],
            }],
          }),
        };
      },
    },
  )) events.push(event);
  return events;
}

function rowsOf(events: CortexEvent[]) {
  return events.flatMap((event) => event.event === "card" || event.event === "card_patch" ? event.rows : []);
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
