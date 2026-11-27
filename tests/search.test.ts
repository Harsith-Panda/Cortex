import { afterEach, describe, expect, it } from "vitest";
import { openLedger } from "../src/core/ledger/db";
import type { Clock } from "../src/core/time/clock";
import { fetchPage } from "../src/search/fetch";
import { isBlockedAddress, isBlockedHost } from "../src/search/ssrf";
import { SEARCH_DAILY_CREDITS, createTavilyClient, searchMany } from "../src/search/tavily";
import { recordUsage } from "../src/llm/usage";

const databases: Array<{ close: () => void }> = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe("ssrf guard", () => {
  it("blocks private, loopback, link-local, and metadata addresses", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "192.168.1.9", "172.16.0.1", "172.31.255.255", "169.254.169.254", "0.1.2.3"]) {
      expect(isBlockedAddress(address), address).toBe(true);
    }
    for (const address of ["172.15.5.5", "172.32.0.1", "1.1.1.1", "8.8.8.8"]) {
      expect(isBlockedAddress(address), address).toBe(false);
    }
    for (const address of ["::1", "fc00::1", "fd12::1", "fe80::1", "::ffff:127.0.0.1"]) {
      expect(isBlockedAddress(address), address).toBe(true);
    }
    expect(isBlockedHost("localhost")).toBe(true);
    expect(isBlockedHost("metadata.google.internal")).toBe(true);
    expect(isBlockedHost("printer.local")).toBe(true);
    expect(isBlockedHost("example.com")).toBe(false);
  });

  it("does not fetch a blocked target, a private DNS answer, or a redirect onto loopback", async () => {
    const calls: string[] = [];
    const lookups: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push(String(input));
      const headers = init?.headers as Record<string, string>;
      expect(headers.cookie).toBeUndefined();
      expect(headers["user-agent"]).toContain("Cortex/");
      expect(init?.redirect).toBe("manual");
      if (String(input).includes("/hop/")) {
        const hop = Number(new URL(String(input)).pathname.split("/").pop());
        if (hop < 2) {
          return new Response("", { status: 302, headers: { location: `https://example.com/hop/${hop + 1}` } });
        }
        return new Response("", { status: 302, headers: { location: "http://127.0.0.1/secret" } });
      }
      return new Response("<p>ok</p>", { status: 200, headers: { "content-type": "text/html" } });
    };
    const lookupHost = async (hostname: string) => {
      lookups.push(hostname);
      if (hostname === "rebind.example") return ["1.1.1.1", "10.0.0.1"];
      if (hostname === "missing.example") throw new Error("dns");
      return ["1.1.1.1"];
    };

    const blocked = await fetchPage("http://127.0.0.1/admin", { fetchImpl, lookupHost });
    expect(blocked).toMatchObject({ ok: false, reason: "ssrf" });
    expect(lookups).toEqual([]);

    const file = await fetchPage("file:///etc/passwd", { fetchImpl, lookupHost });
    expect(file).toMatchObject({ ok: false, reason: "ssrf" });

    const rebind = await fetchPage("https://rebind.example/pricing", { fetchImpl, lookupHost });
    expect(rebind).toMatchObject({ ok: false, reason: "ssrf" });

    const missing = await fetchPage("https://missing.example/", { fetchImpl, lookupHost });
    expect(missing).toMatchObject({ ok: false, reason: "dns" });

    const redirect = await fetchPage("https://example.com/hop/0", { fetchImpl, lookupHost });
    expect(redirect).toMatchObject({ ok: false, reason: "ssrf" });
    expect(calls.some((url) => url.includes("127.0.0.1"))).toBe(false);
    expect(calls).toHaveLength(3);
  });

  it("stops a fourth redirect, rejects a bad type, and caps the body", async () => {
    let hops = 0;
    const fetchImpl: typeof fetch = async () => {
      hops += 1;
      if (hops <= 4) return new Response("", { status: 302, headers: { location: `https://example.com/r/${hops}` } });
      return new Response("nope", { status: 200, headers: { "content-type": "application/octet-stream" } });
    };
    const lookupHost = async () => ["1.1.1.1"];
    const redirects = await fetchPage("https://example.com/start", { fetchImpl, lookupHost });
    expect(redirects).toMatchObject({ ok: false, reason: "redirects" });
    expect(hops).toBe(4);

    const typed = await fetchPage("https://example.com/file", { fetchImpl, lookupHost });
    expect(typed).toMatchObject({ ok: false, reason: "bad_type" });

    const huge: typeof fetch = async () =>
      new Response("x", { status: 200, headers: { "content-type": "text/plain", "content-length": String(2 * 1024 * 1024) } });
    const oversized = await fetchPage("https://example.com/big", { fetchImpl: huge, lookupHost });
    expect(oversized).toMatchObject({ ok: false, reason: "too_large" });

    const slow: typeof fetch = async () => {
      const error = new Error("slow");
      error.name = "TimeoutError";
      throw error;
    };
    const timed = await fetchPage("https://example.com/slow", { fetchImpl: slow, lookupHost });
    expect(timed).toMatchObject({ ok: false, reason: "timeout" });
  });
});

describe("tavily credits and cache", () => {
  it("sends a basic search, caches it, and spends one credit", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const bodies: unknown[] = [];
    let fetches = 0;
    const clock = movingClock(new Date(0));
    const client = createTavilyClient({
      apiKey: "test",
      db,
      clock: clock.clock,
      endpoint: "https://api.tavily.com/search",
      fetchImpl: async (_input, init) => {
        fetches += 1;
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({
          results: [
            { title: "deal", url: "https://www.shareasale.com/r.cfm", content: "affiliate" },
            { title: "Pricing", url: "https://neon.tech/pricing", content: "Launch is $19" },
          ],
        });
      },
    });

    const first = await client.search({ query: "Neon Launch price", startDate: "2026-11-01" });
    const second = await client.search({ query: "  neon   launch price ", startDate: "2026-11-01" });
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(first.cached).toBe(false);
      expect(second.cached).toBe(true);
      expect(first.hits[0]?.domain).toBe("neon.tech");
      expect(first.creditsUsed).toBe(1);
      expect(second.creditsUsed).toBe(1);
    }
    expect(fetches).toBe(1);
    expect(bodies[0]).toMatchObject({
      search_depth: "basic",
      topic: "general",
      include_answer: false,
      include_raw_content: false,
      start_date: "2026-11-01",
    });

    clock.advance(5 * 60 * 60 * 1000);
    const still = await client.search({ query: "Neon Launch price", startDate: "2026-11-01" });
    expect(still.ok && still.cached).toBe(true);
    clock.advance(2 * 60 * 60 * 1000);
    const expired = await client.search({ query: "Neon Launch price", startDate: "2026-11-01" });
    expect(expired.ok && expired.cached).toBe(false);
    expect(fetches).toBe(2);
  });

  it("expires a price query after 30 minutes and refuses the daily cap with no request", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    let fetches = 0;
    const clock = movingClock(new Date(0));
    const client = createTavilyClient({
      apiKey: "test",
      db,
      clock: clock.clock,
      fetchImpl: async () => {
        fetches += 1;
        return Response.json({ results: [{ url: "https://example.com/a", title: "a", content: "a" }] });
      },
    });
    await client.search({ query: "price", kind: "price" });
    clock.advance(29 * 60 * 1000);
    const warm = await client.search({ query: "price", kind: "price" });
    expect(warm.ok && warm.cached).toBe(true);
    clock.advance(2 * 60 * 1000);
    const cold = await client.search({ query: "price", kind: "price" });
    expect(cold.ok && cold.cached).toBe(false);
    expect(fetches).toBe(2);

    recordUsage(db, { provider: "tavily", model: "basic", day: "1970-01-01", requests: SEARCH_DAILY_CREDITS, tokensIn: 0, tokensOut: 0 });
    const blocked = await client.search({ query: "another query" });
    expect(blocked).toMatchObject({ ok: false, reason: "credits" });
    expect(fetches).toBe(2);
  });

  it("caps a fresh turn at 3 queries and skips the network without a key", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    let fetches = 0;
    const held: Array<() => void> = [];
    const client = createTavilyClient({
      apiKey: "test",
      db,
      clock: { now: () => new Date(0) },
      fetchImpl: async () => {
        fetches += 1;
        await new Promise<void>((resolve) => held.push(resolve));
        return Response.json({ results: [] });
      },
    });
    const pending = searchMany(
      client,
      [1, 2, 3, 4].map((n) => ({ query: `q${n}` })),
      "fresh",
    );
    await viWait(held, 3);
    for (const release of held) release();
    const results = await pending;
    expect(results).toHaveLength(3);
    expect(fetches).toBe(3);

    const same = client.search({ query: "q1" });
    const twin = client.search({ query: "q1" });
    expect(fetches).toBe(3);
    await Promise.all([same, twin]);

    const empty = createTavilyClient({
      apiKey: "",
      db,
      clock: { now: () => new Date(0) },
      fetchImpl: async () => {
        fetches += 1;
        return Response.json({ results: [] });
      },
    });
    const missing = await empty.search({ query: "secret" });
    expect(missing).toMatchObject({ ok: false, reason: "missing_key" });
    expect(fetches).toBe(3);

    let rechecks = 0;
    const recheckClient = createTavilyClient({
      apiKey: "test",
      db,
      clock: { now: () => new Date(0) },
      fetchImpl: async () => {
        rechecks += 1;
        return Response.json({ results: [] });
      },
    });
    const rechecked = await searchMany(
      recheckClient,
      [1, 2, 3, 4, 5, 6, 7].map((n) => ({ query: `recheck ${n}` })),
      "recheck",
    );
    expect(rechecked).toHaveLength(6);
    expect(rechecks).toBe(6);
  });
});

function movingClock(start: Date): { clock: Clock; advance: (ms: number) => void } {
  let now = start.getTime();
  return {
    clock: { now: () => new Date(now) },
    advance(ms) {
      now += ms;
    },
  };
}

async function viWait(held: unknown[], count: number): Promise<void> {
  const deadline = Date.now() + 1_000;
  while (held.length < count) {
    if (Date.now() > deadline) throw new Error(`expected ${count} in-flight searches`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
