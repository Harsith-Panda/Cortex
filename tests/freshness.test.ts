import { afterEach, describe, expect, it } from "vitest";
import { insertTurn } from "../src/core/ledger/recall";
import { openLedger } from "../src/core/ledger/db";
import { classifyVolatility, VOLATILITY, WINDOWS } from "../src/core/freshness/volatility";
import { asOfStamp, freshnessDecision, zoneAt } from "../src/core/freshness/zone";
import { isFirstParty, registrableDomain } from "../src/core/freshness/party";
import { locateEvidence } from "../src/core/freshness/region";
import { probeClaim, type ProbeTarget } from "../src/core/freshness/probe";
import { insertRecordedClaim, persistProbe } from "../src/core/freshness/store";
import { verdictForNewSince, verdictFromProbe, type ProbeFacts } from "../src/core/freshness/verdict";
import { fetchPage } from "../src/search/fetch";
import { startFixtureServer, type FixtureServer } from "../evals/fixture-server/server";

const QUOTE = "The Launch plan costs $19 per month.";
const NEXT = "The Launch plan costs $29 per month.";
const PAGE = (sentence: string) => `<p>${sentence}</p>`;
const servers: FixtureServer[] = [];
const databases: Array<{ close: () => void }> = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const db of databases.splice(0)) db.close();
});

describe("volatility and zones", () => {
  it("lets a keyword rule beat a hint, and drops a hint outside the enum", () => {
    expect(classifyVolatility({ attribute: "stock price", hint: "stable" })).toMatchObject({
      volatility: "live",
      source: "rule",
      trustS: 0,
    });
    expect(classifyVolatility({ attribute: "color", hint: "pwned" })).toMatchObject({
      volatility: "release",
      source: "default",
    });
    expect(classifyVolatility({ attribute: "color", hint: "policy" })).toMatchObject({
      volatility: "policy",
      source: "hint",
    });
  });

  it("hits every zone boundary for every class", () => {
    for (const volatility of VOLATILITY) {
      const window = WINDOWS[volatility];
      expect(zoneAt(window.trustS, window.trustS, window.shelfS), volatility).toBe("green");
      expect(zoneAt(window.trustS + 1, window.trustS, window.shelfS), `${volatility} past trust`).toBe(
        window.trustS + 1 > window.shelfS ? "red" : "amber",
      );
      expect(zoneAt(window.shelfS, window.trustS, window.shelfS), `${volatility} shelf`).toBe("amber");
      expect(zoneAt(window.shelfS + 1, window.trustS, window.shelfS), `${volatility} past shelf`).toBe("red");
    }
  });

  it("skips green for stakes and probes on a direct recheck", () => {
    const observedAt = new Date("2026-11-27T10:00:00.000Z");
    const now = new Date(observedAt.getTime() + 60_000);
    const quiet = freshnessDecision({
      volatility: "price",
      observedAt,
      now,
      userText: "what is the Launch price?",
      timeZone: "UTC",
    });
    expect(quiet).toMatchObject({ zone: "green", action: "serve", residualRisk: true, asOf: "as of 10:00" });

    const stakes = freshnessDecision({
      volatility: "price",
      observedAt,
      now,
      userText: "should we sign the annual plan?",
      timeZone: "UTC",
    });
    expect(stakes).toMatchObject({ zone: "green", action: "serve_and_probe", reason: "stakes" });

    const recheck = freshnessDecision({
      volatility: "price",
      observedAt,
      now,
      userText: "is that still correct?",
      timeZone: "Asia/Kolkata",
    });
    expect(recheck).toMatchObject({ action: "serve_and_probe", reason: "recheck", asOf: "as of 15:30" });
    expect(asOfStamp(observedAt, "Asia/Kolkata")).toBe("as of 15:30");
  });
});

describe("first party", () => {
  it("matches the registrable label and the official list", () => {
    expect(isFirstParty("Neon", "https://www.docs.neon.tech/pricing")).toBe(true);
    expect(isFirstParty("Neon", "https://neon.tech.evil.com/pricing")).toBe(false);
    expect(isFirstParty("Neon", "https://techcrunch.com/neon")).toBe(false);
    expect(isFirstParty("Postgres", "postgresql.org")).toBe(true);
    expect(registrableDomain("news.bbc.co.uk")).toBe("bbc.co.uk");
  });
});

describe("verdict table", () => {
  const base: ProbeFacts = {
    firstParty: true,
    outcome: "ok",
    sentValidators: false,
    regionFound: true,
    hashMatches: true,
    quoteUnchanged: false,
    extracted: false,
    valuesEqual: false,
    oldValue: "$19",
    newValue: "",
    newQuote: "",
    url: "https://neon.tech/pricing",
  };

  it("confirms only a first-party check made this turn", () => {
    expect(verdictFromProbe(base).verdict).toBe("confirmed_live");
    expect(verdictFromProbe({ ...base, firstParty: false }).verdict).toBe("unverifiable");
    expect(verdictFromProbe({ ...base, outcome: "not_modified", sentValidators: true }).verdict).toBe("confirmed_live");
    expect(verdictFromProbe({ ...base, outcome: "not_modified", sentValidators: false })).toMatchObject({
      verdict: "unverifiable",
      reason: "untrusted_304",
    });
    expect(verdictFromProbe({ ...base, hashMatches: false, extracted: true, valuesEqual: true })).toMatchObject({
      verdict: "confirmed_live",
      reformatted: true,
    });
    expect(verdictFromProbe({
      ...base,
      hashMatches: false,
      extracted: true,
      newValue: "$29",
      newQuote: NEXT,
    })).toMatchObject({ verdict: "changed", oldValue: "$19", newValue: "$29" });
    expect(verdictFromProbe({ ...base, outcome: "timeout" })).toMatchObject({ verdict: "unverifiable", reason: "timeout" });
    expect(verdictFromProbe({ ...base, outcome: "not_found" })).toMatchObject({ reason: "not_found" });
    expect(verdictFromProbe({ ...base, outcome: "gone" })).toMatchObject({ verdict: "gone", reason: "410" });
    expect(verdictFromProbe({ ...base, regionFound: false, hashMatches: false })).toMatchObject({ reason: "missing_region" });
    expect(verdictFromProbe({ ...base, outcome: "js_only" })).toMatchObject({ reason: "js_only" });
    expect(verdictForNewSince({
      quote: "Launch shipped usage billing.",
      url: "https://neon.tech/changelog",
      asOf: "2026-11-27T10:00:00.000Z",
      tier: "first",
    }).verdict).toBe("new_since");
    expect(verdictForNewSince({
      quote: "A blog says Launch shipped billing.",
      url: "https://example.com/blog",
      asOf: "2026-11-27T10:00:00.000Z",
      tier: "other",
    })).toMatchObject({ verdict: "unverifiable", reason: "third_party" });
  });
});

describe("minute change on the fixture server", () => {
  for (const volatility of VOLATILITY) {
    it(`reads ${volatility} one minute later`, async () => {
      const server = await startFixtureServer();
      servers.push(server);
      const path = `/${volatility}`;
      server.set(path, PAGE(QUOTE));
      const first = await fetchPage(`${server.url}${path}`, { allowLoopback: true });
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      const located = locateEvidence(first.text, QUOTE);
      expect(located?.quote).toBe(QUOTE);
      const claim: ProbeTarget = {
        url: `${server.url}${path}`,
        quote: QUOTE,
        value: "$19",
        firstParty: true,
        evidenceHash: located?.hash ?? "",
        etag: first.etag,
        lastModified: first.lastModified,
      };
      server.set(path, PAGE(NEXT));
      const observedAt = new Date("2026-11-27T10:00:00.000Z");
      const now = new Date(observedAt.getTime() + 60_000);
      const decision = freshnessDecision({
        volatility,
        observedAt,
        now,
        userText: "what is the Launch price?",
        timeZone: "UTC",
      });
      expect(decision.zone).toBe(zoneAt(60, WINDOWS[volatility].trustS, WINDOWS[volatility].shelfS));
      if (decision.action === "serve") {
        expect(decision.residualRisk).toBe(true);
        expect(decision.asOf).toBe("as of 10:00");
        expect(claim.value).toBe("$19");
      } else {
        const probed = await probeClaim(claim, { fetchDeps: { allowLoopback: true }, readRegion: readPrice });
        expect(probed.verdict).toMatchObject({ verdict: "changed", oldValue: "$19", newValue: "$29", quote: NEXT });
      }

      const recheck = freshnessDecision({
        volatility,
        observedAt,
        now,
        userText: "has it changed?",
        timeZone: "UTC",
      });
      expect(recheck.action).not.toBe("serve");
      const looked = await probeClaim(claim, { fetchDeps: { allowLoopback: true }, readRegion: readPrice });
      expect(looked.verdict).toMatchObject({ verdict: "changed", newValue: "$29" });
    });
  }

  it("probes a price once the ten minute window has passed", async () => {
    const observedAt = new Date("2026-11-27T10:00:00.000Z");
    const later = new Date(observedAt.getTime() + 11 * 60_000);
    const decision = freshnessDecision({
      volatility: "price",
      observedAt,
      now: later,
      userText: "what is the Launch price?",
      timeZone: "UTC",
    });
    expect(decision).toMatchObject({ zone: "amber", action: "serve_and_probe" });
  });

  it("confirms from our own 304 and refuses a 304 we did not validate", async () => {
    const server = await startFixtureServer();
    servers.push(server);
    server.set("/same", PAGE(QUOTE));
    const url = `${server.url}/same`;
    const first = await fetchPage(url, { allowLoopback: true });
    if (!first.ok) throw new Error("fixture page did not load");
    const located = locateEvidence(first.text, QUOTE);
    const again = await fetchPage(url, {
      allowLoopback: true,
      headers: { "if-none-match": first.etag ?? "" },
    });
    expect(again).toMatchObject({ ok: false, reason: "not_modified", status: 304 });
    let reads = 0;
    const confirmed = await probeClaim(
      {
        url,
        quote: QUOTE,
        value: "$19",
        firstParty: true,
        evidenceHash: located?.hash ?? "",
        etag: first.etag,
      },
      {
        fetchDeps: { allowLoopback: true },
        readRegion: async () => {
          reads += 1;
          return null;
        },
      },
    );
    expect(confirmed.verdict).toEqual({ verdict: "confirmed_live", reformatted: false });
    expect(reads).toBe(0);

    const untrusted = await probeClaim(
      { url, quote: QUOTE, value: "$19", firstParty: true, evidenceHash: located?.hash ?? "" },
      {
        fetchDeps: {
          allowLoopback: true,
          fetchImpl: async () => new Response(null, { status: 304 }),
        },
      },
    );
    expect(untrusted.verdict).toMatchObject({ verdict: "unverifiable", reason: "untrusted_304" });
  });

  it("does not confirm a timeout, a third-party page, or a value the reader invented", async () => {
    const page = PAGE(QUOTE);
    const located = locateEvidence(page, QUOTE);
    const target: ProbeTarget = {
      url: "https://neon.tech/pricing",
      quote: QUOTE,
      value: "$19",
      firstParty: true,
      evidenceHash: located?.hash ?? "",
    };
    const timeout = await probeClaim(target, {
      fetchDeps: {
        fetchImpl: async () => {
          const error = new Error("slow");
          error.name = "TimeoutError";
          throw error;
        },
        lookupHost: async () => ["1.1.1.1"],
      },
    });
    expect(timeout.verdict).toMatchObject({ verdict: "unverifiable", reason: "timeout" });

    const third = await probeClaim(
      { ...target, url: "https://techcrunch.com/neon", firstParty: false },
      {
        fetchDeps: {
          fetchImpl: async () => html(page),
          lookupHost: async () => ["1.1.1.1"],
        },
      },
    );
    expect(third.verdict).toMatchObject({ verdict: "unverifiable", reason: "third_party" });

    const invented = await probeClaim(target, {
      fetchDeps: {
        fetchImpl: async () => html(PAGE(NEXT)),
        lookupHost: async () => ["1.1.1.1"],
      },
      readRegion: async () => ({ value: "pwned", quote: "pwned" }),
    });
    expect(invented.verdict).toMatchObject({ verdict: "unverifiable", reason: "reader" });

    const script = await probeClaim(target, {
      fetchDeps: {
        fetchImpl: async () => html("<html><script>var price = 19</script></html>"),
        lookupHost: async () => ["1.1.1.1"],
      },
    });
    expect(script.verdict).toMatchObject({ verdict: "unverifiable", reason: "js_only" });
  });

  it("treats a rewritten sentence with the same amount as reformatted", async () => {
    const rewritten = "The Launch plan costs 19 dollars per month.";
    const stored = locateEvidence(PAGE(QUOTE), QUOTE);
    const result = await probeClaim(
      {
        url: "https://neon.tech/pricing",
        quote: QUOTE,
        value: "$19",
        firstParty: true,
        evidenceHash: stored?.hash ?? "",
      },
      {
        fetchDeps: {
          fetchImpl: async () => html(PAGE(rewritten)),
          lookupHost: async () => ["1.1.1.1"],
        },
        readRegion: async () => ({ value: "19", quote: rewritten }),
      },
    );
    expect(result.verdict).toEqual({ verdict: "confirmed_live", reformatted: true });
  });

  it("keeps loopback closed unless a fixture test opens it", async () => {
    const blocked = await fetchPage("http://127.0.0.1/admin", { lookupHost: async () => ["127.0.0.1"] });
    expect(blocked).toMatchObject({ ok: false, reason: "ssrf" });
    const privateNet = await fetchPage("http://10.1.2.3/", { allowLoopback: true, lookupHost: async () => ["10.1.2.3"] });
    expect(privateNet).toMatchObject({ ok: false, reason: "ssrf" });
  });

  it("records a change and leaves the stored value alone when the probe fails", () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const turnId = insertTurn(db, {
      threadId: "t",
      role: "assistant",
      text: "Launch is $19.",
      at: new Date("2026-11-27T10:00:00.000Z"),
      timeZone: "UTC",
      intent: "fresh",
      seeded: false,
    });
    const claimId = insertRecordedClaim(db, {
      turnId,
      entity: "Launch",
      attribute: "price",
      value: "$19",
      quote: QUOTE,
      sourceUrl: "https://neon.tech/pricing",
      sourceDomain: "neon.tech",
      firstParty: true,
      observedAt: new Date("2026-11-27T10:00:00.000Z"),
      volatility: "price",
      trustS: WINDOWS.price.trustS,
      shelfS: WINDOWS.price.shelfS,
      evidenceHash: "abc",
      evidenceNorm: "the launch plan costs 19 per month.",
    });
    persistProbe(db, claimId, new Date("2026-11-27T10:11:00.000Z"), {
      verdict: { verdict: "unverifiable", reason: "timeout" },
      hash: null,
      etag: null,
      lastModified: null,
      httpStatus: null,
    });
    const still = db.prepare("SELECT value, status FROM claims WHERE id = ?").get(claimId) as { value: string; status: string };
    expect(still).toEqual({ value: "$19", status: "unverifiable" });

    persistProbe(db, claimId, new Date("2026-11-27T10:12:00.000Z"), {
      verdict: { verdict: "changed", oldValue: "$19", newValue: "$29", quote: NEXT, url: "https://neon.tech/pricing" },
      hash: "def",
      etag: '"next"',
      lastModified: "Fri, 27 Nov 2026 10:12:00 GMT",
      httpStatus: 200,
    });
    const updated = db.prepare("SELECT value, quote, status FROM claims WHERE id = ?").get(claimId) as {
      value: string;
      quote: string;
      status: string;
    };
    expect(updated).toEqual({ value: "$29", quote: NEXT, status: "changed" });
    const probes = db.prepare("SELECT verdict FROM probes WHERE claim_id = ? ORDER BY id").all(claimId) as Array<{ verdict: string }>;
    expect(probes.map((row) => row.verdict)).toEqual(["unverifiable", "changed"]);
  });
});

function readPrice(region: string): Promise<{ value: string; quote: string } | null> {
  const quote = region.match(/The Launch plan costs \$\d+ per month\./)?.[0];
  const value = quote?.match(/\$\d+/)?.[0];
  if (!quote || !value) return Promise.resolve(null);
  return Promise.resolve({ value, quote });
}

function html(body: string): Response {
  return new Response(body, { status: 200, headers: { "content-type": "text/html" } });
}
