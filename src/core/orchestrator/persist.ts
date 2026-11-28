import type { DatabaseSync } from "node:sqlite";
import { SAME_SUBJECT, insertTurn, keyOverlap, topicKey, type Outcome } from "../ledger/recall";
import type { RoutedIntent } from "../router/intent";
import { insertRecordedClaim } from "../freshness/store";
import { WINDOWS } from "../freshness/volatility";
import { normalizeForContainment } from "../reader/text";
import type { WorkingRow } from "./rows";
import type { TurnDeps, TurnInput } from "./turn";

/** What this turn did to memory. Shown in the work log so the user can see it. */
export type MemoryResult = {
  outcome: Outcome;
  /** New facts written. */
  saved: number;
  /** Older facts a newer check replaced. */
  replaced: number;
  /** Of the replaced ones, how many said the same thing again. */
  unchanged: number;
  topic: string;
  userTurnId: number;
  assistantTurnId: number;
};

export type PersistOptions = {
  outcome?: Outcome;
  /** The text the question was about, for the topic key. Defaults to the user's text. */
  topicText?: string;
  /** The answer without the code-written "As of" and "asked before" lines. Defaults to the shown text. */
  coreText?: string;
  /** The standalone question, when the user's text was a follow-up or a bare "is that still true?". */
  resolved?: string;
};

export function persistTurn(
  input: TurnInput,
  deps: TurnDeps,
  intent: RoutedIntent["intent"],
  userText: string,
  assistantText: string,
  rows: WorkingRow[],
  userAt: Date,
  options: PersistOptions = {},
): MemoryResult {
  const outcome = options.outcome ?? (rows.length > 0 ? "answered" : "unanswered");
  const key = outcome === "recall" || outcome === "chat" ? null : topicKey(options.topicText ?? userText) || null;
  const userTurnId = insertTurn(deps.db, {
    threadId: input.threadId,
    role: "user",
    text: userText,
    at: userAt,
    timeZone: input.timeZone,
    intent,
    seeded: false,
    outcome,
    topicKey: key,
    resolved: options.resolved ?? null,
  });
  const assistantId = insertTurn(deps.db, {
    threadId: input.threadId,
    role: "assistant",
    text: options.coreText ?? assistantText,
    at: deps.clock.now(),
    timeZone: input.timeZone,
    intent,
    seeded: false,
    outcome,
    topicKey: key,
  });
  const pending = rows.flatMap((row) => (row.pendingClaim ? [row.pendingClaim] : []));
  if (outcome !== "answered" || pending.length === 0 || !key) {
    return { outcome, saved: 0, replaced: 0, unchanged: 0, topic: key ?? "", userTurnId, assistantTurnId: assistantId };
  }
  const added: number[] = [];
  const seen = new Set<string>();
  for (const claim of pending) {
    const dedupe = `${claim.url}|${normalizeForContainment(claim.value)}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    const classified = WINDOWS[claim.volatility];
    added.push(insertRecordedClaim(deps.db, {
      turnId: assistantId,
      entity: claim.entity,
      attribute: claim.attribute,
      value: claim.value,
      quote: claim.quote,
      sourceUrl: claim.url,
      sourceDomain: claim.domain,
      firstParty: claim.firstParty,
      observedAt: deps.clock.now(),
      volatility: claim.volatility,
      trustS: classified.trustS,
      shelfS: classified.shelfS,
      evidenceHash: claim.hash || null,
      evidenceNorm: claim.quote,
      evidenceKind: claim.evidenceKind,
      topicKey: key,
    }));
  }
  const replaced = supersedeOlder(deps.db, key, added);
  return { outcome, saved: added.length, replaced: replaced.replaced, unchanged: replaced.unchanged, topic: key, userTurnId, assistantTurnId: assistantId };
}

/**
 * A newer check of a subject replaces the older records of it. The old ones stay in the table
 * (history, then/now) but are no longer served as the current fact.
 */
export function supersedeOlder(db: DatabaseSync, key: string, newIds: number[]): { replaced: number; unchanged: number } {
  if (newIds.length === 0) return { replaced: 0, unchanged: 0 };
  const current = new Set(newIds);
  const fresh = db
    .prepare(`SELECT id, source_url, value FROM claims WHERE id IN (${newIds.map(() => "?").join(",")})`)
    .all(...newIds) as Array<{ id: number; source_url: string | null; value: string }>;
  const sameNow = new Set(fresh.map((row) => `${row.source_url}|${normalizeForContainment(row.value)}`));
  const older = db
    .prepare("SELECT id, topic_key, source_url, value FROM claims WHERE superseded_by IS NULL AND topic_key IS NOT NULL")
    .all() as Array<{ id: number; topic_key: string; source_url: string | null; value: string }>;
  const mark = db.prepare("UPDATE claims SET superseded_by = ? WHERE id = ?");
  let replaced = 0;
  let unchanged = 0;
  for (const claim of older) {
    if (current.has(claim.id) || keyOverlap(key, claim.topic_key) < SAME_SUBJECT) continue;
    mark.run(newIds[0] ?? null, claim.id);
    replaced += 1;
    if (sameNow.has(`${claim.source_url}|${normalizeForContainment(claim.value)}`)) unchanged += 1;
  }
  return { replaced, unchanged };
}
