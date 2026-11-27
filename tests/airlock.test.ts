import { describe, expect, it } from "vitest";
import { filterQuery } from "../src/core/airlock/filter";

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
});