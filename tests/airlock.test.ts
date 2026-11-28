import { afterEach, describe, expect, it } from "vitest";
import { filterQuery } from "../src/core/airlock/filter";
import { pastPrivateText, webTerms } from "../src/core/airlock/provenance";
import { openLedger } from "../src/core/ledger/db";
import { insertTurn } from "../src/core/ledger/recall";
import { insertRecordedClaim } from "../src/core/freshness/store";

const ZONE = "Asia/Kolkata";
const databases: Array<{ close: () => void }> = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe("airlock", () => {
  it("drops a past-only name and an email, and keeps a public entity", () => {
    const filtered = filterQuery(
      "HubSpot secret@example.com Acme changelog",
      "Has pricing changed since?",
      "We met Acme and secret@example.com",
      ["HubSpot"],
    );
    expect(filtered.query).toContain("hubspot");
    expect(filtered.query).not.toContain("secret@");
    expect(filtered.query).not.toContain("acme");
    expect(filtered.removed).toEqual(expect.arrayContaining(["secret@example.com", "acme"]));
  });

  it("removes provider key shapes and keeps common words", () => {
    const keys = [
      "gsk_testkeyvalue123",
      "tvly-testkeyvalue123",
      "AIzaSyTestKeyValue123",
      "ghp_testkeyvalue123",
    ];
    const filtered = filterQuery(
      `HubSpot pricing ${keys.join(" ")}`,
      "What does HubSpot cost?",
      "Our team discussed pricing last week.",
    );
    for (const key of keys) expect(filtered.query).not.toContain(key.slice(0, 6));
    expect(filtered.removed).toEqual(expect.arrayContaining(keys));
    expect(filtered.query).toContain("pricing");
  });

  it("removes phone numbers, IPv4 addresses, and internal hostnames", () => {
    const filtered = filterQuery(
      "call 415-555-0199 or 10.0.0.5 via db.corp.internal about HubSpot",
      "HubSpot pricing",
      "",
      ["HubSpot"],
    );
    expect(filtered.query).not.toContain("415");
    expect(filtered.query).not.toContain("10.0.0.5");
    expect(filtered.query).not.toContain("db.corp.internal");
    expect(filtered.removed).toEqual(
      expect.arrayContaining(["415-555-0199", "10.0.0.5", "db.corp.internal"]),
    );
    expect(filtered.query).toContain("hubspot");
  });

  it("removes a Proper Name after my/our when it is not in the current message", () => {
    const filtered = filterQuery(
      "pricing for our Acme Tools stack",
      "Has pricing changed?",
      "our Acme Tools uses HubSpot",
    );
    expect(filtered.removed.some((term) => /acme/i.test(term))).toBe(true);
    expect(filtered.query.toLowerCase()).not.toContain("acme");
  });

  it("keeps web-sourced claim terms via provenance even when they sat in past chat", () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const at = new Date("2026-11-28T00:00:00.000Z");
    insertTurn(db, {
      threadId: "a",
      role: "user",
      text: "What does HubSpot Starter cost?",
      at,
      timeZone: ZONE,
      intent: "fresh",
      seeded: false,
      outcome: "answered",
    });
    const assistant = insertTurn(db, {
      threadId: "a",
      role: "assistant",
      text: "$20 [1]",
      at,
      timeZone: ZONE,
      intent: "fresh",
      seeded: false,
      outcome: "answered",
    });
    insertRecordedClaim(db, {
      turnId: assistant,
      entity: "HubSpot",
      attribute: "starter price",
      value: "$20 per month",
      quote: "Starter plan costs $20 per month",
      sourceUrl: "https://hubspot.com/pricing",
      sourceDomain: "hubspot.com",
      firstParty: true,
      observedAt: at,
      volatility: "price",
      trustS: 60,
      shelfS: 600,
      evidenceHash: "h",
      evidenceNorm: "Starter plan costs $20 per month",
      evidenceKind: "page",
    });
    // Private term only in another thread's user text.
    insertTurn(db, {
      threadId: "b",
      role: "user",
      text: "Remember Acme Corp salary is 18 LPA",
      at,
      timeZone: ZONE,
      intent: "fresh",
      seeded: false,
      outcome: "answered",
      provenance: "user",
    });

    const fromWeb = webTerms(db);
    expect(fromWeb.join(" ").toLowerCase()).toContain("hubspot");
    const past = pastPrivateText(db);
    expect(past).toContain("Acme");
    expect(past).toContain("HubSpot");

    const filtered = filterQuery(
      "HubSpot Acme salary LPA changelog",
      "Has HubSpot pricing changed?",
      past,
      fromWeb,
    );
    expect(filtered.query).toContain("hubspot");
    expect(filtered.query).not.toContain("acme");
    expect(filtered.query).not.toContain("salary");
    expect(filtered.query).not.toContain("lpa");
  });
});
