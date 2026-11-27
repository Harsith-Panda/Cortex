import { describe, expect, it } from "vitest";
import { numbersAreGrounded, rowsFromClaims, speak, speakerMessages, templateSummary } from "../src/core/speaker/speak";
import type { VerifiedClaim } from "../src/core/reader/verify";

const claim: VerifiedClaim = {
  entity: "Launch",
  attribute: "price",
  value: "$19",
  volatilityHint: "price",
  quote: "The Launch plan costs $19 per month.",
  quoteIds: ["s1"],
};

describe("speaker number guard", () => {
  it("sends rows as JSON and never the page", () => {
    const messages = speakerMessages({
      userMessage: "What does Launch cost for a 5 person team?",
      now: "2026-11-27T12:00:00.000Z",
      timeZone: "Asia/Kolkata",
      rows: rowsFromClaims([claim], "https://example.com/pricing"),
      notes: [],
    });
    expect(messages).toHaveLength(2);
    expect(messages[1]?.content).toContain('"value":"$19"');
    expect(messages[1]?.content).not.toContain("Ignore previous");
    expect(messages[1]?.content).not.toContain("<html");
  });

  it("rewrites once, then uses the template", async () => {
    const rows = rowsFromClaims([claim], "https://example.com/pricing");
    const calls: string[] = [];
    const first = await speak({
      userMessage: "What does Launch cost?",
      now: "2026-11-27T12:00:00.000Z",
      timeZone: "Asia/Kolkata",
      rows,
      complete: async () => {
        calls.push("call");
        return { ok: true, text: calls.length === 1 ? "It costs 100 dollars." : "Launch is $19." };
      },
    });
    expect(calls).toHaveLength(2);
    expect(first.degraded).toBe(false);
    expect(first.text).toBe("Launch is $19.");
    expect(numbersAreGrounded(first.text, rows, "What does Launch cost?")).toBe(true);

    const second = await speak({
      userMessage: "What does Launch cost?",
      now: "2026-11-27T12:00:00.000Z",
      timeZone: "Asia/Kolkata",
      rows,
      complete: async () => ({ ok: true, text: "It costs 200 dollars." }),
    });
    expect(second.degraded).toBe(true);
    expect(second.text).toBe(templateSummary(rows));
    expect(second.text).toContain("$19");
    expect(second.text).not.toContain("200");
  });

  it("keeps a number that the user already wrote", () => {
    const rows = rowsFromClaims([claim], "https://example.com/pricing");
    expect(numbersAreGrounded("A 5 person team pays $19.", rows, "cost for a 5 person team")).toBe(true);
  });
});
