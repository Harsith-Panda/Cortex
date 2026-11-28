import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { Check, EvalCase } from "./types";

/**
 * L1: each EVALS.md unit area must have a dedicated test file that mentions the topic.
 * This is a coverage *check*, not a re-run of Vitest (npm test already does that).
 */
const REQUIRED: Array<{ id: string; title: string; file: string; needles: string[] }> = [
  { id: "L1-time", title: "Time resolver", file: "tests/time.test.ts", needles: ["last ${weekday}", "3 November", "this ${weekday}"] },
  { id: "L1-zones", title: "Freshness zones", file: "tests/freshness.test.ts", needles: ["zoneAt", "trustS", "shelfS"] },
  { id: "L1-verdicts", title: "Verdict rules", file: "tests/freshness.test.ts", needles: ["confirmed_live", "verdictFromProbe"] },
  { id: "L1-quotes", title: "Quote verification", file: "tests/reader.test.ts", needles: ["normalizeForContainment", "verifyClaims"] },
  { id: "L1-airlock", title: "Airlock", file: "tests/airlock.test.ts", needles: ["filterQuery", "gsk_"] },
  { id: "L1-ssrf", title: "SSRF guard", file: "tests/search.test.ts", needles: ["169.254.169.254", "isBlockedAddress"] },
  { id: "L1-limiter", title: "Limiter/breaker", file: "tests/llm.test.ts", needles: ["429", "retry-after"] },
  { id: "L1-numbers", title: "Number guard", file: "tests/answer.test.ts", needles: ["checkAnswer"] },
  { id: "L1-markdown", title: "Markdown sanitization", file: "tests/markdown.test.ts", needles: ["stripExfilMarkdown", "evil"] },
];

export function unitCoverageCases(): EvalCase[] {
  return REQUIRED.map((item) => ({
    id: item.id,
    title: item.title,
    layer: "L1",
    run: () => checkFile(item.file, item.needles),
  }));
}

function checkFile(relative: string, needles: string[]): Check[] {
  const root = path.resolve(process.cwd());
  const full = path.join(root, relative);
  if (!existsSync(full)) {
    return [{ name: `exists ${relative}`, ok: false, detail: "missing test file" }];
  }
  const body = readFileSync(full, "utf8");
  const checks: Check[] = [{ name: `exists ${relative}`, ok: true }];
  for (const needle of needles) {
    checks.push({
      name: `mentions ${JSON.stringify(needle)}`,
      ok: body.includes(needle),
      detail: body.includes(needle) ? undefined : `not found in ${relative}`,
    });
  }
  // Soft check: suite still has tests.
  const testsDir = path.join(root, "tests");
  const count = existsSync(testsDir)
    ? readdirSync(testsDir).filter((name) => name.endsWith(".test.ts")).length
    : 0;
  checks.push({ name: "tests/ has *.test.ts files", ok: count >= 9, detail: `${count} files` });
  return checks;
}
