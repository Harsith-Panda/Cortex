import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { SuiteResult } from "./types";

const RESULTS = path.resolve("evals/results");

export function writeResult(name: string, result: SuiteResult | Record<string, unknown>): string {
  mkdirSync(RESULTS, { recursive: true });
  const file = path.join(RESULTS, name.endsWith(".json") ? name : `${name}.json`);
  writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  return file;
}
