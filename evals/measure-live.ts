import { openLedger } from "../src/core/ledger/db";
import { systemClock } from "../src/core/time/clock";
import { loadEnv } from "../src/server/env";
import {
  createLiveRuntime,
  liveSecrets,
  median,
  redactSecrets,
  requireLiveKeys,
  runLiveTurn,
  summarizeTurn,
  type TurnTimings,
} from "./lib/live";
import { writeResult } from "./lib/write";

/**
 * Live latency measurement. Opt-in:
 *   npm run measure:live -- --yes [--passes=2]
 * Reports card/first-token/total from real SSE events and real providers.
 */
type Scenario = {
  label: string;
  threadPrefix: string;
  turns: string[];
  /** Which turn is measured; earlier turns are warm-up/memory setup. */
  measured: number;
};

const SCENARIOS: Scenario[] = [
  { label: "chat", threadPrefix: "measure-chat", turns: ["hello there"], measured: 0 },
  { label: "fresh_search", threadPrefix: "measure-fresh", turns: ["What does Neon Launch cost right now?"], measured: 0 },
  {
    label: "recheck",
    threadPrefix: "measure-recheck",
    turns: ["What does Neon Launch cost?", "Has the Neon Launch price changed since your last answer?"],
    measured: 1,
  },
  {
    label: "shortlist_recheck",
    threadPrefix: "measure-shortlist",
    turns: ["Shortlist 5 CRM tools for a 20-person sales team.", "On Monday we shortlisted 5 CRM tools. Has any pricing changed since?"],
    measured: 1,
  },
];

function medianOrNull(values: Array<number | null>): number | null {
  const numbers = values.filter((value): value is number => value != null);
  return numbers.length === 0 ? null : median(numbers);
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (!args.has("--yes")) {
    console.error("measure:live spends real Groq/Tavily quota. Run: npm run measure:live -- --yes");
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
  const passesArg = process.argv.find((arg) => arg.startsWith("--passes="));
  const passes = passesArg ? Math.max(1, Number(passesArg.slice(9)) || 2) : 2;
  const secrets = liveSecrets(env);
  const clock = systemClock();
  const startedAt = new Date().toISOString();
  const scenarios = [];

  for (const scenario of SCENARIOS) {
    const samples: Array<TurnTimings & { at: string; llmCalls: number; searchCalls: number }> = [];
    let warmup: Record<string, unknown> | null = null;
    let measuredLlmCalls = 0;
    let measuredSearchCalls = 0;
    for (let pass = 0; pass < passes; pass += 1) {
      const db = openLedger(":memory:");
      try {
        const runtime = createLiveRuntime(env, db, clock);
        const records = [];
        for (let index = 0; index < scenario.turns.length; index += 1) {
          const beforeLlm = runtime.counter.llmCalls;
          const beforeSearch = runtime.counter.calls;
          const record = await runLiveTurn(runtime, {
            message: scenario.turns[index]!,
            threadId: `${scenario.threadPrefix}-${pass}`,
            timeZone: env.USER_TIMEZONE,
          });
          records.push(record);
          if (index === scenario.measured) {
            measuredLlmCalls = runtime.counter.llmCalls - beforeLlm;
            measuredSearchCalls = runtime.counter.calls - beforeSearch;
          }
          if (index === 0 && scenario.measured > 0 && pass === 0) {
            warmup = summarizeTurn(record, secrets);
          }
        }
        const measured = records[scenario.measured]!;
        samples.push({
          ...measured.timings,
          at: new Date().toISOString(),
          llmCalls: measuredLlmCalls,
          searchCalls: measuredSearchCalls,
        });
      } finally {
        db.close();
      }
    }
    scenarios.push({
      label: scenario.label,
      n: samples.length,
      medianCardMs: medianOrNull(samples.map((sample) => sample.cardMs)),
      medianFirstTokenMs: medianOrNull(samples.map((sample) => sample.firstTokenMs)),
      medianTotalMs: medianOrNull(samples.map((sample) => sample.totalMs)),
      samples,
      ...(warmup ? { warmup } : {}),
    });
  }

  const payload = {
    suite: "latency-live",
    mode: "live",
    startedAt,
    finishedAt: new Date().toISOString(),
    machine: { platform: process.platform, arch: process.arch, node: process.version },
    providers: {
      llm: [env.CORTEX_MODEL_SPEAKER, env.CORTEX_MODEL_READER],
      search: env.EXA_API_KEY.length > 0 ? "tavily+exa" : "tavily",
    },
    caveats: [
      "Real Groq/Tavily calls against the live web; no replay doubles.",
      "Card/first-token times are measured when the SSE event arrives; total includes the whole turn.",
      "Free-tier latency is noisy; these are observed samples, not a benchmark claim.",
    ],
    passes,
    scenarios,
  };
  const sanitized = JSON.parse(redactSecrets(JSON.stringify(payload), secrets)) as Record<string, unknown>;
  writeResult("latency-live.json", sanitized);
  console.log("Live latency medians (ms)");
  for (const row of scenarios) {
    console.log(`  ${row.label}: card=${row.medianCardMs ?? "n/a"} firstToken=${row.medianFirstTokenMs ?? "n/a"} total=${row.medianTotalMs ?? "n/a"}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
