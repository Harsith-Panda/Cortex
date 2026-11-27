import { readerClaimSchema, type ReaderClaim, type VolatilityHint } from "./schema";
import { normalizeForContainment, stripMarkup, type Sentence } from "./text";

export type VerifiedClaim = {
  entity: string;
  attribute: string;
  value: string;
  unit?: string;
  volatilityHint: VolatilityHint;
  quote: string;
  quoteIds: string[];
  publishedHint?: string;
};

export type VerifyResult = {
  claims: VerifiedClaim[];
  dropped: number;
};

/** Keeps a claim only when the model pointed at real sentence ids and the value is inside that quote. */
export function verifyClaims(payload: unknown, source: string, sentences: Sentence[]): VerifyResult {
  const envelope = readEnvelope(payload);
  if (!envelope) return { claims: [], dropped: 1 };
  const claims: VerifiedClaim[] = [];
  let dropped = 0;
  for (const item of envelope) {
    const parsed = readerClaimSchema.safeParse(item);
    if (!parsed.success) {
      dropped += 1;
      continue;
    }
    const verified = verifyOne(parsed.data, source, sentences);
    if (!verified) dropped += 1;
    else claims.push(verified);
  }
  return { claims, dropped };
}

function verifyOne(claim: ReaderClaim, source: string, sentences: Sentence[]): VerifiedClaim | null {
  const quote = quoteSpan(claim.quote_ids, sentences, source);
  if (!quote) return null;
  const entity = stripMarkup(claim.entity);
  const attribute = stripMarkup(claim.attribute);
  const value = stripMarkup(claim.value);
  const unit = claim.unit ? stripMarkup(claim.unit) : "";
  if (!entity || !attribute || !value) return null;
  if (entity.length > 80 || attribute.length > 40 || value.length > 120) return null;
  const normQuote = normalizeForContainment(quote);
  const normSource = normalizeForContainment(source);
  if (!normSource.includes(normQuote)) return null;
  if (!normalizeForContainment(value).length || !normQuote.includes(normalizeForContainment(value))) return null;
  if (!normSource.includes(normalizeForContainment(entity))) return null;
  const published = claim.published_hint ? stripMarkup(claim.published_hint) : "";
  const publishedOk = published.length > 0 && normSource.includes(normalizeForContainment(published));
  return {
    entity,
    attribute,
    value,
    ...(unit.length > 0 && unit.length <= 24 ? { unit } : {}),
    volatilityHint: claim.volatility_hint,
    quote,
    quoteIds: [...claim.quote_ids],
    ...(publishedOk ? { publishedHint: published } : {}),
  };
}

function quoteSpan(ids: string[], sentences: Sentence[], source: string): string | null {
  const indexes = ids.map((id) => sentences.findIndex((sentence) => sentence.id === id));
  if (indexes.some((index) => index < 0)) return null;
  const min = Math.min(...indexes);
  const max = Math.max(...indexes);
  for (let index = min; index <= max; index += 1) {
    if (!ids.includes(sentences[index]?.id ?? "")) return null;
  }
  const start = sentences[min]?.start;
  const end = sentences[max]?.end;
  if (start == null || end == null) return null;
  return source.slice(start, end);
}

function readEnvelope(payload: unknown): unknown[] | null {
  if (typeof payload === "string") {
    try {
      return readEnvelope(JSON.parse(payload) as unknown);
    } catch {
      return null;
    }
  }
  if (!payload || typeof payload !== "object" || !("claims" in payload)) return null;
  const claims = (payload as { claims: unknown }).claims;
  return Array.isArray(claims) ? claims : null;
}
