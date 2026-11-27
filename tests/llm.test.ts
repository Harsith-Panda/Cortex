import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { fixedClock } from "../src/core/time/clock";
import { openLedger } from "../src/core/ledger/db";
import { estimateTokens } from "../src/llm/budgets";
import { completeJson, completeText } from "../src/llm/client";
import { durationMs, Limiter } from "../src/llm/limiter";
import { missingModelIds } from "../src/llm/models";
import { loadFixtures, replayKey, replayTransport } from "../src/llm/replay";
import { READER_JSON_SCHEMA } from "../src/core/reader/schema";
import { ROUTER_JSON_SCHEMA } from "../src/core/router/intent";
import { runRole } from "../src/llm/roles";
import { fetchTransport } from "../src/llm/transport";
import type { ChatMessage } from "../src/llm/types";
import { readUsage, recordUsage } from "../src/llm/usage";
import { loadEnv, type Env } from "../src/server/env";

const clock = fixedClock("2026-11-27T12:00:00.000Z");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("token budgets", () => {
  it("estimates tokens as chars/3.5 and caps a single call at 3500 input tokens", () => {
    expect(estimateTokens("abcdefg")).toBe(2);
    expect(estimateTokens("a".repeat(12_250))).toBe(3_500);
    expect(estimateTokens("a".repeat(12_251))).toBe(3_501);
  });

  it("parses Groq retry and reset durations", () => {
    expect(durationMs("2", 0)).toBe(2_000);
    expect(durationMs("7s", 0)).toBe(7_000);
    expect(durationMs("1m30s", 0)).toBe(90_000);
  });

  it("stops at 30 requests and 8000 tokens in the same minute, then refills", () => {
    const limiter = new Limiter();
    const now = 5_000;
    for (let i = 0; i < 30; i += 1) {
      expect(limiter.tryAcquire("groq", "m", 1, now).ok).toBe(true);
    }
    expect(limiter.tryAcquire("groq", "m", 1, now)).toMatchObject({ ok: false, reason: "budget" });
    expect(limiter.tryAcquire("groq", "m", 1, now + 60_000).ok).toBe(true);

    const tokens = new Limiter();
    expect(tokens.tryAcquire("groq", "m", 7_000, now).ok).toBe(true);
    expect(tokens.tryAcquire("groq", "m", 1_000, now).ok).toBe(true);
    expect(tokens.tryAcquire("groq", "m", 1, now)).toMatchObject({ ok: false, reason: "budget" });
  });

  it("opens the breaker on 429 and does not call a 404 model again", () => {
    const limiter = new Limiter();
    limiter.observe("groq", "m", 429, { "retry-after": "2" }, 1_000);
    expect(limiter.tryAcquire("groq", "m", 1, 1_500)).toMatchObject({
      ok: false,
      reason: "breaker_open",
    });
    expect(limiter.tryAcquire("groq", "m", 1, 3_000).ok).toBe(true);

    const missing = new Limiter();
    missing.observe("groq", "gone", 404, {}, 0);
    expect(missing.tryAcquire("groq", "gone", 1, 0)).toMatchObject({ ok: false, reason: "model_not_found" });
  });
});

describe("scripted model server", () => {
  it("does not loop or sleep through a 429 storm", async () => {
    let hits = 0;
    const server = await withServer(() => {
      hits += 1;
      return json(429, { error: { message: "rate limit" } }, { "retry-after": "60" });
    });
    const db = openLedger(":memory:");
    try {
      const started = Date.now();
      const limiter = new Limiter();
      for (let i = 0; i < 8; i += 1) {
        const result = await completeText(call(server.baseUrl, db, limiter));
        expect(result).toMatchObject({ ok: false, reason: i === 0 ? "rate_limited" : "breaker_open" });
      }
      expect(hits).toBe(1);
      expect(Date.now() - started).toBeLessThan(500);
      expect(readUsage(db, "groq", "openai/gpt-oss-120b", "2026-11-27").requests).toBe(1);
    } finally {
      db.close();
      await server.close();
    }
  });

  it("falls through speaker models to the template without waiting", async () => {
    let hits = 0;
    const server = await withServer(() => {
      hits += 1;
      return json(429, { error: { message: "rate limit" } }, { "retry-after": "60" });
    });
    const db = openLedger(":memory:");
    try {
      const started = Date.now();
      const limiter = new Limiter();
      const first = await runRole({
        role: "speaker",
        env: env(),
        allowGemini: false,
        messages: [{ role: "user", content: "price?" }],
        transport: fetchTransport(),
        limiter,
        clock,
        db,
        fallbackText: "Showing the ledger card only.",
        endpoints: endpoints(server.baseUrl),
      });
      expect(first).toEqual({
        ok: true,
        degraded: true,
        text: "Showing the ledger card only.",
        reason: "rate_limited",
      });
      expect(hits).toBe(2);
      await runRole({
        role: "speaker",
        env: env(),
        allowGemini: false,
        messages: [{ role: "user", content: "price?" }],
        transport: fetchTransport(),
        limiter,
        clock,
        db,
        fallbackText: "Showing the ledger card only.",
        endpoints: endpoints(server.baseUrl),
      });
      expect(hits).toBe(2);
      expect(Date.now() - started).toBeLessThan(500);
    } finally {
      db.close();
      await server.close();
    }
  });

  it("uses Gemini only when the caller allows it", async () => {
    const seen: string[] = [];
    const server = await withServer(({ url }) => {
      seen.push(url);
      if (url.includes("/gemini/")) return json(200, chat("gemini-text"));
      return json(429, { error: { message: "rate limit" } }, { "retry-after": "1" });
    });
    const db = openLedger(":memory:");
    try {
      const blocked = await runRole({
        role: "speaker",
        env: env({ GEMINI_API_KEY: "gem-key", CORTEX_MODEL_GEMINI_FALLBACK: "gemini-flash" }),
        allowGemini: false,
        messages: [{ role: "user", content: "price?" }],
        transport: fetchTransport(),
        limiter: new Limiter(),
        clock,
        db,
        fallbackText: "card",
        endpoints: endpoints(server.baseUrl),
      });
      expect(blocked).toMatchObject({ degraded: true, text: "card" });
      expect(seen.some((url) => url.includes("/gemini/"))).toBe(false);

      seen.length = 0;
      const allowed = await runRole({
        role: "speaker",
        env: env({ GEMINI_API_KEY: "gem-key", CORTEX_MODEL_GEMINI_FALLBACK: "gemini-flash" }),
        allowGemini: true,
        messages: [{ role: "user", content: "price?" }],
        transport: fetchTransport(),
        limiter: new Limiter(),
        clock,
        db,
        fallbackText: "card",
        endpoints: endpoints(server.baseUrl),
      });
      expect(allowed).toMatchObject({ ok: true, degraded: false, text: "gemini-text", provider: "gemini" });
    } finally {
      db.close();
      await server.close();
    }
  });

  it("reads a slow stream and aborts one that never finishes", async () => {
    const slow = await withServer(async ({ res }) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hel" } }] })}\n\n`);
      await delay(40);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "lo" } }] })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
    const db = openLedger(":memory:");
    try {
      const result = await completeText({
        ...call(slow.baseUrl, db, new Limiter()),
        stream: true,
      });
      expect(result).toMatchObject({ ok: true, text: "Hello" });
    } finally {
      db.close();
      await slow.close();
    }

    const hung = await withServer(({ res }) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "x" } }] })}\n\n`);
    });
    const db2 = openLedger(":memory:");
    try {
      const started = Date.now();
      const result = await completeText({
        ...call(hung.baseUrl, db2, new Limiter()),
        stream: true,
        timeoutMs: 150,
      });
      expect(result).toMatchObject({ ok: false, reason: "timeout" });
      expect(Date.now() - started).toBeLessThan(1_000);
    } finally {
      db2.close();
      await hung.close();
    }
  });

  it("repairs invalid JSON once and then stops", async () => {
    const bodies: Array<{ content: string; messages: ChatMessage[] }> = [];
    let hits = 0;
    const server = await withServer(({ body }) => {
      const parsed = body as { messages: ChatMessage[]; response_format?: { type: string }; reasoning_effort?: string };
      hits += 1;
      bodies.push({
        content: parsed.messages.at(-1)?.content ?? "",
        messages: parsed.messages,
      });
      if (hits === 1) {
        expect(parsed.response_format?.type).toBe("json_schema");
        expect(parsed.reasoning_effort).toBe("low");
        return json(200, chat("nope"));
      }
      return json(200, chat(JSON.stringify({ value: "ok" })));
    });
    const db = openLedger(":memory:");
    try {
      const result = await completeJson(
        {
          ...call(server.baseUrl, db, new Limiter(), "openai/gpt-oss-20b"),
          priority: "reader",
          reasoningEffort: "low",
          jsonSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] },
        },
        z.object({ value: z.string() }),
      );
      expect(result).toMatchObject({ ok: true, value: { value: "ok" } });
      expect(hits).toBe(2);
      expect(bodies[1]?.content).toContain("Validation failed");
    } finally {
      db.close();
      await server.close();
    }

    let badHits = 0;
    const alwaysBad = await withServer(() => {
      badHits += 1;
      return json(200, chat("still nope"));
    });
    const db2 = openLedger(":memory:");
    try {
      const failed = await runRole({
        role: "reader",
        env: env(),
        allowGemini: false,
        messages: [{ role: "user", content: "extract" }],
        transport: fetchTransport(),
        limiter: new Limiter(),
        clock,
        db: db2,
        schema: z.object({ value: z.string() }),
        jsonSchema: { type: "object" },
        endpoints: endpoints(alwaysBad.baseUrl),
      });
      expect(failed).toMatchObject({ ok: false, reason: "unverifiable" });
      expect(badHits).toBe(2);
    } finally {
      db2.close();
      await alwaysBad.close();
    }
  });

  it("sends JSON schema for the reader and the router", async () => {
    const seen: Array<{ roleHint: string; schema: unknown }> = [];
    const server = await withServer(({ body }) => {
      const parsed = body as { messages: Array<{ content: string }>; response_format?: { json_schema?: { schema: unknown } } };
      seen.push({
        roleHint: parsed.messages.at(-1)?.content ?? "",
        schema: parsed.response_format?.json_schema?.schema,
      });
      const answer = parsed.messages.at(-1)?.content === "read"
        ? { claims: [] }
        : { intent: "fresh", queries: ["supabase price"] };
      return json(200, chat(JSON.stringify(answer)));
    });
    const db = openLedger(":memory:");
    try {
      await runRole({
        role: "router",
        env: env(),
        allowGemini: false,
        messages: [{ role: "user", content: "route" }],
        transport: fetchTransport(),
        limiter: new Limiter(),
        clock,
        db,
        schema: z.object({ intent: z.string(), queries: z.array(z.string()) }),
        jsonSchema: ROUTER_JSON_SCHEMA,
        endpoints: endpoints(server.baseUrl),
      });
      await runRole({
        role: "reader",
        env: env(),
        allowGemini: false,
        messages: [{ role: "user", content: "read" }],
        transport: fetchTransport(),
        limiter: new Limiter(),
        clock,
        db,
        schema: z.object({ claims: z.array(z.unknown()) }),
        jsonSchema: READER_JSON_SCHEMA,
        endpoints: endpoints(server.baseUrl),
      });
      expect(seen).toHaveLength(2);
      expect(JSON.stringify(seen[0]?.schema)).toContain("intent");
      expect(JSON.stringify(seen[1]?.schema)).toContain("quote_ids");
    } finally {
      db.close();
      await server.close();
    }
  });

  it("treats a deprecated model 404 as a signal to use the spare", async () => {
    const seen: string[] = [];
    const server = await withServer(({ url, body }) => {
      if (url.endsWith("/models")) {
        return json(200, { data: [{ id: "openai/gpt-oss-20b" }] });
      }
      const model = (body as { model: string }).model;
      seen.push(model);
      if (model === "openai/gpt-oss-120b") {
        return json(404, { error: { message: "model not found" } });
      }
      return json(200, chat("from-spare", { prompt_tokens: 5, completion_tokens: 2 }));
    });
    const db = openLedger(":memory:");
    try {
      const limiter = new Limiter();
      const result = await runRole({
        role: "speaker",
        env: env(),
        allowGemini: false,
        messages: [{ role: "user", content: "hello" }],
        transport: fetchTransport(),
        limiter,
        clock,
        db,
        fallbackText: "card",
        endpoints: endpoints(server.baseUrl),
      });
      expect(result).toMatchObject({ ok: true, degraded: false, model: "qwen/qwen3.8-27b", text: "from-spare" });
      await runRole({
        role: "speaker",
        env: env(),
        allowGemini: false,
        messages: [{ role: "user", content: "hello again" }],
        transport: fetchTransport(),
        limiter,
        clock,
        db,
        fallbackText: "card",
        endpoints: endpoints(server.baseUrl),
      });
      expect(seen.filter((model) => model === "openai/gpt-oss-120b")).toHaveLength(1);
      expect(readUsage(db, "groq", "qwen/qwen3.8-27b", "2026-11-27")).toMatchObject({
        requests: 2,
        tokensIn: 10,
        tokensOut: 4,
      });

      const missing = await missingModelIds(fetchTransport(), `${server.baseUrl}/groq/v1`, "test-key", [
        "openai/gpt-oss-20b",
        "openai/gpt-oss-120b",
      ]);
      expect(missing).toEqual({ ok: true, missing: ["openai/gpt-oss-120b"] });
    } finally {
      db.close();
      await server.close();
    }
  });

  it("snaps the minute budget to x-ratelimit-remaining-tokens without sleeping", async () => {
    let hits = 0;
    const server = await withServer(({ req }) => {
      hits += 1;
      expect(req.headers.authorization).toBe("Bearer test-key");
      return json(
        200,
        chat("ok"),
        { "x-ratelimit-remaining-tokens": "10", "x-ratelimit-reset-tokens": "7s" },
      );
    });
    const db = openLedger(":memory:");
    try {
      const limiter = new Limiter();
      const first = await completeText(call(server.baseUrl, db, limiter));
      expect(first).toMatchObject({ ok: true, text: "ok" });
      const started = Date.now();
      const second = await completeText(call(server.baseUrl, db, limiter));
      expect(second).toMatchObject({ ok: false, reason: "budget", retryAfterMs: 7_000 });
      expect(hits).toBe(1);
      expect(Date.now() - started).toBeLessThan(200);
    } finally {
      db.close();
      await server.close();
    }
  });

  it("refuses an oversized prompt and a spent daily budget before any request", async () => {
    let hits = 0;
    const server = await withServer(() => {
      hits += 1;
      return json(200, chat("nope"));
    });
    const db = openLedger(":memory:");
    try {
      const limiter = new Limiter();
      const huge = await completeText({
        ...call(server.baseUrl, db, limiter),
        messages: [{ role: "user", content: "a".repeat(12_251) }],
      });
      expect(huge).toMatchObject({ ok: false, reason: "input_too_large" });

      recordUsage(db, {
        provider: "groq",
        model: "openai/gpt-oss-120b",
        day: "2026-11-27",
        requests: 1,
        tokensIn: 199_950,
        tokensOut: 0,
      });
      const spent = await completeText({
        ...call(server.baseUrl, db, limiter),
        maxTokens: 100,
      });
      expect(spent).toMatchObject({ ok: false, reason: "budget" });
      expect(hits).toBe(0);
    } finally {
      db.close();
      await server.close();
    }
  });

  it("runs a higher-priority call on the same model first", async () => {
    const order: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const server = await withServer(async ({ body, res }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const content = (body as { messages: ChatMessage[] }).messages.at(-1)?.content ?? "";
      order.push(content);
      await delay(30);
      inFlight -= 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(chat("ok")));
    });
    const db = openLedger(":memory:");
    try {
      const limiter = new Limiter();
      const reader = completeText({
        ...call(server.baseUrl, db, limiter),
        priority: "reader",
        messages: [{ role: "user", content: "reader" }],
      });
      const speaker = completeText({
        ...call(server.baseUrl, db, limiter),
        priority: "speaker",
        messages: [{ role: "user", content: "speaker" }],
      });
      await Promise.all([reader, speaker]);
      expect(order).toEqual(["speaker", "reader"]);
      expect(maxInFlight).toBe(1);
    } finally {
      db.close();
      await server.close();
    }
  });
});

describe("replay", () => {
  it("returns a recorded fixture and does not call fetch", async () => {
    const messages: ChatMessage[] = [{ role: "user", content: "hello" }];
    const key = replayKey({ model: "openai/gpt-oss-20b", messages, stream: false });
    const dir = mkdtempSync(path.join(tmpdir(), "cortex-fixtures-"));
    dirs.push(dir);
    writeFileSync(
      path.join(dir, "hello.json"),
      JSON.stringify({
        key,
        status: 200,
        headers: {},
        body: chat("recorded"),
      }),
    );
    const db = openLedger(":memory:");
    try {
      const result = await completeText({
        ...call("http://127.0.0.1:9", db, new Limiter(), "openai/gpt-oss-20b"),
        apiKey: "replay",
        transport: replayTransport(loadFixtures(dir)),
        messages,
      });
      expect(result).toMatchObject({ ok: true, text: "recorded" });
      const missing = await completeText({
        ...call("http://127.0.0.1:9", db, new Limiter(), "openai/gpt-oss-20b"),
        apiKey: "replay",
        transport: replayTransport(new Map()),
        messages: [{ role: "user", content: "unrecorded" }],
      });
      expect(missing).toMatchObject({ ok: false, reason: "no_fixture" });
    } finally {
      db.close();
    }
  });
});

function env(overrides: Partial<Record<keyof Env, string>> = {}): Env {
  return loadEnv({
    GROQ_API_KEY: "test-key",
    ...overrides,
  });
}

function endpoints(baseUrl: string): { groq: string; gemini: string } {
  return { groq: `${baseUrl}/groq/v1`, gemini: `${baseUrl}/gemini/v1` };
}

function call(
  baseUrl: string,
  db: ReturnType<typeof openLedger>,
  limiter: Limiter,
  model = "openai/gpt-oss-120b",
) {
  return {
    provider: "groq" as const,
    model,
    apiKey: "test-key",
    baseUrl: `${baseUrl}/groq/v1`,
    messages: [{ role: "user" as const, content: "hello" }],
    maxTokens: 100,
    priority: "speaker" as const,
    transport: fetchTransport(),
    limiter,
    clock,
    db,
  };
}

function chat(content: string, usage = { prompt_tokens: 5, completion_tokens: 2 }) {
  return { choices: [{ message: { content } }], usage };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Reply {
  return { status, body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } };
}

type Reply = { status: number; body: string; headers: Record<string, string> };

async function withServer(
  handler: (ctx: { url: string; body: unknown; req: IncomingMessage; res: ServerResponse }) => Reply | Promise<Reply | void> | void,
) {
  const server = createServer((req, res) => {
    void (async () => {
      const raw = await readBody(req);
      const body = raw.length > 0 ? (JSON.parse(raw) as unknown) : {};
      const reply = await handler({ url: req.url ?? "", body, req, res });
      if (!reply || res.writableEnded) return;
      res.writeHead(reply.status, reply.headers);
      res.end(reply.body);
    })().catch(() => {
      if (!res.writableEnded) res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
