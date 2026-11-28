import { describe, expect, it } from "vitest";
import { blindCases } from "../evals/cases/blind";
import {
  liveSecrets,
  median,
  modelWords,
  numbersIn,
  redactSecrets,
  requireLiveKeys,
  runLiveTurn,
  type LiveRuntime,
} from "../evals/lib/live";
import { runSuite } from "../evals/lib/runner";
import { scriptedSearch, speakerEcho } from "../evals/lib/turn";
import { openLedger } from "../src/core/ledger/db";
import { fixedClock } from "../src/core/time/clock";
import { loadEnv } from "../src/server/env";

const env = loadEnv({ GROQ_API_KEY: "groq-secret", TAVILY_API_KEY: "tavily-secret", GEMINI_API_KEY: "gem-secret", EXA_API_KEY: "exa-secret" });

describe("live eval helpers", () => {
  it("redacts exact secret values and keeps the rest of the text", () => {
    const text = "key=groq-secret and tavily-secret but not secret";
    expect(redactSecrets(text, liveSecrets(env))).toBe("key=[redacted] and [redacted] but not secret");
  });

  it("does not treat empty keys as secrets", () => {
    expect(liveSecrets(loadEnv({}))).toEqual([]);
    expect(requireLiveKeys(loadEnv({}))).toMatch(/GROQ_API_KEY/);
    expect(requireLiveKeys(loadEnv({ GROQ_API_KEY: "g", TAVILY_API_KEY: "t" }))).toBeNull();
  });

  it("uses a true median for odd and even samples", () => {
    expect(median([9, 1, 5])).toBe(5);
    expect(median([9, 1, 5, 7])).toBe(6);
    expect(median([])).toBe(0);
  });

  it("strips code-written prefixes before checking model numbers", () => {
    expect(modelWords("As of Tue 28 Nov 2026\nThe plan costs $19 [1]")).toBe("The plan costs $19 [1]");
    expect(numbersIn("v2.1, $1,200 and [7]")).toEqual(["2.1", "1200", "7"]);
  });

  it("records case meta in the suite result", async () => {
    const suite = await runSuite("meta-probe", [{
      id: "m1",
      title: "meta is saved",
      layer: "L3",
      run: () => [{ name: "ok", ok: true }],
      meta: () => ({ hash: "abc123" }),
    }]);
    expect(suite.cases[0]?.meta).toEqual({ hash: "abc123" });
  });

  it("timestamps card and token events on a live-shaped turn", async () => {
    const db = openLedger(":memory:");
    try {
      const runtime: LiveRuntime = {
        env,
        clock: fixedClock("2026-11-28T12:00:00.000Z"),
        db,
        search: scriptedSearch(),
        complete: speakerEcho(),
        counter: { calls: 0, queries: [], llmCalls: 0, llmFailures: 0 },
      };
      const record = await runLiveTurn(runtime, {
        message: "hello",
        threadId: "live-timing",
        timeZone: "Asia/Kolkata",
      });
      expect(record.answer.length).toBeGreaterThan(0);
      expect(record.timings.totalMs).toBeGreaterThanOrEqual(0);
      expect(record.timings.firstTokenMs).not.toBeNull();
      expect(record.events.some((event) => event.event === "done")).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe("blind live set", () => {
  it("runs every case against live-shaped events without throwing", async () => {
    const db = openLedger(":memory:");
    try {
      const runtime: LiveRuntime = {
        env,
        clock: fixedClock("2026-11-28T12:00:00.000Z"),
        db,
        search: scriptedSearch(),
        complete: speakerEcho(),
        counter: { calls: 0, queries: [], llmCalls: 0, llmFailures: 0 },
      };
      for (const item of blindCases()) {
        const records = [];
        for (const prompt of item.turns) {
          records.push(await runLiveTurn(runtime, { message: prompt, threadId: item.threadId, timeZone: "Asia/Kolkata" }));
        }
        const checks = item.check({ records, queries: runtime.counter.queries });
        expect(checks.length).toBeGreaterThan(0);
        for (const check of checks) expect(typeof check.ok).toBe("boolean");
      }
    } finally {
      db.close();
    }
  });

  it("passes the two defects the live run found, using replay doubles", async () => {
    const db = openLedger(":memory:");
    try {
      const runtime: LiveRuntime = {
        env,
        clock: fixedClock("2026-11-28T12:00:00.000Z"),
        db,
        search: scriptedSearch(),
        complete: speakerEcho(),
        counter: { calls: 0, queries: [], llmCalls: 0, llmFailures: 0 },
      };
      for (const id of ["B08-shortlist-recheck", "B09-chitchat"]) {
        const item = blindCases().find((candidate) => candidate.id === id)!;
        const records = [];
        for (const prompt of item.turns) {
          records.push(await runLiveTurn(runtime, { message: prompt, threadId: item.threadId, timeZone: "Asia/Kolkata" }));
        }
        const checks = item.check({ records, queries: runtime.counter.queries });
        expect(checks.every((check) => check.ok)).toBe(true);
      }
    } finally {
      db.close();
    }
  });

  it("is frozen, unique and falsifiable", () => {
    const cases = blindCases();
    expect(cases.length).toBe(12);
    expect(new Set(cases.map((item) => item.id)).size).toBe(cases.length);
    for (const item of cases) {
      const checks = item.check({ records: [], queries: [] });
      expect(checks.length).toBeGreaterThan(0);
      for (const check of checks) {
        expect(typeof check.ok).toBe("boolean");
        expect(check.name.length).toBeGreaterThan(0);
      }
    }
  });
});
