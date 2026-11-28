import type { DatabaseSync } from "node:sqlite";

export type PruneResult = {
  /** Logical bytes in use: (page_count - freelist_count) * page_size. Not the on-disk file size. */
  beforeBytes: number;
  afterBytes: number;
  removedTurns: number;
  removedClaims: number;
};

/**
 * Live bytes, not `statSync().size`: SQLite DELETE puts pages on the freelist for reuse and
 * does not truncate the file. On a small volume VACUUM would need a second copy of the DB
 * and can fail, so the cap is enforced on pages actually in use instead.
 */
function liveBytes(db: DatabaseSync): number {
  const page = db.prepare("PRAGMA page_size").get() as { page_size: number | string };
  const count = db.prepare("PRAGMA page_count").get() as { page_count: number | string };
  const free = db.prepare("PRAGMA freelist_count").get() as { freelist_count: number | string };
  const pages = Math.max(0, Number(count.page_count) - Number(free.freelist_count));
  return pages * Number(page.page_size);
}

/**
 * Drop oldest non-seeded turns (and their claims/probes) when live bytes exceed `maxBytes`.
 * Seeded demo history is never deleted. No-op for `:memory:`.
 */
export function pruneLedgerIfNeeded(db: DatabaseSync, dbPath: string, maxBytes: number): PruneResult | null {
  if (maxBytes <= 0 || dbPath === ":memory:") return null;
  const beforeBytes = liveBytes(db);
  if (beforeBytes <= maxBytes) {
    return { beforeBytes, afterBytes: beforeBytes, removedTurns: 0, removedClaims: 0 };
  }

  let removedTurns = 0;
  let removedClaims = 0;
  // Drop to ~75% of the cap so the next spike has room (e.g. 350 MB → ~260 MB).
  const target = Math.floor(maxBytes * 0.75);

  for (let step = 0; step < 64; step += 1) {
    if (liveBytes(db) <= target) break;

    const batch = db
      .prepare(
        `SELECT id FROM turns
         WHERE seeded = 0
         ORDER BY utc_ts ASC, id ASC
         LIMIT 8`,
      )
      .all() as Array<{ id: number }>;
    if (batch.length === 0) break;

    const turnIds = batch.map((row) => row.id);
    const placeholders = turnIds.map(() => "?").join(",");
    const claimIds = (
      db.prepare(`SELECT id FROM claims WHERE turn_id IN (${placeholders})`).all(...turnIds) as Array<{ id: number }>
    ).map((row) => row.id);

    db.exec("BEGIN");
    try {
      if (claimIds.length > 0) {
        const claimPlace = claimIds.map(() => "?").join(",");
        db.prepare(`DELETE FROM probes WHERE claim_id IN (${claimPlace})`).run(...claimIds);
        db.prepare(`UPDATE claims SET superseded_by = NULL WHERE superseded_by IN (${claimPlace})`).run(...claimIds);
        removedClaims += Number(db.prepare(`DELETE FROM claims WHERE id IN (${claimPlace})`).run(...claimIds).changes);
      }
      removedTurns += Number(db.prepare(`DELETE FROM turns WHERE id IN (${placeholders})`).run(...turnIds).changes);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  return { beforeBytes, afterBytes: liveBytes(db), removedTurns, removedClaims };
}
