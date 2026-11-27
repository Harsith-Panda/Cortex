import { VOLATILITY_HINTS, type VolatilityHint } from "../reader/schema";

/** How long we serve a claim without looking again. Not how long the fact stays true. */
export const VOLATILITY = VOLATILITY_HINTS;
export type Volatility = VolatilityHint;

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const WINDOWS: Record<Volatility, { trustS: number; shelfS: number }> = {
  live: { trustS: 0, shelfS: HOUR },
  price: { trustS: 10 * MINUTE, shelfS: 7 * DAY },
  release: { trustS: HOUR, shelfS: 14 * DAY },
  policy: { trustS: DAY, shelfS: 60 * DAY },
  stable: { trustS: 30 * DAY, shelfS: 365 * DAY },
};

/** Most volatile first, so "stock price" is live and a model hint cannot stretch the window. */
const RULES: Array<{ volatility: Volatility; pattern: RegExp }> = [
  { volatility: "live", pattern: /\b(stocks?|scores?|outages?|weather)\b/i },
  { volatility: "price", pattern: /\b(pric(?:e|es|ing)|plans?|fees?|free[- ]tier)\b/i },
  { volatility: "release", pattern: /\b(versions?|features?|launch(?:es|ed)?|shipped|changelog)\b/i },
  { volatility: "policy", pattern: /\b(terms|rules|regulations?|polic(?:y|ies))\b/i },
  { volatility: "stable", pattern: /\b(definitions?|history|specs?|specifications?)\b/i },
];

export type VolatilitySource = "rule" | "hint" | "default";

export function classifyVolatility(input: {
  entity?: string;
  attribute?: string;
  quote?: string;
  hint?: string | null;
}): { volatility: Volatility; trustS: number; shelfS: number; source: VolatilitySource } {
  const haystack = `${input.attribute ?? ""} ${input.entity ?? ""} ${input.quote ?? ""}`;
  const rule = RULES.find((item) => item.pattern.test(haystack));
  if (rule) return { ...WINDOWS[rule.volatility], volatility: rule.volatility, source: "rule" };
  const hint = boundedHint(input.hint);
  if (hint) return { ...WINDOWS[hint], volatility: hint, source: "hint" };
  return { ...WINDOWS.release, volatility: "release", source: "default" };
}

function boundedHint(hint: string | null | undefined): Volatility | null {
  if (!hint) return null;
  return VOLATILITY.includes(hint as Volatility) ? (hint as Volatility) : null;
}
