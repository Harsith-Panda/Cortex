import { mkdirSync } from "node:fs";
import path from "node:path";
import { handleTurn } from "../core/orchestrator/turn";
import { READER_JSON_SCHEMA, readerEnvelopeSchema } from "../core/reader/schema";
import { ROUTER_JSON_SCHEMA, routerSchema } from "../core/router/intent";
import { systemClock } from "../core/time/clock";
import { backfillMemory } from "../core/ledger/backfill";
import { openLedger } from "../core/ledger/db";
import { pruneLedgerIfNeeded } from "../core/ledger/prune";
import { Limiter } from "../llm/limiter";
import { missingModelIds } from "../llm/models";
import { loadFixtures, replayTransport } from "../llm/replay";
import { runRole } from "../llm/roles";
import { fetchTransport } from "../llm/transport";
import { GROQ_BASE_URL } from "../llm/client";
import { createExaClient } from "../search/exa";
import { withFallback } from "../search/fallback";
import { replayFetchDeps, replaySearchClient } from "../search/replay";
import { createTavilyClient } from "../search/tavily";
import { createApp } from "./app";
import { DEMO_PAGES, demoClock, seedDemo } from "./demo";
import { loadEnv } from "./env";
import { providerSummary } from "./health";

const env = loadEnv();
const clock = systemClock();
if (env.DB_PATH !== ":memory:") mkdirSync(path.dirname(env.DB_PATH), { recursive: true });
const db = openLedger(env.DB_PATH);
backfillMemory(db);
// Seed against fixed demo-today so "Monday" / "Last Tuesday" match the starter prompts.
// Rewrites the demo thread when dates are stale; `npm run seed` forces a full refresh.
if (env.CORTEX_SEED === "1") seedDemo(db, demoClock(), env.USER_TIMEZONE);
const pruned = pruneLedgerIfNeeded(db, env.DB_PATH, env.DB_MAX_BYTES);
if (pruned && pruned.removedTurns > 0) {
  console.log(
    `Pruned ledger ${pruned.beforeBytes}→${pruned.afterBytes} live bytes (removed ${pruned.removedTurns} turns, ${pruned.removedClaims} claims)`,
  );
}

const limiter = new Limiter();
const transport = env.CORTEX_MODE === "replay" ? replayTransport(loadFixtures("evals/fixtures/llm")) : fetchTransport();
const search = env.CORTEX_MODE === "replay"
  ? replaySearchClient()
  : withFallback(
    createTavilyClient({ apiKey: env.TAVILY_API_KEY, db, clock, dailyCredits: env.SEARCH_DAILY_CREDITS }),
    env.EXA_API_KEY.length > 0 ? createExaClient({ apiKey: env.EXA_API_KEY }) : null,
  );
const fetchDeps = env.CORTEX_MODE === "replay" ? replayFetchDeps(DEMO_PAGES) : undefined;

if (env.CORTEX_MODE === "live" && env.GROQ_API_KEY.length > 0) {
  void missingModelIds(transport, GROQ_BASE_URL, env.GROQ_API_KEY, [
    env.CORTEX_MODEL_ROUTER,
    env.CORTEX_MODEL_READER,
    env.CORTEX_MODEL_SPEAKER,
    env.CORTEX_MODEL_GROQ_SPARE,
  ]).then((result) => {
    if (result.ok && result.missing.length > 0) {
      console.warn(`Model ids not listed by the provider: ${result.missing.join(", ")}`);
    }
  });
}

const client = process.env.NODE_ENV === "production" ? "static" : "vite";
const app = await createApp(env, client, {
  db,
  clock,
  handle: (input) => handleTurn(input, {
    db,
    clock,
    search,
    fetchDeps,
    complete: async (role, messages) => {
      const result = await runRole({
        role,
        env,
        // Gemini stays off: free prompts may be used for training, and the airlock does not cover the speaker prompt yet.
        allowGemini: false,
        messages,
        transport,
        limiter,
        clock,
        db,
        schema: role === "router" ? routerSchema : role === "reader" ? readerEnvelopeSchema : undefined,
        jsonSchema: role === "router" ? ROUTER_JSON_SCHEMA : role === "reader" ? READER_JSON_SCHEMA : undefined,
      });
      if (!result.ok || result.degraded) return { ok: false };
      return { ok: true, text: result.text };
    },
  }),
});

app.listen(env.PORT, env.HOST, () => {
  console.log(`Cortex http://${env.HOST}:${env.PORT} mode=${env.CORTEX_MODE} providers=${providerSummary(env)}`);
});
