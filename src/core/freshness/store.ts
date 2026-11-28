import type { DatabaseSync } from "node:sqlite";
import type { ProbeResult } from "./probe";
import type { Volatility } from "./volatility";

export type RecordedClaim = {
  turnId: number;
  entity: string;
  attribute: string;
  value: string;
  quote: string | null;
  sourceUrl: string | null;
  sourceDomain: string | null;
  firstParty: boolean;
  observedAt: Date;
  volatility: Volatility;
  trustS: number;
  shelfS: number;
  evidenceHash: string | null;
  evidenceNorm: string | null;
  evidenceKind?: "page" | "snippet" | null;
  /** Sorted topic words of the question that produced this claim. Newer claims with the same key replace it. */
  topicKey?: string | null;
  etag?: string | null;
  lastModified?: string | null;
};

export function insertRecordedClaim(db: DatabaseSync, claim: RecordedClaim): number {
  const result = db
    .prepare(
      `INSERT INTO claims (
         turn_id, entity, attribute, value, quote, source_url, source_domain, first_party,
         observed_at, volatility, trust_s, shelf_s, evidence_hash, evidence_norm, etag, last_modified, status, evidence_kind, topic_key
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'recorded', ?, ?)`,
    )
    .run(
      claim.turnId,
      claim.entity,
      claim.attribute,
      claim.value,
      claim.quote,
      claim.sourceUrl,
      claim.sourceDomain,
      claim.firstParty ? 1 : 0,
      claim.observedAt.toISOString(),
      claim.volatility,
      claim.trustS,
      claim.shelfS,
      claim.evidenceHash,
      claim.evidenceNorm,
      claim.etag ?? null,
      claim.lastModified ?? null,
      claim.evidenceKind ?? null,
      claim.topicKey ?? null,
    );
  return Number(result.lastInsertRowid);
}

/** A confirming probe or a live change is a new observation. A failed probe is only a row in probes. */
export function persistProbe(db: DatabaseSync, claimId: number, at: Date, result: ProbeResult): void {
  const verdict = result.verdict.verdict;
  db.prepare(
    `INSERT INTO probes (claim_id, ts, kind, http_status, hash, verdict, note)
     VALUES (?, ?, 'probe', ?, ?, ?, ?)`,
  ).run(
    claimId,
    at.toISOString(),
    result.httpStatus,
    result.hash,
    verdict,
    result.verdict.verdict === "unverifiable" || result.verdict.verdict === "gone"
      ? result.verdict.reason
      : result.verdict.verdict === "changed"
        ? result.verdict.newValue
        : null,
  );
  if (result.verdict.verdict === "confirmed_live") {
    db.prepare(
      `UPDATE claims
       SET status = 'confirmed_live', observed_at = ?, evidence_hash = COALESCE(?, evidence_hash),
           etag = COALESCE(?, etag), last_modified = COALESCE(?, last_modified)
       WHERE id = ?`,
    ).run(at.toISOString(), result.hash, result.etag, result.lastModified, claimId);
    return;
  }
  if (result.verdict.verdict === "changed") {
    db.prepare(
      `UPDATE claims
       SET status = 'changed', value = ?, quote = ?, observed_at = ?, evidence_hash = ?,
           etag = ?, last_modified = ?
       WHERE id = ?`,
    ).run(
      result.verdict.newValue,
      result.verdict.quote,
      at.toISOString(),
      result.hash,
      result.etag,
      result.lastModified,
      claimId,
    );
    return;
  }
  db.prepare("UPDATE claims SET status = ? WHERE id = ?").run(verdict, claimId);
}
