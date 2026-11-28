import type { DatabaseSync } from "node:sqlite";
import { toFtsMatch, type Intent } from "./recall";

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
};

export function listThreads(db: DatabaseSync): ThreadSummary[] {
  const rows = db
    .prepare(
      `SELECT thread_id, MAX(utc_ts) AS updated, MAX(seeded) AS seeded,
              (SELECT text FROM turns t2 WHERE t2.thread_id = turns.thread_id ORDER BY utc_ts DESC LIMIT 1) AS text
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
       WHERE turns.local_date >= ? AND turns.local_date <= ?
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
       WHERE claims_fts MATCH ?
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
       WHERE turns.thread_id = ? AND turns.local_date >= ? AND turns.local_date <= ?
       ORDER BY claims.observed_at ASC`,
    )
    .all(threadId, startDate, endDate) as ClaimRow[];
  return rows.map(mapClaim);
}

export function latestClaims(db: DatabaseSync, threadId: string, limit = 8): ListedClaim[] {
  const rows = db
    .prepare(
      `SELECT claims.*, turns.seeded AS turn_seeded, turns.thread_id
       FROM claims JOIN turns ON turns.id = claims.turn_id
       WHERE turns.thread_id = ?
       ORDER BY claims.observed_at DESC LIMIT ?`,
    )
    .all(threadId, limit) as ClaimRow[];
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
  };
}

