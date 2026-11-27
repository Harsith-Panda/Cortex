export type Verdict =
  | { verdict: "confirmed_live"; reformatted: boolean }
  | { verdict: "changed"; oldValue: string; newValue: string; quote: string; url: string }
  | { verdict: "new_since"; quote: string; url: string; asOf: string }
  | { verdict: "unverifiable"; reason: string }
  | { verdict: "gone"; reason: string };

export type ProbeFacts = {
  firstParty: boolean;
  outcome: "ok" | "not_modified" | "timeout" | "http" | "not_found" | "gone" | "js_only" | string;
  sentValidators: boolean;
  regionFound: boolean;
  hashMatches: boolean;
  quoteUnchanged: boolean;
  extracted: boolean;
  valuesEqual: boolean;
  oldValue: string;
  newValue: string;
  newQuote: string;
  url: string;
};

/**
 * Confirmed only from a check made this turn.
 * A 304 counts only when we sent validators stored from our own earlier 200.
 * A third-party page can be quoted ("per X") and cannot confirm.
 */
export function verdictFromProbe(facts: ProbeFacts): Verdict {
  if (!facts.firstParty && (facts.outcome === "ok" || facts.outcome === "not_modified")) {
    return { verdict: "unverifiable", reason: "third_party" };
  }
  if (facts.outcome === "timeout") return { verdict: "unverifiable", reason: "timeout" };
  if (facts.outcome === "gone") return { verdict: "gone", reason: "410" };
  if (facts.outcome === "not_found") return { verdict: "unverifiable", reason: "not_found" };
  if (facts.outcome === "not_modified") {
    if (!facts.sentValidators) return { verdict: "unverifiable", reason: "untrusted_304" };
    return { verdict: "confirmed_live", reformatted: false };
  }
  if (facts.outcome !== "ok") return { verdict: "unverifiable", reason: facts.outcome };
  if (!facts.regionFound) return { verdict: "unverifiable", reason: "missing_region" };
  if (facts.hashMatches || facts.quoteUnchanged) return { verdict: "confirmed_live", reformatted: false };
  if (!facts.extracted) return { verdict: "unverifiable", reason: "reader" };
  if (facts.valuesEqual) return { verdict: "confirmed_live", reformatted: true };
  return {
    verdict: "changed",
    oldValue: facts.oldValue,
    newValue: facts.newValue,
    quote: facts.newQuote,
    url: facts.url,
  };
}

/** A launch found by search since as-of. Lower confidence than a probe of the stored page. */
export function verdictForNewSince(input: {
  quote: string;
  url: string;
  asOf: string;
  tier: "first" | "second" | "other";
}): Verdict {
  if (input.tier === "other") return { verdict: "unverifiable", reason: "third_party" };
  return { verdict: "new_since", quote: input.quote, url: input.url, asOf: input.asOf };
}
