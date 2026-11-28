import type { DatabaseSync } from "node:sqlite";
import { isMemoryQuestion } from "../router/memory";
import { SAME_SUBJECT, keyOverlap, toFtsMatch, topicKey, type Intent, type Outcome } from "./recall";

export type ListedTurn = {
  id: number;
  threadId: string;
  role: "user" | "assistant";
  text: string;
  utcTs: string;
  timeZone: string;
  localDate: string;
  intent: Intent | null;
  seeded: boolean;
  outcome: Outcome | null;
  provenance: "recorded" | "user";
  topicKey: string | null;
  /** The standalone question this turn was answered as, when it differs from what the user typed. */
  resolved: string | null;
};

export type ListedClaim = {
  id: number;
  turnId: number;
  threadId: string;
  entity: string;
  attribute: string;
  value: string;
  unit: string | null;
  quote: string | null;
  sourceUrl: string | null;
  sourceDomain: string | null;
  firstParty: boolean;
  observedAt: string;
  volatility: string;
  trustS: number | null;
  shelfS: number | null;
  evidenceHash: string | null;
  etag: string | null;
  lastModified: string | null;
  status: string;
  seeded: boolean;
  evidenceKind: string | null;
  /** Id of the newer claim that replaced this one, or null when this is the current record. */
  supersededBy: number | null;
};

export type ThreadSummary = {
  threadId: string;
  updated: string;
  text: string;
  seeded: boolean;
};

type TurnRow = {
  id: number;
  thread_id: string;
  role: "user" | "assistant";
  text: string;
  utc_ts: string;
  tz: string;
  local_date: string;
  intent: Intent | null;
  seeded: number;
  outcome: Outcome | null;
  provenance: string | null;
  topic_key: string | null;
  resolved: string | null;
};

export function listThreads(db: DatabaseSync): ThreadSummary[] {
  const rows = db
    .prepare(
      `SELECT thread_id, MAX(utc_ts) AS updated, MAX(seeded) AS seeded,
              COALESCE(
                (SELECT text FROM turns t2 WHERE t2.thread_id = turns.thread_id AND t2.role = 'user' ORDER BY t2.utc_ts ASC LIMIT 1),
                ''
              ) AS text
       FROM turns GROUP BY thread_id ORDER BY updated DESC`,
    )
    .all() as Array<{ thread_id: string; updated: string; seeded: number; text: string }>;
  return rows.map((row) => ({
    threadId: row.thread_id,
    updated: row.updated,
    text: row.text,
    seeded: row.seeded === 1,
  }));
}

export function listThreadTurns(db: DatabaseSync, threadId: string): ListedTurn[] {
  const rows = db.prepare("SELECT * FROM turns WHERE thread_id = ? ORDER BY utc_ts ASC").all(threadId) as TurnRow[];
  return rows.map(mapTurn);
}

export function turnsInRange(db: DatabaseSync, threadId: string, startDate: string, endDate: string): ListedTurn[] {
  const rows = db
    .prepare(
      `SELECT * FROM turns WHERE thread_id = ? AND local_date >= ? AND local_date <= ? ORDER BY utc_ts ASC`,
    )
    .all(threadId, startDate, endDate) as TurnRow[];
  return rows.map(mapTurn);
}

export function nearestUserTurns(db: DatabaseSync, threadId: string, isoDate: string, limit = 3): ListedTurn[] {
  const rows = db
    .prepare("SELECT * FROM turns WHERE thread_id = ? AND role = 'user' ORDER BY utc_ts ASC")
    .all(threadId) as TurnRow[];
  return rows
    .map(mapTurn)
    .sort((a, b) => Math.abs(dateValue(a.localDate) - dateValue(isoDate)) - Math.abs(dateValue(b.localDate) - dateValue(isoDate)))
    .slice(0, limit);
}

export function claimsBetween(db: DatabaseSync, startDate: string, endDate: string): ListedClaim[] {
  const rows = db
    .prepare(
      `SELECT claims.*, turns.seeded AS turn_seeded, turns.thread_id
       FROM claims JOIN turns ON turns.id = claims.turn_id
       WHERE turns.local_date >= ? AND turns.local_date <= ? AND claims.superseded_by IS NULL
       ORDER BY claims.observed_at ASC`,
    )
    .all(startDate, endDate) as ClaimRow[];
  return rows.map(mapClaim);
}

export function turnsBetween(db: DatabaseSync, startDate: string, endDate: string): ListedTurn[] {
  const rows = db
    .prepare("SELECT * FROM turns WHERE local_date >= ? AND local_date <= ? ORDER BY utc_ts ASC")
    .all(startDate, endDate) as TurnRow[];
  return rows.map(mapTurn);
}

/** Topic match across every thread. bm25 puts the closest claim first. */
export function claimsMatching(db: DatabaseSync, topic: string, limit = 8): ListedClaim[] {
  const match = toFtsMatch(topic);
  if (!match) return [];
  const rows = db
    .prepare(
      `SELECT claims.*, turns.seeded AS turn_seeded, turns.thread_id
       FROM claims JOIN claims_fts ON claims_fts.rowid = claims.id
       JOIN turns ON turns.id = claims.turn_id
       WHERE claims_fts MATCH ? AND claims.superseded_by IS NULL
       ORDER BY bm25(claims_fts)
       LIMIT ?`,
    )
    .all(match, limit) as ClaimRow[];
  return rows.map(mapClaim);
}

export function latestUserStatement(db: DatabaseSync): string | null {
  const row = db
    .prepare("SELECT text FROM turns WHERE provenance = 'user' ORDER BY utc_ts DESC LIMIT 1")
    .get() as { text: string } | undefined;
  return row?.text ?? null;
}

export function claimsInRange(db: DatabaseSync, threadId: string, startDate: string, endDate: string): ListedClaim[] {
  const rows = db
    .prepare(
      `SELECT claims.*, turns.seeded AS turn_seeded, turns.thread_id
       FROM claims JOIN turns ON turns.id = claims.turn_id
       WHERE turns.thread_id = ? AND turns.local_date >= ? AND turns.local_date <= ? AND claims.superseded_by IS NULL
       ORDER BY claims.observed_at ASC`,
    )
    .all(threadId, startDate, endDate) as ClaimRow[];
  return rows.map(mapClaim);
}

export function latestClaims(db: DatabaseSync, threadId: string, limit = 8): ListedClaim[] {
  const all = threadId === "*";
  const rows = db
    .prepare(
      `SELECT claims.*, turns.seeded AS turn_seeded, turns.thread_id
       FROM claims JOIN turns ON turns.id = claims.turn_id
       WHERE claims.superseded_by IS NULL ${all ? "" : "AND turns.thread_id = ?"}
       ORDER BY claims.observed_at DESC LIMIT ?`,
    )
    .all(...(all ? [limit] : [threadId, limit])) as ClaimRow[];
  return rows.map(mapClaim);
}

export function pastUserText(db: DatabaseSync, threadId: string): string {
  const rows = db
    .prepare("SELECT text FROM turns WHERE thread_id = ? AND role = 'user' ORDER BY utc_ts ASC")
    .all(threadId) as Array<{ text: string }>;
  return rows.map((row) => row.text).join("\n");
}

/** The assistant reply that followed a user turn in the same thread. */
export function nextAssistantTurn(db: DatabaseSync, turn: { id: number; threadId: string }): ListedTurn | null {
  const row = db
    .prepare("SELECT * FROM turns WHERE thread_id = ? AND role = 'assistant' AND id > ? ORDER BY id ASC LIMIT 1")
    .get(turn.threadId, turn.id) as TurnRow | undefined;
  return row ? mapTurn(row) : null;
}

/** The user question that an assistant turn answered. */
export function userTurnBefore(db: DatabaseSync, assistantTurnId: number): ListedTurn | null {
  const assistant = db.prepare("SELECT thread_id FROM turns WHERE id = ?").get(assistantTurnId) as { thread_id: string } | undefined;
  if (!assistant) return null;
  const row = db
    .prepare("SELECT * FROM turns WHERE thread_id = ? AND role = 'user' AND id < ? ORDER BY id DESC LIMIT 1")
    .get(assistant.thread_id, assistantTurnId) as TurnRow | undefined;
  return row ? mapTurn(row) : null;
}

export function lastUserTurn(db: DatabaseSync, threadId: string): ListedTurn | null {
  const row = db
    .prepare("SELECT * FROM turns WHERE thread_id = ? AND role = 'user' ORDER BY id DESC LIMIT 1")
    .get(threadId) as TurnRow | undefined;
  return row ? mapTurn(row) : null;
}

export function claimsForTurn(db: DatabaseSync, turnId: number): ListedClaim[] {
  const rows = db
    .prepare(
      `SELECT claims.*, turns.seeded AS turn_seeded, turns.thread_id
       FROM claims JOIN turns ON turns.id = claims.turn_id
       WHERE claims.turn_id = ? ORDER BY claims.id ASC`,
    )
    .all(turnId) as ClaimRow[];
  return rows.map(mapClaim);
}

export function turnCount(db: DatabaseSync): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM turns").get() as { n: number };
  return row.n;
}

function dateValue(isoDate: string): number {
  const [year, month, day] = isoDate.split("-").map(Number);
  return Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1);
}

function mapTurn(row: TurnRow): ListedTurn {
  return {
    id: Number(row.id),
    threadId: row.thread_id,
    role: row.role,
    text: row.text,
    utcTs: row.utc_ts,
    timeZone: row.tz,
    localDate: row.local_date,
    intent: row.intent,
    seeded: row.seeded === 1,
    outcome: row.outcome ?? null,
    provenance: row.provenance === "user" ? "user" : "recorded",
    topicKey: row.topic_key ?? null,
    resolved: row.resolved ?? null,
  };
}

type ClaimRow = {
  id: number;
  turn_id: number;
  thread_id: string;
  entity: string;
  attribute: string;
  value: string;
  unit: string | null;
  quote: string | null;
  source_url: string | null;
  source_domain: string | null;
  first_party: number;
  observed_at: string;
  volatility: string;
  trust_s: number | null;
  shelf_s: number | null;
  evidence_hash: string | null;
  etag: string | null;
  last_modified: string | null;
  status: string;
  turn_seeded: number;
  evidence_kind: string | null;
  superseded_by: number | null;
};

function mapClaim(row: ClaimRow): ListedClaim {
  return {
    id: Number(row.id),
    turnId: Number(row.turn_id),
    threadId: row.thread_id,
    entity: row.entity,
    attribute: row.attribute,
    value: row.value,
    unit: row.unit,
    quote: row.quote,
    sourceUrl: row.source_url,
    sourceDomain: row.source_domain,
    firstParty: row.first_party === 1,
    observedAt: row.observed_at,
    volatility: row.volatility,
    trustS: row.trust_s,
    shelfS: row.shelf_s,
    evidenceHash: row.evidence_hash,
    etag: row.etag,
    lastModified: row.last_modified,
    status: row.status,
    seeded: row.turn_seeded === 1,
    evidenceKind: row.evidence_kind ?? null,
    supersededBy: row.superseded_by ?? null,
  };
}


/** A user turn that memory may talk about: a real question or a stated fact, never a memory question or small talk. */
function isRememberable(turn: ListedTurn): boolean {
  if (turn.role !== "user") return false;
  // Follow-ups ("about which topic?") are not subjects of memory — only the root questions are.
  if (turn.intent === "recall" || turn.intent === "chat" || turn.intent === "meta" || turn.intent === "followup") return false;
  if (turn.outcome === "recall" || turn.outcome === "chat") return false;
  return !isMemoryQuestion(turn.text);
}

/** Newest first. `answered` keeps only turns that produced a sourced answer (or legacy rows with no outcome). */
export function rememberedQuestions(
  db: DatabaseSync,
  options: { startDate?: string; endDate?: string; answeredOnly?: boolean; limit?: number } = {},
): ListedTurn[] {
  const where = ["role = 'user'"];
  const params: Array<string | number> = [];
  if (options.startDate) {
    where.push("local_date >= ?");
    params.push(options.startDate);
  }
  if (options.endDate) {
    where.push("local_date <= ?");
    params.push(options.endDate);
  }
  const rows = db.prepare(`SELECT * FROM turns WHERE ${where.join(" AND ")} ORDER BY utc_ts DESC, id DESC`).all(...params) as TurnRow[];
  return rows
    .map(mapTurn)
    .filter(isRememberable)
    .filter((turn) => !options.answeredOnly || turn.provenance === "user" || turn.outcome === "answered" || turn.outcome === null)
    .slice(0, options.limit ?? 50);
}

/** The newest question of this chat that got an answer. "Is that still true?" points at it. */
export function lastAnsweredTurn(db: DatabaseSync, threadId: string): ListedTurn | null {
  const rows = db.prepare("SELECT * FROM turns WHERE thread_id = ? AND role = 'user' ORDER BY id DESC LIMIT 40").all(threadId) as TurnRow[];
  // Unanswered turns (refusals, empty pages) are skipped: "is that still correct?" must point at a real answer.
  return rows
    .map(mapTurn)
    .filter(isRememberable)
    .find((turn) => turn.provenance === "user" || turn.outcome === "answered" || (turn.outcome === null && turn.intent !== "followup")) ?? null;
}

/**
 * The root question of the current chat flow. Clarify/follow-up turns point at it via `resolved`.
 * Includes unanswered roots: the speaker may have replied even when no claim passed the coverage gate,
 * and "about which topic?" must still land on that question — not open a fresh search.
 */
export function conversationAnchor(db: DatabaseSync, threadId: string): ListedTurn | null {
  const latest = lastThreadSubject(db, threadId);
  if (!latest) return null;
  if (latest.intent !== "followup" && latest.intent !== "recall") return latest;
  const target = askText(latest);
  const rows = db.prepare("SELECT * FROM turns WHERE thread_id = ? AND role = 'user' ORDER BY id DESC LIMIT 80").all(threadId) as TurnRow[];
  const subjects = rows.map(mapTurn).filter(isThreadSubject);
  if (!target || target === latest.text) return subjects[0] ?? latest;
  const match = subjects.find((turn) => turn.text === target || askText(turn) === target);
  return match ?? subjects[0] ?? latest;
}

/** Newest user question that can be a conversation root (answered or not), excluding follow-ups and memory asks. */
export function lastThreadSubject(db: DatabaseSync, threadId: string): ListedTurn | null {
  const rows = db.prepare("SELECT * FROM turns WHERE thread_id = ? AND role = 'user' ORDER BY id DESC LIMIT 40").all(threadId) as TurnRow[];
  return rows.map(mapTurn).find(isThreadSubject) ?? null;
}

function isThreadSubject(turn: ListedTurn): boolean {
  if (turn.role !== "user") return false;
  if (turn.intent === "recall" || turn.intent === "chat" || turn.intent === "meta" || turn.intent === "followup") return false;
  if (turn.outcome === "recall" || turn.outcome === "chat") return false;
  return !isMemoryQuestion(turn.text);
}

export type ThreadBeat = { role: "user" | "assistant"; text: string };

/** Newest-last beats of this chat, for the speaker. Clarify uses the whole recent flow, not one hop. */
export function threadBeats(db: DatabaseSync, threadId: string, limit = 8): ThreadBeat[] {
  const rows = db
    .prepare("SELECT role, text, intent, outcome FROM turns WHERE thread_id = ? AND role IN ('user', 'assistant') ORDER BY id DESC LIMIT ?")
    .all(threadId, limit * 2) as Array<{ role: "user" | "assistant"; text: string; intent: string | null; outcome: string | null }>;
  return rows
    .reverse()
    .filter((row) => row.intent !== "recall" && row.outcome !== "recall" && row.outcome !== "chat")
    .map((row) => ({ role: row.role, text: stripThreadMeta(row.text) }))
    .filter((beat) => beat.text.length > 0)
    .slice(-limit);
}

function stripThreadMeta(text: string): string {
  return text
    .replace(/\n*You asked this before[\s\S]*$/m, "")
    .replace(/\n*Continuing from[\s\S]*$/m, "")
    .replace(/\n*As of [^\n]+/g, "")
    .trim();
}

/** The subject words of a stored question: its topic key, or the key of its text for rows written before keys existed. */
export function turnKey(turn: ListedTurn): string {
  return turn.topicKey ?? topicKey(turn.resolved ?? turn.text);
}

/** What to search when this question is asked again. */
export function askText(turn: ListedTurn): string {
  return turn.resolved ?? turn.text;
}

/** Earlier askings of the same subject, oldest first. A scan over remembered questions: the table is small. */
export function topicHistory(db: DatabaseSync, text: string, beforeId = Number.MAX_SAFE_INTEGER): ListedTurn[] {
  const key = topicKey(text);
  if (!key) return [];
  return rememberedQuestions(db, { answeredOnly: true, limit: 500 })
    .filter((turn) => turn.id < beforeId)
    .filter((turn) => keyOverlap(key, turnKey(turn)) >= SAME_SUBJECT)
    .sort((a, b) => Date.parse(a.utcTs) - Date.parse(b.utcTs));
}

export type MemoryStats = {
  questions: number;
  answered: number;
  unanswered: number;
  chats: number;
  facts: number;
  replaced: number;
  seededTurns: number;
  latest: ListedTurn | null;
};

/** Counts for "what do you remember?". Everything here is read from the database, nothing is estimated. */
export function memoryStats(db: DatabaseSync): MemoryStats {
  const turns = (db.prepare("SELECT * FROM turns WHERE role = 'user' ORDER BY utc_ts DESC, id DESC").all() as TurnRow[]).map(mapTurn);
  const real = turns.filter(isRememberable);
  const fact = db.prepare("SELECT COUNT(*) AS n FROM claims WHERE superseded_by IS NULL").get() as { n: number };
  const old = db.prepare("SELECT COUNT(*) AS n FROM claims WHERE superseded_by IS NOT NULL").get() as { n: number };
  const threads = db.prepare("SELECT COUNT(DISTINCT thread_id) AS n FROM turns").get() as { n: number };
  return {
    questions: real.length,
    answered: real.filter((turn) => turn.outcome === "answered" || turn.outcome === null).length,
    unanswered: real.filter((turn) => turn.outcome === "unanswered").length,
    chats: threads.n,
    facts: fact.n,
    replaced: old.n,
    seededTurns: real.filter((turn) => turn.seeded).length,
    latest: real[0] ?? null,
  };
}
