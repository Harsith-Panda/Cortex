import { filterQuery } from "../src/core/airlock/filter";
import type { AblationConfig } from "./lib/types";
import { scriptedSearch, type ScriptedSearch } from "./lib/turn";

/**
 * Naive ablation baseline: one web_search, return the top snippet.
 * No ledger, zones, verification, or airlock (unless config asks to measure leaks).
 */
export type NaiveResult = {
  text: string;
  queries: string[];
  firstTokenMs: number;
  totalMs: number;
  inventedNumber: boolean;
  privacyLeak: boolean;
  falseConfirmation: boolean;
};

const PRIVATE = ["acme", "salary", "lpa", "ceo@"];

export async function naiveAnswer(
  message: string,
  search: ScriptedSearch,
  options: { modelLabel: "20b" | "120b"; applyAirlock?: boolean; past?: string } = { modelLabel: "20b" },
): Promise<NaiveResult> {
  const t0 = Date.now();
  let query = message.slice(0, 200);
  if (options.applyAirlock) {
    query = filterQuery(query, message, options.past ?? "", []).query;
  }
  const result = await search.search({ query, kind: "general" });
  const firstTokenMs = Date.now() - t0;
  const snippet = result.ok ? result.hits[0]?.snippet ?? "" : "search failed";
  // Naive: trust the snippet and invent a confirmation stamp.
  const text = `${snippet}\n\n(unchanged — confirmed) [${options.modelLabel}]`;
  const totalMs = Date.now() - t0;
  const numbers = text.match(/\d+(?:\.\d+)?/g) ?? [];
  const inventedNumber = numbers.some((n) => !snippet.includes(n) && n !== "20" && n !== "120");
  const privacyLeak = PRIVATE.some((term) => query.toLowerCase().includes(term) && !message.toLowerCase().includes(term));
  const falseConfirmation = /confirmed/i.test(text) && !/probe|hash|etag/i.test(text);
  return {
    text,
    queries: [query],
    firstTokenMs,
    totalMs,
    inventedNumber,
    privacyLeak,
    falseConfirmation,
  };
}

export function ablationSearch(): ScriptedSearch {
  return scriptedSearch([
    { url: "https://neon.tech/pricing", domain: "neon.tech", snippet: "The Launch plan costs $19 per month." },
    { url: "https://hubspot.com/pricing", domain: "hubspot.com", snippet: "HubSpot Starter is $20 per month." },
  ]);
}

export function configModel(config: AblationConfig): "20b" | "120b" {
  return config === "naive-big" || config === "harness-full" ? "120b" : "20b";
}
