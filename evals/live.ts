import { openLedger } from "../src/core/ledger/db";
import { systemClock } from "../src/core/time/clock";
import { loadEnv } from "../src/server/env";
import { blindCases } from "./cases/blind";
import {
  createLiveRuntime,
  liveSecrets,
  redactSecrets,
  requireLiveKeys,
  runLiveTurn,
  summarizeTurn,
  type LiveCaseResult,
} from "./lib/live";
import { printSuite, runSuite } from "./lib/runner";
import type { EvalCase, SuiteResult } from "./lib/types";
import { writeResult } from "./lib/write";

/**
 * Blind live eval. Opt-in because it spends real provider quota:
 *   npm run eval:live -- --yes [--limit=4]
 * Cases live in evals/cases/blind.ts and are never used to tune the harness.
 */
async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (!args.has("--yes")) {
    console.error("eval:live spends real Groq/Tavily quota. Run: npm run eval:live -- --yes");
    process.exitCode = 1;
    return;
  }
  const env = loadEnv();
  const missing = requireLiveKeys(env);
  if (missing) {
    console.error(missing);
    process.exitCode = 1;
    return;
  }

  const limitArg = process.argv.find((arg) => arg.startsWith("--limit="));
  const limit = limitArg ? Math.max(1, Number(limitArg.slice(8)) || blindCases().length) : blindCases().length;
  const secrets = liveSecrets(env);
  const db = openLedger(":memory:");
  try {
    const runtime = createLiveRuntime(env, db, systemClock());
    const cases: EvalCase[] = blindCases().slice(0, limit).map((item) => {
      let observed: LiveCaseResult = { records: [], queries: [] };
      let calls = 0;
      let llmCalls = 0;
      let llmFailures = 0;
      return {
        id: item.id,
        title: item.title,
        layer: item.layer,
        run: async () => {
          const startCalls = runtime.counter.calls;
          const startQueries = runtime.counter.queries.length;
          const startLlmCalls = runtime.counter.llmCalls;
          const startLlmFailures = runtime.counter.llmFailures;
          const records = [];
          for (const prompt of item.turns) {
            records.push(await runLiveTurn(runtime, {
              message: prompt,
              threadId: item.threadId,
              timeZone: env.USER_TIMEZONE,
            }));
          }
          observed = { records, queries: runtime.counter.queries.slice(startQueries) };
          calls = runtime.counter.calls - startCalls;
          llmCalls = runtime.counter.llmCalls - startLlmCalls;
          llmFailures = runtime.counter.llmFailures - startLlmFailures;
          return item.check(observed);
        },
        meta: () => ({
          transcript: observed.records.map((record) => summarizeTurn(record, secrets)),
          searchCalls: calls,
          llmCalls,
          llmFailures,
          queries: observed.queries.map((query) => redactSecrets(query, secrets)),
        }),
      };
    });

    const suite = await runSuite("live-blind", cases, "live", [
      "Live Groq + Tavily calls against the real web; no replay doubles.",
      "Blind prompts written after the harness was frozen; never used to tune zones, guards or prompts.",
      "Transcripts are redacted and bounded; page bodies and API keys are not stored.",
      `Model: speaker=${env.CORTEX_MODEL_SPEAKER}, reader=${env.CORTEX_MODEL_READER}.`,
    ]);
    // Redact before printing too: a failed check detail can quote model output.
    const sanitized = JSON.parse(redactSecrets(JSON.stringify(suite), secrets)) as SuiteResult;
    printSuite(sanitized);
    writeResult("live-blind.json", sanitized);
    if (suite.failed > 0) process.exitCode = 1;
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
