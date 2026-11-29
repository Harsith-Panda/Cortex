import { coreCases } from "./cases/core";
import { degradationCases } from "./cases/degradation";
import { heldoutCases } from "./cases/heldout";
import { heldoutAfterCases } from "./cases/heldout-after";
import { unitCoverageCases } from "./lib/coverage";
import { printSuite, runSuite } from "./lib/runner";
import { writeResult } from "./lib/write";

/**
 * P8 eval entrypoint. Default is replay/synthetic doubles — no live quota.
 * Flags:
 *   --heldout     run both held-out sets (heldout-first.json and heldout-after.json)
 *   --degrade     run L5 degradation suite
 *   --coverage-only
 */
async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const notes = [
    "CORTEX_MODE-style replay: scripted search/LLM doubles, fixture server for probes.",
    "No live provider calls in this run. Numbers below are measured from this machine.",
  ];

  if (!args.has("--heldout") && !args.has("--degrade")) {
    const coverage = await runSuite("unit-coverage", unitCoverageCases(), "replay", notes);
    printSuite(coverage);
    writeResult("unit-coverage.json", coverage);

    const scenarios = await runSuite("scenarios-1-21", coreCases(), "replay", notes);
    printSuite(scenarios);
    writeResult("scenarios.json", scenarios);

    const degradation = await runSuite("degradation", degradationCases(), "replay", notes);
    printSuite(degradation);
    writeResult("degradation.json", degradation);

    if (coverage.failed + scenarios.failed + degradation.failed > 0) {
      process.exitCode = 1;
    }
    return;
  }

  if (args.has("--coverage-only")) {
    const coverage = await runSuite("unit-coverage", unitCoverageCases(), "replay", notes);
    printSuite(coverage);
    writeResult("unit-coverage.json", coverage);
    if (coverage.failed > 0) process.exitCode = 1;
    return;
  }

  if (args.has("--heldout")) {
    const heldout = await runSuite(
      "heldout-first",
      heldoutCases(),
      "replay",
      [...notes, "Held-out first run (before further adaptive tuning)."],
    );
    printSuite(heldout);
    writeResult("heldout-first.json", heldout);

    const after = await runSuite(
      "heldout-after",
      heldoutAfterCases(),
      "replay",
      [...notes, "Genuine post-fix set: new vendors/phrasings targeting the two live failures (B08/B09)."],
    );
    printSuite(after);
    writeResult("heldout-after.json", after);

    if (heldout.failed + after.failed > 0) process.exitCode = 1;
  }

  if (args.has("--degrade")) {
    const degradation = await runSuite("degradation", degradationCases(), "replay", notes);
    printSuite(degradation);
    writeResult("degradation.json", degradation);
    if (degradation.failed > 0) process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
