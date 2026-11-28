import type { DatabaseSync } from "node:sqlite";

export type DeleteThreadResult = {
  turns: number;
  claims: number;
};

/**
 * Remove a whole chat from the ledger: its turns, claims, and probes.
 * Browser sessions are separate — the client drops the local transcript after this.
 */
export function deleteThread(db: DatabaseSync, threadId: string): DeleteThreadResult {
  const turnIds = (
    db.prepare("SELECT id FROM turns WHERE thread_id = ?").all(threadId) as Array<{ id: number }>
  ).map((row) => row.id);
  if (turnIds.length === 0) return { turns: 0, claims: 0 };

  const placeholders = turnIds.map(() => "?").join(",");
  const claimIds = (
    db.prepare(`SELECT id FROM claims WHERE turn_id IN (${placeholders})`).all(...turnIds) as Array<{ id: number }>
  ).map((row) => row.id);

  db.exec("BEGIN");
  try {
    if (claimIds.length > 0) {
      const claimPlace = claimIds.map(() => "?").join(",");
      db.prepare(`DELETE FROM probes WHERE claim_id IN (${claimPlace})`).run(...claimIds);
      // Facts replaced by this thread's claims become current again if they lived in another thread.
      db.prepare(`UPDATE claims SET superseded_by = NULL WHERE superseded_by IN (${claimPlace})`).run(...claimIds);
      db.prepare(`DELETE FROM claims WHERE id IN (${claimPlace})`).run(...claimIds);
    }
    const turns = Number(db.prepare(`DELETE FROM turns WHERE id IN (${placeholders})`).run(...turnIds).changes);
    db.exec("COMMIT");
    return { turns, claims: claimIds.length };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
