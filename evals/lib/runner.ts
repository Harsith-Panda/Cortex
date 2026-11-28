import type { CaseResult, EvalCase, SuiteResult } from "./types";

export async function runSuite(
  suite: string,
  cases: EvalCase[],
  mode: SuiteResult["mode"] = "replay",
  notes: string[] = [],
): Promise<SuiteResult> {
  const startedAt = new Date().toISOString();
  const results: CaseResult[] = [];
  for (const item of cases) {
    const t0 = Date.now();
    try {
      const checks = await item.run();
      const ok = checks.every((check) => check.ok);
      results.push({
        id: item.id,
        title: item.title,
        layer: item.layer,
        ok,
        checks,
        elapsedMs: Date.now() - t0,
        ...(item.meta ? { meta: item.meta() } : {}),
      });
    } catch (error) {
      results.push({
        id: item.id,
        title: item.title,
        layer: item.layer,
        ok: false,
        checks: [{ name: "run", ok: false, detail: error instanceof Error ? error.message : String(error) }],
        elapsedMs: Date.now() - t0,
      });
    }
  }
  const passed = results.filter((item) => item.ok).length;
  const failed = results.length - passed;
  return {
    suite,
    mode,
    startedAt,
    finishedAt: new Date().toISOString(),
    passed,
    failed,
    cases: results,
    notes,
  };
}

export function printSuite(result: SuiteResult): void {
  console.log(`\n${result.suite}  ${result.passed}/${result.passed + result.failed} passed  mode=${result.mode}`);
  for (const item of result.cases) {
    const mark = item.ok ? "ok" : "FAIL";
    console.log(`  [${mark}] ${item.id}  ${item.title}  (${item.elapsedMs}ms)`);
    if (!item.ok) {
      for (const check of item.checks.filter((c) => !c.ok)) {
        console.log(`         - ${check.name}: ${check.detail ?? "failed"}`);
      }
    }
  }
  for (const note of result.notes ?? []) console.log(`  note: ${note}`);
}
