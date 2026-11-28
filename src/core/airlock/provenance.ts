import type { DatabaseSync } from "node:sqlite";

/**
 * Terms that appeared in search-derived claims (have a source URL) are public:
 * the airlock may keep them in outbound queries even if they also sat in past chat.
 */
export function webTerms(db: DatabaseSync): string[] {
  const rows = db
    .prepare(
      `SELECT entity, attribute, value FROM claims
       WHERE superseded_by IS NULL AND source_url IS NOT NULL AND TRIM(source_url) != ''`,
    )
    .all() as Array<{ entity: string; attribute: string; value: string }>;
  return rows.flatMap((row) => [row.entity, row.attribute, row.value]);
}

/**
 * Every past user message on this machine (all threads). Words that appear only here
 * and not in the current message are treated as private unless they are also web terms.
 */
export function pastPrivateText(db: DatabaseSync): string {
  const rows = db
    .prepare("SELECT text FROM turns WHERE role = 'user' ORDER BY utc_ts ASC")
    .all() as Array<{ text: string }>;
  return rows.map((row) => row.text).join("\n");
}
