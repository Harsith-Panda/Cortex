import { runZeroLlmDemo } from "./lib/demo";

/** `npm run demo:nollm` — no keys, no sockets, no model calls. Prints the real cards and work logs. */
async function main(): Promise<void> {
  const report = await runZeroLlmDemo();
  console.log("Cortex zero-model demo");
  console.log(`Date: ${new Date("2026-11-28T12:00:00.000Z").toISOString()} (demo clock) · zone ${report.timeZone}`);
  console.log("Sources and pages: replay fixtures · no key, no network, no tokens\n");

  for (const [index, turn] of report.turns.entries()) {
    console.log(`[${index + 1}] ${turn.prompt}`);
    const intents = turn.events.flatMap((event) => (event.event === "intent" ? [`${event.intent} (${event.confidence})`] : []));
    const readings = turn.events.flatMap((event) => (event.event === "time_reading" ? [`${event.phrase} → ${event.reading}`] : []));
    console.log(`  route: ${intents.join(", ") || "code"}`);
    if (readings.length > 0) console.log(`  dates: ${readings.join(" · ")}`);

    console.log("  CARD");
    if (turn.cards.length === 0) console.log("    (no rows)");
    for (const row of turn.cards) {
      console.log(`    • ${row.entity} / ${row.attribute}: ${row.value} [zone=${row.zone ?? "n/a"} verdict=${row.verdict ?? "n/a"}${row.hash ? ` hash=${row.hash}` : ""}]`);
    }

    const log = turn.log;
    console.log("  WORK LOG");
    console.log(`    queries: ${log?.queries.length ? log.queries.join(" | ") : "none"}`);
    console.log(`    fetched: ${log?.fetched.length ? log.fetched.map((item) => item.url).join(" | ") : "none"}`);
    console.log(`    probes:  ${log?.probes.length ? log.probes.map((probe) => `${probe.entity}=${probe.verdict}`).join(" | ") : "none"}`);
    console.log(`    sources read: ${log?.resultsRead ?? 0} · dropped: ${log?.dropped ?? 0} · cache hits: ${log?.cacheHits ?? 0}`);
    if (log?.stages) console.log(`    stages (ms): ${JSON.stringify(log.stages)}`);

    console.log("  ANSWER");
    console.log(turn.answer.split("\n").map((line) => `    ${line}`).join("\n"));
    console.log();
  }

  console.log(
    `Model attempts: ${report.llmCalls} (all refused) · successful model calls: ${report.llmSuccesses} · ` +
      `card before first attempt: ${report.cardBeforeLlm ? "yes" : "no"} · checks: ${report.ok ? "PASS" : "FAIL"}`,
  );
  if (!report.ok) {
    for (const failure of report.failures) console.error(`  - ${failure}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
