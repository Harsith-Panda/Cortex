import { afterEach, describe, expect, it } from "vitest";
import { openLedger } from "../src/core/ledger/db";
import { claimsMatching } from "../src/core/ledger/list";
import { insertTurn } from "../src/core/ledger/recall";
import { deleteThread } from "../src/core/ledger/delete";
import { truncateFromTurn } from "../src/core/ledger/truncate";
import { insertRecordedClaim } from "../src/core/freshness/store";
import { handleTurn } from "../src/core/orchestrator/turn";
import type { CortexEvent } from "../src/shared/events";
import type { SearchClient, SearchResult } from "../src/search/tavily";
import type { FetchDeps } from "../src/search/fetch";
import type { Clock } from "../src/core/time/clock";

const ZONE = "Asia/Kolkata";
const databases: Array<{ close: () => void }> = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe("delete thread", () => {
  it("removes every turn and claim for that chat", () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const at = new Date("2026-11-28T00:00:00.000Z");
    const user = insertTurn(db, {
      threadId: "gone", role: "user", text: "Who is Spider-Man?", at, timeZone: ZONE, intent: "fresh", seeded: false, outcome: "answered", topicKey: "spider man",
    });
    const assistant = insertTurn(db, {
      threadId: "gone", role: "assistant", text: "Peter Parker [1]", at, timeZone: ZONE, intent: "fresh", seeded: false, outcome: "answered", topicKey: "spider man",
    });
    insertRecordedClaim(db, {
      turnId: assistant, entity: "marvel.com", attribute: "alter ego", value: "Peter Parker", quote: "Peter Parker",
      sourceUrl: "https://marvel.com/a", sourceDomain: "marvel.com", firstParty: true, observedAt: at,
      volatility: "stable", trustS: 60, shelfS: 86_400, evidenceHash: "h", evidenceNorm: "Peter Parker", evidenceKind: "snippet", topicKey: "spider man",
    });
    insertTurn(db, {
      threadId: "keep", role: "user", text: "AQI of Delhi", at, timeZone: ZONE, intent: "fresh", seeded: false, outcome: "answered", topicKey: "aqi delhi",
    });

    expect(deleteThread(db, "gone")).toEqual({ turns: 2, claims: 1 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM turns WHERE thread_id = 'gone'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM claims").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM turns WHERE thread_id = 'keep'").get()).toEqual({ n: 1 });
    expect(user).toBeGreaterThan(0);
  });
});

describe("truncate / edit prompt", () => {
  it("removes the edited turn and everything after, restores superseded facts", () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const at = new Date("2026-11-28T00:00:00.000Z");
    const firstUser = insertTurn(db, {
      threadId: "t1", role: "user", text: "AQI of Delhi", at, timeZone: ZONE, intent: "fresh", seeded: false, outcome: "answered", topicKey: "aqi delhi",
    });
    const firstAssistant = insertTurn(db, {
      threadId: "t1", role: "assistant", text: "312 [1]", at, timeZone: ZONE, intent: "fresh", seeded: false, outcome: "answered", topicKey: "aqi delhi",
    });
    const oldClaim = insertRecordedClaim(db, {
      turnId: firstAssistant, entity: "iqair.com", attribute: "aqi delhi", value: "Delhi AQI is 312", quote: "Delhi AQI is 312",
      sourceUrl: "https://iqair.com/a", sourceDomain: "iqair.com", firstParty: false, observedAt: at,
      volatility: "live", trustS: 60, shelfS: 300, evidenceHash: "h1", evidenceNorm: "Delhi AQI is 312", evidenceKind: "snippet", topicKey: "aqi delhi",
    });

    const later = new Date("2026-11-28T01:00:00.000Z");
    const secondUser = insertTurn(db, {
      threadId: "t1", role: "user", text: "AQI of Delhi", at: later, timeZone: ZONE, intent: "fresh", seeded: false, outcome: "answered", topicKey: "aqi delhi",
    });
    const secondAssistant = insertTurn(db, {
      threadId: "t1", role: "assistant", text: "280 [1]", at: later, timeZone: ZONE, intent: "fresh", seeded: false, outcome: "answered", topicKey: "aqi delhi",
    });
    const newClaim = insertRecordedClaim(db, {
      turnId: secondAssistant, entity: "iqair.com", attribute: "aqi delhi", value: "Delhi AQI is 280", quote: "Delhi AQI is 280",
      sourceUrl: "https://iqair.com/a", sourceDomain: "iqair.com", firstParty: false, observedAt: later,
      volatility: "live", trustS: 60, shelfS: 300, evidenceHash: "h2", evidenceNorm: "Delhi AQI is 280", evidenceKind: "snippet", topicKey: "aqi delhi",
    });
    db.prepare("UPDATE claims SET superseded_by = ? WHERE id = ?").run(newClaim, oldClaim);

    const follow = insertTurn(db, {
      threadId: "t1", role: "user", text: "of what?", at: new Date("2026-11-28T01:05:00.000Z"), timeZone: ZONE, intent: "followup", seeded: false, outcome: "answered", resolved: "AQI of Delhi",
    });
    insertTurn(db, {
      threadId: "t1", role: "assistant", text: "Delhi air quality", at: new Date("2026-11-28T01:05:00.000Z"), timeZone: ZONE, intent: "followup", seeded: false, outcome: "answered", resolved: "AQI of Delhi",
    });

    const result = truncateFromTurn(db, "t1", secondUser);
    expect(result.turns).toBe(4); // second user+assistant + follow user+assistant
    expect(result.claims).toBe(1);
    expect(result.restored).toBe(1);

    const left = db.prepare("SELECT id, role, text FROM turns WHERE thread_id = 't1' ORDER BY id").all() as Array<{ id: number; role: string; text: string }>;
    expect(left.map((row) => row.text)).toEqual(["AQI of Delhi", "312 [1]"]);
    expect(left[0]?.id).toBe(firstUser);

    const current = db.prepare("SELECT id, value, superseded_by FROM claims").all() as Array<{ id: number; value: string; superseded_by: number | null }>;
    expect(current).toHaveLength(1);
    expect(current[0]?.id).toBe(oldClaim);
    expect(current[0]?.superseded_by).toBeNull();
    expect(current[0]?.value).toContain("312");
    expect(claimsMatching(db, "aqi delhi")).toHaveLength(1);
    expect(follow).toBeGreaterThan(0);
  });

  it("edit via replaceTurnId rewinds memory then answers the new prompt", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    let t = Date.parse("2026-11-28T00:00:00.000Z");
    const clock: Clock = { now: () => new Date(t) };
    const search = (snippet: string): SearchClient => ({
      async search(): Promise<SearchResult> {
        return {
          ok: true, cached: false, creditsUsed: 1,
          hits: [{ url: "https://www.thehindu.com/a", title: "t", snippet, domain: "thehindu.com" }],
        };
      },
    });
    const speaker = async (role: string, messages: Array<{ content: string }> = []) => {
      if (role !== "speaker") return { ok: false as const };
      const line = messages.at(-1)?.content.match(/\[1\] ([^\n]+)/)?.[1];
      return line ? { ok: true as const, text: `${line} [1]` } : { ok: false as const };
    };
    const fetchDeps: FetchDeps = {
      lookupHost: async () => ["1.1.1.1"],
      fetchImpl: async () => new Response("no", { status: 403 }),
    };
    const run = async (message: string, snippet: string, replaceTurnId?: number) => {
      const events: CortexEvent[] = [];
      for await (const event of handleTurn(
        { message, threadId: "edit", timeZone: ZONE, replaceTurnId },
        { db, clock, search: search(snippet), fetchDeps, complete: speaker as never },
      )) events.push(event);
      t += 60_000;
      return events;
    };

    const first = await run("CM of Tamil Nadu", "M. K. Stalin is the Chief Minister of Tamil Nadu.");
    const done = first.find((event) => event.event === "done");
    expect(done && done.event === "done" && done.userTurnId).toBeTypeOf("number");
    const userTurnId = done && done.event === "done" ? done.userTurnId! : 0;
    await run("of what?", "unused"); // clarify — should not search; still creates turns
    expect((db.prepare("SELECT COUNT(*) AS n FROM turns").get() as { n: number }).n).toBeGreaterThanOrEqual(4);

    const edited = await run(
      "AQI of Delhi",
      "Delhi AQI is 312, which is Very Poor.",
      userTurnId,
    );
    expect(edited.some((event) => event.event === "truncated")).toBe(true);
    const texts = (db.prepare("SELECT role, text FROM turns WHERE thread_id = 'edit' ORDER BY id").all() as Array<{ role: string; text: string }>);
    expect(texts.some((row) => row.text.includes("Tamil Nadu"))).toBe(false);
    expect(texts.some((row) => row.text === "of what?")).toBe(false);
    expect(texts.filter((row) => row.role === "user").map((row) => row.text)).toEqual(["AQI of Delhi"]);
    expect(doneText(edited)).toContain("312");
  });
});

function doneText(events: CortexEvent[]): string {
  const done = events.find((event) => event.event === "done");
  return done && done.event === "done" ? done.text : "";
}
