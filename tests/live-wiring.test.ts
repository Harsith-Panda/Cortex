import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLiveRuntime, runLiveTurn } from "../evals/lib/live";
import { openLedger } from "../src/core/ledger/db";
import { fixedClock } from "../src/core/time/clock";
import { fetchTransport } from "../src/llm/transport";
import { loadEnv } from "../src/server/env";

/**
 * Proves the live harness reaches a real HTTP provider the same way production
 * does, without spending quota. Both endpoints are local fakes.
 */
let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((request, response) => {
    const url = request.url ?? "";
    response.setHeader("content-type", "application/json");
    if (url.startsWith("/groq/chat/completions")) {
      response.end(JSON.stringify({
        choices: [{ message: { content: "Offline answer [1]" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }));
      return;
    }
    if (url.startsWith("/tavily")) {
      response.end(JSON.stringify({
        results: [{ title: "Neon pricing", url: "https://neon.tech/pricing", content: "Launch costs $19 per month." }],
      }));
      return;
    }
    response.statusCode = 404;
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

describe("live runtime wiring", () => {
  it("calls the injected LLM and search providers over HTTP", async () => {
    const env = loadEnv({
      GROQ_API_KEY: "fake-groq",
      TAVILY_API_KEY: "fake-tavily",
      CORTEX_MODEL_SPEAKER: "offline-model",
      CORTEX_MODEL_ROUTER: "offline-model",
      CORTEX_MODEL_READER: "offline-model",
      CORTEX_MODEL_GROQ_SPARE: "offline-spare",
    });
    const db = openLedger(":memory:");
    try {
      const runtime = createLiveRuntime(env, db, fixedClock("2026-11-28T12:00:00.000Z"), {
        transport: fetchTransport(),
        searchFetchImpl: fetch,
        searchEndpoint: `${base}/tavily`,
        endpoints: { groq: `${base}/groq`, gemini: `${base}/gemini` },
      });

      const spoken = await runtime.complete("speaker", [{ role: "user", content: "hello" }]);
      expect(spoken.ok).toBe(true);
      if (spoken.ok) expect(spoken.text).toContain("Offline answer");

      const hits = await runtime.search.search({ query: "neon pricing" });
      expect(hits.ok).toBe(true);
      if (hits.ok) expect(hits.hits.some((hit) => hit.domain === "neon.tech")).toBe(true);
      expect(runtime.counter.calls).toBe(1);
      expect(runtime.counter.queries).toEqual(["neon pricing"]);
      expect(runtime.counter.llmCalls).toBeGreaterThan(0);
      expect(runtime.counter.llmFailures).toBe(0);

      const record = await runLiveTurn(runtime, {
        message: "hello there",
        threadId: "wiring",
        timeZone: "Asia/Kolkata",
      });
      // Greetings are answered deterministically in code — no model is needed for this turn.
      expect(record.answer).toMatch(/hi|ask me/i);
      expect(record.timings.firstTokenMs).not.toBeNull();
    } finally {
      db.close();
    }
  });
});
