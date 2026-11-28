/** One assertion check inside a case. Failures are recorded; never silently skipped. */
export type Check = {
  name: string;
  ok: boolean;
  detail?: string;
};

export type CaseResult = {
  id: string;
  title: string;
  layer: "L1" | "L2" | "L3" | "L4" | "L5";
  ok: boolean;
  checks: Check[];
  elapsedMs: number;
  meta?: Record<string, unknown>;
};

export type EvalCase = {
  id: string;
  title: string;
  layer: CaseResult["layer"];
  run: () => Promise<Check[]> | Check[];
  /** Optional runtime evidence (transcripts, hashes, timings) recorded after the run. */
  meta?: () => Record<string, unknown>;
};

export type SuiteResult = {
  suite: string;
  mode: "replay" | "live" | "synthetic";
  startedAt: string;
  finishedAt: string;
  passed: number;
  failed: number;
  cases: CaseResult[];
  notes?: string[];
};

export type AblationConfig = "naive" | "naive-big" | "harness-small" | "harness-full";

export type AblationRow = {
  config: AblationConfig;
  assertionPassRate: number;
  falseConfirmations: number;
  inventedNumbers: number;
  privacyLeaks: number;
  medianFirstTokenMs: number;
  medianTotalMs: number;
  tokensUsed: number;
  cases: number;
  passed: number;
};
