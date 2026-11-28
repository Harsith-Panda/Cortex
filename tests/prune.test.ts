import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { openLedger } from "../src/core/ledger/db";
import { pruneLedgerIfNeeded } from "../src/core/ledger/prune";
import { insertTurn } from "../src/core/ledger/recall";
import { insertRecordedClaim } from "../src/core/freshness/store";
import { WINDOWS } from "../src/core/freshness/volatility";
import { seedDemo } from "../src/server/demo";
import { fixedClock } from "../src/core/time/clock";

const ZONE = "Asia/Kolkata";
const databases: Array<{ close: () => void; path: string }> = [];

function liveBytes(db: DatabaseSync): number {
  const page = db.prepare("PRAGMA page_size").get() as { page_size: number | string };
  const count = db.prepare("PRAGMA page_count").get() as { page_count: number | string };
  const free = db.prepare("PRAGMA freelist_count").get() as { freelist_count: number | string };
  return Math.max(0, Number(count.page_count) - Number(free.freelist_count)) * Number(page.page_size);
}

function count(db: DatabaseSync, sql: string): number {
  return (db.prepare(sql).get() as { n: number }).n;
}

afterEach(() => {
  for (const item of databases.splice(0)) item.close();
});

describe("pruneLedgerIfNeeded", () => {
  it("keeps seeded demo, drops oldest non-seeded turns, and stops on live bytes even if the file stays large", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cortex-prune-"));
    const dbPath = path.join(dir, "cortex.db");
    const db = openLedger(dbPath);
    databases.push({ close: () => db.close(), path: dbPath });
    const clock = fixedClock("2026-11-28T12:00:00.000Z");
    expect(seedDemo(db, clock, ZONE)).toBe(true);

    for (let i = 0; i < 80; i += 1) {
      const turnId = insertTurn(db, {
        threadId: `t${i}`,
        role: "assistant",
        text: `padding claim ${i} ${"x".repeat(200)}`,
        at: new Date(Date.UTC(2026, 10, 1) + i * 60_000),
        timeZone: ZONE,
        intent: "fresh",
        seeded: false,
      });
      insertRecordedClaim(db, {
        turnId,
        entity: `Entity${i}`,
        attribute: "note",
        value: "y".repeat(180),
        quote: "z".repeat(180),
        sourceUrl: `https://example.com/${i}`,
        sourceDomain: "example.com",
        firstParty: false,
        observedAt: new Date(Date.UTC(2026, 10, 1) + i * 60_000),
        volatility: "stable",
        trustS: WINDOWS.stable.trustS,
        shelfS: WINDOWS.stable.shelfS,
        evidenceHash: null,
        evidenceNorm: null,
      });
    }

    const fileBefore = statSync(dbPath).size;
    const logicalBefore = liveBytes(db);
    // Just under the current size: enough to trigger pruning without needing to delete everything.
    const cap = logicalBefore - 1_000;
    expect(logicalBefore).toBeGreaterThan(cap);
    expect(fileBefore).toBeGreaterThan(cap);
    const nonSeededBefore = count(db, "SELECT COUNT(*) AS n FROM turns WHERE seeded = 0");

    const result = pruneLedgerIfNeeded(db, dbPath, cap);
    expect(result).not.toBeNull();
    expect(result!.beforeBytes).toBe(logicalBefore);
    expect(result!.removedTurns).toBeGreaterThan(0);
    expect(result!.removedClaims).toBeGreaterThan(0);
    expect(result!.afterBytes).toBe(liveBytes(db));
    expect(result!.afterBytes).toBeLessThanOrEqual(Math.floor(cap * 0.75));

    // No VACUUM: the file keeps its high-water size, which is fine because free pages are reused.
    expect(statSync(dbPath).size).toBeGreaterThan(cap);
    const nonSeededAfter = count(db, "SELECT COUNT(*) AS n FROM turns WHERE seeded = 0");
    expect(nonSeededAfter).toBeLessThan(nonSeededBefore);
    expect(count(db, "SELECT COUNT(*) AS n FROM turns WHERE seeded = 1")).toBeGreaterThan(0);

    // A second call must not prune again just because the on-disk file is still above the cap.
    const again = pruneLedgerIfNeeded(db, dbPath, cap);
    const logicalAgain = liveBytes(db);
    expect(again).toEqual({
      beforeBytes: logicalAgain,
      afterBytes: logicalAgain,
      removedTurns: 0,
      removedClaims: 0,
    });
    expect(count(db, "SELECT COUNT(*) AS n FROM turns WHERE seeded = 0")).toBe(nonSeededAfter);
  });

  it("is a no-op under the cap", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cortex-prune-"));
    const dbPath = path.join(dir, "tiny.db");
    const db = openLedger(dbPath);
    databases.push({ close: () => db.close(), path: dbPath });
    const logical = liveBytes(db);
    const result = pruneLedgerIfNeeded(db, dbPath, logical + 100_000);
    expect(result).toEqual({ beforeBytes: logical, afterBytes: logical, removedTurns: 0, removedClaims: 0 });
  });

  it("does not prune an in-memory ledger", () => {
    const db = openLedger(":memory:");
    databases.push({ close: () => db.close(), path: ":memory:" });
    expect(pruneLedgerIfNeeded(db, ":memory:", 1)).toBeNull();
  });
});
