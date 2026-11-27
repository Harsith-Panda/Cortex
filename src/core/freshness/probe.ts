import { normalizeForContainment } from "../reader/text";
import { fetchPage, type FetchDeps, type FetchResult } from "../../search/fetch";
import { locateEvidence, looksJsOnly } from "./region";
import { verdictFromProbe, type ProbeFacts, type Verdict } from "./verdict";

export type ProbeTarget = {
  url: string;
  quote: string;
  value: string;
  firstParty: boolean;
  evidenceHash: string;
  etag?: string | null;
  lastModified?: string | null;
};

export type ProbeResult = {
  verdict: Verdict;
  hash: string | null;
  etag: string | null;
  lastModified: string | null;
  httpStatus: number | null;
};

export type RegionReader = (region: string) => Promise<{ value: string; quote: string } | null>;

export async function probeClaim(
  claim: ProbeTarget,
  deps: { fetchDeps?: FetchDeps; readRegion?: RegionReader } = {},
): Promise<ProbeResult> {
  const headers: Record<string, string> = { "cache-control": "no-cache" };
  if (claim.etag) headers["if-none-match"] = claim.etag;
  if (claim.lastModified) headers["if-modified-since"] = claim.lastModified;
  const fetched = await fetchPage(claim.url, { ...deps.fetchDeps, headers });
  return judge(claim, fetched, deps.readRegion);
}

export async function probeAll(
  claims: ProbeTarget[],
  deps: { fetchDeps?: FetchDeps; readRegion?: RegionReader } = {},
): Promise<ProbeResult[]> {
  return Promise.all(claims.map((claim) => probeClaim(claim, deps)));
}

async function judge(claim: ProbeTarget, fetched: FetchResult, readRegion: RegionReader | undefined): Promise<ProbeResult> {
  const sentValidators = Boolean(claim.etag || claim.lastModified);
  const base = {
    firstParty: claim.firstParty,
    sentValidators,
    regionFound: false,
    hashMatches: false,
    quoteUnchanged: false,
    extracted: false,
    valuesEqual: false,
    oldValue: claim.value,
    newValue: "",
    newQuote: "",
    url: claim.url,
  };

  if (!fetched.ok && fetched.reason === "not_modified") {
    return finish(verdictFromProbe({ ...base, outcome: "not_modified" }), {
      hash: claim.evidenceHash,
      etag: fetched.etag ?? claim.etag ?? null,
      lastModified: fetched.lastModified ?? claim.lastModified ?? null,
      httpStatus: 304,
    });
  }
  if (!fetched.ok) {
    const outcome = fetched.reason === "timeout"
      ? "timeout"
      : fetched.reason === "http" && fetched.status === 404
        ? "not_found"
        : fetched.reason === "http" && fetched.status === 410
          ? "gone"
          : fetched.reason;
    return finish(verdictFromProbe({ ...base, outcome }), {
      hash: null,
      etag: null,
      lastModified: null,
      httpStatus: fetched.status ?? null,
    });
  }

  if (looksJsOnly(fetched.text)) {
    return finish(verdictFromProbe({ ...base, outcome: "js_only" }), {
      hash: null,
      etag: fetched.etag,
      lastModified: fetched.lastModified,
      httpStatus: fetched.status,
    });
  }

  const located = locateEvidence(fetched.text, claim.quote);
  if (!located) {
    return finish(verdictFromProbe({ ...base, outcome: "ok" }), {
      hash: null,
      etag: fetched.etag,
      lastModified: fetched.lastModified,
      httpStatus: fetched.status,
    });
  }

  const hashMatches = located.hash === claim.evidenceHash;
  const quoteUnchanged = normalizeForContainment(located.quote) === normalizeForContainment(claim.quote)
    && normalizeForContainment(located.quote).includes(normalizeForContainment(claim.value));
  let facts: ProbeFacts = {
    ...base,
    outcome: "ok",
    regionFound: true,
    hashMatches,
    quoteUnchanged,
  };
  if (!hashMatches && !quoteUnchanged && readRegion) {
    const extracted = await readRegion(located.region);
    if (extracted && valueInQuote(extracted.value, extracted.quote, located.region)) {
      facts = {
        ...facts,
        extracted: true,
        newValue: extracted.value,
        newQuote: extracted.quote,
        valuesEqual: normalizeForContainment(extracted.value) === normalizeForContainment(claim.value),
      };
    }
  }
  return finish(verdictFromProbe(facts), {
    hash: located.hash,
    etag: fetched.etag,
    lastModified: fetched.lastModified,
    httpStatus: fetched.status,
  });
}

function valueInQuote(value: string, quote: string, region: string): boolean {
  const normalizedQuote = normalizeForContainment(quote);
  const normalizedRegion = normalizeForContainment(region);
  const normalizedValue = normalizeForContainment(value);
  return normalizedValue.length > 0
    && normalizedQuote.includes(normalizedValue)
    && normalizedRegion.includes(normalizedQuote);
}

function finish(
  verdict: Verdict,
  meta: { hash: string | null; etag: string | null; lastModified: string | null; httpStatus: number | null },
): ProbeResult {
  return { verdict, ...meta };
}
