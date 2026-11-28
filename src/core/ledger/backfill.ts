import type { DatabaseSync } from "node:sqlite";
import { looksUnanswered } from "../answer/quality";

/** `superseded_by` value for facts that were stored from a non-answer and are hidden, not replaced. */
export const DISCARDED = -1;

/**
 * Rows written before turns had an outcome. Recall and chat turns are tagged, and answers that were
 * really refusals ("the excerpts do not contain…") are marked unanswered with their facts hidden.
 * Runs at start-up, only touches rows with no outcome, and is safe to run again.
 */
export function backfillMemory(db: DatabaseSync): { retagged: number; discarded: number } {
  let retagged = 0;
  retagged += Number(db.prepare("UPDATE turns SET outcome = 'recall' WHERE outcome IS NULL AND intent = 'recall'").run().changes);
  retagged += Number(db.prepare("UPDATE turns SET outcome = 'chat' WHERE outcome IS NULL AND intent IN ('chat', 'meta')").run().changes);

  const replies = db
    .prepare("SELECT id, thread_id, text FROM turns WHERE outcome IS NULL AND role = 'assistant' AND seeded = 0 AND provenance = 'recorded'")
    .all() as Array<{ id: number; thread_id: string; text: string }>;
  let discarded = 0;
  for (const reply of replies) {
    if (!looksUnanswered(reply.text)) continue;
    db.prepare("UPDATE turns SET outcome = 'unanswered' WHERE id = ?").run(reply.id);
    db.prepare(
      `UPDATE turns SET outcome = 'unanswered'
       WHERE id = (SELECT MAX(id) FROM turns WHERE thread_id = ? AND role = 'user' AND id < ?) AND outcome IS NULL`,
    ).run(reply.thread_id, reply.id);
    discarded += Number(db.prepare("UPDATE claims SET superseded_by = ? WHERE turn_id = ? AND superseded_by IS NULL").run(DISCARDED, reply.id).changes);
  }
  return { retagged, discarded };
}
