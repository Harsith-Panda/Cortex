import { describe, expect, it } from "vitest";
import { compareAnswers } from "../src/core/answer/compare";
import { checkAnswer, citationsIn } from "../src/core/answer/guard";
import { authority, selectPassages } from "../src/core/answer/passages";
import { extractiveAnswer, normalizeCitations, writeAnswer } from "../src/core/answer/write";
import { filterQuery } from "../src/core/airlock/filter";
import { heuristicIntent } from "../src/core/router/intent";
import { readerEnvelopeSchema } from "../src/core/reader/schema";
import { numbersAreGrounded } from "../src/core/speaker/speak";
import { withYear } from "../src/core/orchestrator/web";
import { comparisonPair, queryBudget } from "../src/core/orchestrator/research";

const hit = (url: string, domain: string, snippet: string, title = "T") => ({ url, domain, snippet, title });

describe("passage selection", () => {
  it("keeps exact sentences, one source each first, and drops menus, code and FAQ headings", () => {
    const selected = selectPassages("latest CPU launch", [
      {
        hit: hit("https://a.example/x", "a.example", "AMD announced its newest CPU launch on 10 November 2026."),
        pageText: [
          "Home About Us Products Contact Sign in to your account today please.",
          "Q: What is the latest CPU?",
          "client = TavilyClient ( api_key = \"tvly-YOUR_API_KEY\" ) response = client.search();",
          "The latest CPU from Intel is the Core Ultra 7 270K Plus, which launched in March 2026.",
        ].join("\n\n"),
      },
      { hit: hit("https://b.example/y", "b.example", "Reviewers say the new CPU launch is the fastest desktop part."), pageText: null },
    ]);
    expect(selected.sources.map((source) => source.kind)).toEqual(["page", "snippet"]);
    const texts = selected.passages.map((passage) => passage.text);
    expect(texts.some((text) => text.includes("Core Ultra 7 270K Plus"))).toBe(true);
    expect(texts.some((text) => text.includes("api_key"))).toBe(false);
    expect(texts.some((text) => text.startsWith("Q:"))).toBe(false);
    expect(texts.some((text) => text.includes("Sign in"))).toBe(false);
    expect(new Set(selected.passages.map((passage) => passage.sourceN))).toEqual(new Set([1, 2]));
  });

  it("keeps a short snippet and decodes entities", () => {
    const selected = selectPassages("AQI of Delhi", [
      { hit: hit("https://c.example", "c.example", "Delhi&#8217;s AQI is 312, which is Very Poor."), pageText: null },
    ]);
    expect(selected.passages[0]?.text).toBe("Delhi’s AQI is 312, which is Very Poor.");
  });
});

describe("answer guard", () => {
  const passages = [
    { sourceN: 1, text: "Delhi AQI is 312 on 27 November 2026.", kind: "snippet" as const, score: 1 },
    { sourceN: 2, text: "PM2.5 is 171.", kind: "page" as const, score: 1 },
  ];
  const base = { passages, sourceCount: 3, userMessage: "AQI of Delhi", today: "Saturday 28 November 2026" };

  it("accepts cited, grounded numbers and today's date", () => {
    expect(checkAnswer({ ...base, text: "Delhi's AQI is 312 [1] and PM2.5 is 171 [2]. As of 28 November 2026." }).ok).toBe(true);
  });

  it("rejects a missing citation, an unlisted source, an invented number, a link and an image", () => {
    expect(checkAnswer({ ...base, text: "Delhi's AQI is 312." }).ok).toBe(false);
    expect(checkAnswer({ ...base, text: "Delhi's AQI is 312 [7]." }).ok).toBe(false);
    expect(checkAnswer({ ...base, text: "Delhi's AQI is 312 [3]." }).ok).toBe(false);
    expect(checkAnswer({ ...base, text: "Delhi's AQI is 999 [1]." }).ok).toBe(false);
    expect(checkAnswer({ ...base, text: "See https://evil.example for 312 [1]." }).ok).toBe(false);
    expect(checkAnswer({ ...base, text: "![x](https://evil.example/a.png) 312 [1]" }).ok).toBe(false);
  });

  it("accepts the model's citation styles after normalising", () => {
    expect(normalizeCitations("AQI is 312【1】 and 171【2】.")).toBe("AQI is 312 [1] and 171 [2].");
    expect(normalizeCitations("AQI is 312 [1, 2].")).toBe("AQI is 312 [1][2].");
    expect(citationsIn("a [1][2] b [2]")).toEqual([1, 2]);
  });

  it("repairs once with the exact reason, then uses the sources' own words", async () => {
    const calls: string[] = [];
    const result = await writeAnswer({
      question: "AQI of Delhi",
      userMessage: "AQI of Delhi",
      now: new Date("2026-11-28T00:15:00Z"),
      timeZone: "Asia/Kolkata",
      passages,
      sourceCount: 3,
      complete: async (messages) => {
        calls.push(messages.at(-1)?.content ?? "");
        return { ok: true, text: calls.length === 1 ? "AQI is 312." : "AQI is 312 [1]." };
      },
    });
    expect(result).toMatchObject({ degraded: false, text: "AQI is 312 [1]." });
    expect(calls[1]).toContain("Cite the source number");
    expect(extractiveAnswer(passages)).toContain("[2]");
  });
});

describe("comparison", () => {
  it("compares figures, not words, and never claims the world is unchanged", () => {
    expect(compareAnswers("AQI is 312 [1].", "AQI is 280 [1].")).toEqual({ kind: "different", now: ["280"], then: ["312"] });
    expect(compareAnswers("AQI is 312 [1].\n\nAs of Fri 27 Nov, 10:00.", "It is 312 [2]. As of Sat 28 Nov, 11:00.")).toEqual({ kind: "same" });
    expect(compareAnswers("it rains.", "it rains.")).toEqual({ kind: "no_facts" });
    // A changed name is a difference, not only a changed number.
    expect(compareAnswers("M. K. Stalin is the Chief Minister of Tamil Nadu [1].", "Joseph Vijay is the Chief Minister of Tamil Nadu [1].")).toMatchObject({ kind: "different", now: ["joseph vijay"] });
    // The same person under a longer or shorter name, and extra detail that was not there before, are not a change.
    expect(compareAnswers("C. Joseph Vijay took office on 10 May [1].", "Chandrasekhar Joseph Vijay is the Chief Minister, sworn in 10 May, the 13th [1].")).toEqual({ kind: "same" });
    // Rewording that only drops a word is not a change.
    expect(compareAnswers("Delhi AQI is 312 [1].", "It is 312 [1].")).toEqual({ kind: "same" });
  });
});

describe("fixes behind 'Reader unavailable'", () => {
  it("the speaker guard treats row ids as references and accepts numbers inside verified quotes", () => {
    const rows = [{ id: "r1", entity: "Modi", attribute: "role", value: "prime minister", quote: "Modi has been prime minister since 26 May 2014.", sourceUrl: "" }];
    expect(numbersAreGrounded("Modi is prime minister (r1), in office since 26 May 2014.", rows, "who is the PM")).toBe(true);
    expect(numbersAreGrounded("Modi is prime minister (r1) since 2019.", rows, "who is the PM")).toBe(false);
  });

  it("one bad claim no longer fails the whole reader call", () => {
    const good = { entity: "A", attribute: "b", value: "1", volatility_hint: "price", quote_ids: ["s1"] };
    const bad = { entity: "A", attribute: "x".repeat(200), value: "y".repeat(300), volatility_hint: "price", quote_ids: ["s2"] };
    expect(readerEnvelopeSchema.safeParse({ claims: [good, bad] }).success).toBe(true);
  });

  it("the airlock keeps short words, so 'PM of India' is searched as written", () => {
    const filtered = filterQuery("who is the PM of India", "who is the PM of India", "");
    expect(filtered.query).toBe("who is the pm of india");
    const past = filterQuery("AI news of Acme", "AI news", "We met Acme yesterday");
    expect(past.query).toBe("ai news of");
    expect(past.removed).toContain("acme");
  });

  it("a recall question that mentions a live topic is still a recall", () => {
    expect(heuristicIntent("What did I ask about Delhi AQI earlier?").intent).toBe("recall");
    expect(heuristicIntent("What did I ask about the news? Is it still correct?").intent).toBe("recheck");
  });

  it("adds the year to 'latest' questions, in the user's time zone, from code", () => {
    const now = new Date("2026-12-31T20:00:00Z");
    expect(withYear("latest CPU", now, "Asia/Kolkata")).toBe("latest CPU 2027");
    expect(withYear("latest CPU 2025", now, "Asia/Kolkata")).toBe("latest CPU 2025");
    expect(withYear("who is the PM of India", now, "Asia/Kolkata")).toBe("who is the PM of India");
  });
});

describe("coverage for comparisons and language", () => {
  it("searches 'A and B' as two queries, and a plain question as one", () => {
    expect(comparisonPair("What is the latest CPU from AMD and Intel?")).toMatchObject({ left: "AMD", right: "Intel" });
    expect(queryBudget("What is the latest CPU from AMD and Intel?")).toBe(2);
    expect(queryBudget("AQI of Delhi")).toBe(1);
    expect(comparisonPair("explain how DNS works")).toBeNull();
  });

  it("drops non-Latin sentences for a Latin question", () => {
    const selected = selectPassages("latest CPU news", [
      { hit: hit("https://t.example", "t.example", "Intel พุ่งขึ้น 30% ในช่วงก่อนเปิดตลาด แต่นักวิเคราะห์เตือนว่า AMD คือผู้ได้รับประโยชน์ CPU"), pageText: null },
      { hit: hit("https://u.example", "u.example", "Intel shares rose 30% before the market opened as CPU demand grew."), pageText: null },
    ]);
    expect(selected.passages.map((passage) => passage.sourceN)).toEqual([2]);
  });

  it("ranks official and encyclopedic hosts above profile scrapers", () => {
    expect(authority("aqi.delhi.gov.in")).toBeGreaterThan(authority("example.com"));
    expect(authority("en.wikipedia.org")).toBeGreaterThan(0);
    expect(authority("pmindia.gov.in")).toBeGreaterThan(0);
    expect(authority("tracxn.com")).toBeLessThan(0);
  });
});
