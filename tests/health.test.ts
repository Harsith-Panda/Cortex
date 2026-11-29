import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/server/app";
import { loadEnv } from "../src/server/env";

describe("GET /api/health", () => {
  it("reports which providers have keys and hides the key text", async () => {
    const secret = "groq-secret-should-not-leak";
    const env = loadEnv({
      GROQ_API_KEY: secret,
      CORTEX_MODE: "replay",
    });
    const app = await createApp(env, "none");
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
      server.once("listening", () => resolve());
      server.once("error", reject);
    });
    try {
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      const body = await response.text();
      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
      expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
      expect(response.headers.get("x-powered-by")).toBeNull();
      expect(JSON.parse(body)).toEqual({
        ok: true,
        mode: "replay",
        providers: { groq: true, tavily: false, gemini: false, exa: false },
        setup: { ready: false, missing: ["TAVILY_API_KEY"] },
        quotas: {
          tavilyCreditsToday: 0,
          searchCap: 250,
          searchLeft: 250,
          rpd: 1000,
          tpd: 200000,
          models: [
            { model: "openai/gpt-oss-20b", requests: 0, tokensIn: 0, tokensOut: 0, rpdLeft: 1000, tpdLeft: 200000 },
            { model: "openai/gpt-oss-120b", requests: 0, tokensIn: 0, tokensOut: 0, rpdLeft: 1000, tpdLeft: 200000 },
          ],
        },
        models: {
          router: "openai/gpt-oss-20b",
          reader: "openai/gpt-oss-20b",
          speaker: "openai/gpt-oss-120b",
        },
        demoTimeZone: "Asia/Kolkata",
      });
      expect(body).not.toContain(secret);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
