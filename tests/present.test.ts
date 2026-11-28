import { describe, expect, it } from "vitest";
import { publish } from "../src/core/orchestrator/rows";
import { fixtureReply } from "../src/web/lib/fixture";
import { answerMotionMs, countWords } from "../src/web/lib/motion";
import { describeMiss } from "../src/core/orchestrator/norecord";
import { degradedLine, presentReply, presentRow, redactionParts } from "../src/web/lib/present";
import { relativeTime, threadTitle } from "../src/web/lib/when";

describe("card measures", () => {
  it("clamps age to the shelf and leaves verdictAt null until a probe", () => {
    const row = publish({
      id: "c1",
      entity: "Pro",
      attribute: "price",
      value: "$25",
      quote: null,
      sourceUrl: null,
      zone: "green",
      asOf: null,
      verdict: null,
      seeded: false,
      kind: "figure",
      residualRisk: false,
      ageS: 1_000,
      trustS: 600,
      shelfS: 800,
    });
    expect(row.age).toBe(1);
    expect(row.verdictAt).toBeNull();
    expect(row.priorValue).toBeNull();
  });
});

describe("entry view", () => {
  it("renders a mocked ledger turn without deciding zones itself", () => {
    const view = presentReply(fixtureReply(), "2026-11-28T03:50:00.000Z", "Asia/Kolkata");
    expect(view.shape).toBe("ledger");
    expect(view.lead).toContain("$25/month");
    expect(view.rows.map((row) => row.stamp?.text)).toEqual(["CHANGED", "CONFIRMED", "UNVERIFIED"]);
    expect(view.rows[0]?.struck).toBe(true);
    expect(view.rows[0]?.prior).toBe("$20/mo");
    expect(view.rows[2]?.dashed).toBe(true);
    expect(view.rows[1]?.shelf?.caption).toBe("Trusted 10 min · re-checked after 7 days");
    expect(view.footer).toContain("live");
    expect(view.sources[0]?.line).toContain("supabase.com");
    expect(view.work?.line).toContain("Searched 1");
    expect(view.mark?.label).toBe("stale");
    expect(view.airlock.some((part) => part.bar)).toBe(true);
    expect(view.airlock.map((part) => part.text).join("")).not.toContain("acme-internal");
    expect(view.demoLine).toBe("Demo history: illustrative values, not captured from the page.");
    const words = countWords(`${view.lead} ${view.body}`);
    expect(answerMotionMs({
      rows: view.rows.length,
      changed: view.rows.some((row) => row.struck),
      words,
      redaction: true,
      reink: false,
      reduced: false,
    })).toBe(530);
    expect(answerMotionMs({ rows: 3, changed: true, words, redaction: true, reink: true, reduced: false })).toBe(530);
    expect(answerMotionMs({ rows: 40, changed: false, words: 200, redaction: false, reink: false, reduced: false })).toBeLessThanOrEqual(1200);
    expect(answerMotionMs({ rows: 3, changed: true, words, redaction: true, reink: false, reduced: true })).toBe(0);
  });

  it("maps a busy narrative model onto the degraded strip and a dated miss onto no-record", () => {
    const degraded = presentReply(fixtureReply("degraded"), "2026-11-28T03:50:00.000Z", "Asia/Kolkata");
    expect(degraded.degraded).toBe("Narrative model busy: showing verified facts now.");
    expect(degradedLine("The reader model is busy or out of free quota. Answering from the search results directly.")).toContain("reader model");
    const missing = presentReply(fixtureReply("norecord"), "2026-11-28T03:50:00.000Z", "Asia/Kolkata");
    expect(missing.lead).toBe("");
    expect(missing.noRecord).toEqual({ for: "Thu 1 Jan", looked: "1 Jan", nearest: "Fri 27 Nov" });
    expect(describeMiss(
      [{ phrase: "Monday", reading: "", startDate: "2026-11-23", endDate: "2026-11-23" }, { phrase: "Monday", reading: "", startDate: "2026-11-25", endDate: "2026-11-25" }],
      [{ id: 1, threadId: "t", role: "user", text: "hi", utcTs: "", timeZone: "UTC", localDate: "2026-11-21", intent: null, seeded: false, outcome: null, provenance: "recorded", topicKey: null, resolved: null }],
    )).toMatchObject({ for: "Mon 23 Nov", looked: "23-25 Nov", nearest: "Sat 21 Nov" });
    expect(relativeTime("2026-11-28T03:00:00.000Z", new Date("2026-11-28T03:50:00.000Z"))).toBe("50 min");
    expect(threadTitle("a".repeat(80))).toHaveLength(72);
    expect(threadTitle("  Postgres   hosting ")).toBe("Postgres hosting");
  });

  it("bars a private term without leaving it in the line", () => {
    const parts = redactionParts("supabase pro plan acme-internal pricing", ["acme-internal"]);
    expect(parts.filter((part) => part.bar)).toHaveLength(1);
    expect(parts.map((part) => part.text).join("")).toBe("supabase pro plan  pricing");
  });

  it("keeps the ink ratio that the server already computed", () => {
    const view = presentRow({
      id: "c9",
      entity: "AQI",
      attribute: "Delhi",
      value: "312",
      quote: "Delhi AQI is 312.",
      sourceUrl: "https://aqi.in/delhi",
      zone: "green",
      asOf: "00:15",
      verdict: "served",
      seeded: false,
      kind: "figure",
      residualRisk: false,
      age: 0.25,
      ageS: 100,
      trustS: 0,
      shelfS: 400,
      verdictAt: null,
      party: "third",
    }, "Asia/Kolkata");
    expect(view.age).toBe(0.25);
    expect(view.stamp?.text).toBe("SERVED");
  });
});
