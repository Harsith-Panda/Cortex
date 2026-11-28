import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fixedClock } from "../src/core/time/clock";
import { resolveTimePhrase } from "../src/core/time/resolve";
import { insertClaim, insertTurn, recallClaims, recallTurns } from "../src/core/ledger/recall";
import { openLedger, schemaVersion } from "../src/core/ledger/db";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("ledger schema", () => {
  it("migrates once and creates the FTS tables", () => {
    const db = openLedger(":memory:");
    const names = db
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') ORDER BY name")
      .all() as Array<{ name: string }>;
    expect(names.map((row) => row.name)).toEqual(
      expect.arrayContaining([
        "turns",
        "claims",
        "probes",
        "search_cache",
        "usage",
        "entities",
        "turns_fts",
        "claims_fts",
        "schema_migrations",
      ]),
    );
    expect(schemaVersion(db)).toBe(4);
    db.close();
  });

  it("applies the migration only once on a file database", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cortex-ledger-"));
    dirs.push(dir);
    const file = path.join(dir, "cortex.db");
    const first = openLedger(file);
    insertTurn(first, {
      threadId: "t1",
      role: "user",
      text: "Postgres hosting",
      at: new Date("2026-11-24T08:00:00.000Z"),
      timeZone: "Asia/Kolkata",
      intent: "fresh",
      seeded: false,
    });
    first.close();

    const second = openLedger(file);
    expect(schemaVersion(second)).toBe(4);
    expect(recallTurns(second, { topic: "Postgres" })).toHaveLength(1);
    second.close();
  });
});

describe("recall", () => {
  it("returns seeded turns inside a date window and matches topic", () => {
    const db = openLedger(":memory:");
    insertTurn(db, {
      threadId: "demo",
      role: "user",
      text: "On Monday we shortlisted 5 CRM tools",
      at: new Date("2026-11-23T06:30:00.000Z"),
      timeZone: "Asia/Kolkata",
      intent: "fresh",
      seeded: true,
    });
    insertTurn(db, {
      threadId: "demo",
      role: "user",
      text: "Last Tuesday I asked about Postgres hosting",
      at: new Date("2026-11-24T06:30:00.000Z"),
      timeZone: "Asia/Kolkata",
      intent: "fresh",
      seeded: true,
    });
    insertTurn(db, {
      threadId: "demo",
      role: "assistant",
      text: "The weather in Lisbon is mild",
      at: new Date("2026-12-01T06:30:00.000Z"),
      timeZone: "Asia/Kolkata",
      intent: "fresh",
      seeded: false,
    });

    const [monday] = resolveTimePhrase("Monday", fixedClock("2026-11-27T12:00:00.000Z"), "Asia/Kolkata");
    expect(monday).toBeDefined();
    const onMonday = recallTurns(db, {
      threadId: "demo",
      startDate: monday!.startDate,
      endDate: monday!.endDate,
    });
    expect(onMonday.map((turn) => turn.text)).toEqual(["On Monday we shortlisted 5 CRM tools"]);
    expect(onMonday[0]?.seeded).toBe(true);
    expect(onMonday[0]?.localDate).toBe("2026-11-23");

    const week = recallTurns(db, {
      threadId: "demo",
      startDate: "2026-11-23",
      endDate: "2026-11-24",
      topic: "Postgres",
    });
    expect(week.map((turn) => turn.localDate)).toEqual(["2026-11-24"]);

    expect(recallTurns(db, { threadId: "demo", topic: "CRM" })[0]?.seeded).toBe(true);
    expect(recallTurns(db, { threadId: "other", topic: "Postgres" })).toEqual([]);
    const either = recallTurns(db, { topic: 'Postgres" OR weather' }).map((turn) => turn.text);
    expect(either).toEqual(expect.arrayContaining(["Last Tuesday I asked about Postgres hosting", "The weather in Lisbon is mild"]));
    db.close();
  });

  it("follows turn edits in the full-text index", () => {
    const db = openLedger(":memory:");
    const id = insertTurn(db, {
      threadId: "demo",
      role: "user",
      text: "Postgres hosting price",
      at: new Date("2026-11-24T06:30:00.000Z"),
      timeZone: "UTC",
      intent: "recall",
      seeded: false,
    });
    db.prepare("UPDATE turns SET text = ? WHERE id = ?").run("Redis hosting price", id);
    expect(recallTurns(db, { topic: "Postgres" })).toEqual([]);
    expect(recallTurns(db, { topic: "Redis" })[0]?.text).toBe("Redis hosting price");
    db.close();
  });

  it("finds a claim by the words in its quote", () => {
    const db = openLedger(":memory:");
    const turnId = insertTurn(db, {
      threadId: "demo",
      role: "assistant",
      text: "Neon starts at $19",
      at: new Date("2026-11-24T06:30:00.000Z"),
      timeZone: "UTC",
      intent: "fresh",
      seeded: true,
    });
    insertClaim(db, {
      turnId,
      entity: "Neon",
      attribute: "price",
      value: "$19",
      quote: "Launch plan starts at $19 per month",
      observedAt: new Date("2026-11-24T06:30:00.000Z"),
    });
    expect(recallClaims(db, { topic: "Launch" }).map((claim) => claim.value)).toEqual(["$19"]);
    expect(recallClaims(db, { topic: "weather" })).toEqual([]);
    db.close();
  });
});
