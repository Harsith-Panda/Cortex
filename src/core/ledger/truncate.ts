import type { DatabaseSync } from "node:sqlite";

export type TruncateResult = {
  /** User + assistant turns removed (the edited one and everything after). */
  turns: number;
  /** Facts removed with those turns. */
  claims: number;
  /** Older facts whose replacement was deleted, restored as current. */
  restored: number;
};

/**
 * Edit / rewind: remove a user turn and every later turn in the same thread, with their claims
 * and probes. Facts that those deleted turns had superseded are restored (superseded_by cleared),
 * so memory matches the conversation that remains.
 */
export function truncateFromTurn(db: DatabaseSync, threadId: string, userTurnId: number): TruncateResult {
  const turn = db.prepare("SELECT id, thread_id, role, seeded FROM turns WHERE id = ?").get(userTurnId) as
    | { id: number; thread_id: string; role: string; seeded: number }
    | undefined;
  if (!turn || turn.thread_id !== threadId) {
    throw new Error("That message is not in this chat.");
  }
  if (turn.role !== "user") throw new Error("Only a user prompt can be edited.");
  if (turn.seeded === 1) throw new Error("Demo history cannot be edited.");

  const doomed = db
    .prepare("SELECT id FROM turns WHERE thread_id = ? AND id >= ?")
    .all(threadId, userTurnId) as Array<{ id: number }>;
  const turnIds = doomed.map((row) => row.id);
  if (turnIds.length === 0) return { turns: 0, claims: 0, restored: 0 };

  const placeholders = turnIds.map(() => "?").join(",");
  const claimIds = (
    db.prepare(`SELECT id FROM claims WHERE turn_id IN (${placeholders})`).all(...turnIds) as Array<{ id: number }>
  ).map((row) => row.id);

  db.exec("BEGIN");
  try {
    let restored = 0;
    if (claimIds.length > 0) {
      const claimPlace = claimIds.map(() => "?").join(",");
      db.prepare(`DELETE FROM probes WHERE claim_id IN (${claimPlace})`).run(...claimIds);
      // A newer check that we are deleting may have replaced older facts. Those older facts become current again.
      restored = Number(
        db.prepare(`UPDATE claims SET superseded_by = NULL WHERE superseded_by IN (${claimPlace})`).run(...claimIds).changes,
      );
      db.prepare(`DELETE FROM claims WHERE id IN (${claimPlace})`).run(...claimIds);
    }
    const turns = Number(db.prepare(`DELETE FROM turns WHERE id IN (${placeholders})`).run(...turnIds).changes);
    db.exec("COMMIT");
    return { turns, claims: claimIds.length, restored };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Resolve the nth user message in a thread (0-based among user turns), for clients that only know the position. */
export function userTurnAt(db: DatabaseSync, threadId: string, userIndex: number): number | null {
  const rows = db
    .prepare("SELECT id FROM turns WHERE thread_id = ? AND role = 'user' ORDER BY id ASC")
    .all(threadId) as Array<{ id: number }>;
  return rows[userIndex]?.id ?? null;
}
