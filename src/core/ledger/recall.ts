import type { DatabaseSync } from "node:sqlite";
import { formatIso, localDate } from "../time/zone";

export const INTENTS = ["fresh", "recall", "recheck", "followup", "chat", "meta"] as const;
export type Intent = (typeof INTENTS)[number];

export type Outcome = "answered" | "unanswered" | "recall" | "chat";

export type NewTurn = {
  threadId: string;
  role: "user" | "assistant";
  text: string;
  at: Date;
  timeZone: string;
  intent: Intent | null;
  seeded: boolean;
  provenance?: "recorded" | "user";
  outcome?: Outcome | null;
  topicKey?: string | null;
  resolved?: string | null;
};

export type Turn = {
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

export type NewClaim = {
  turnId: number;
  entity: string;
  attribute: string;
  value: string;
  quote?: string | null;
  observedAt: Date;
};

export type ClaimHit = {
  id: number;
  turnId: number;
  entity: string;
  attribute: string;
  value: string;
  quote: string | null;
  observedAt: string;
};

export type RecallQuery = {
  threadId?: string;
  startDate?: string;
  endDate?: string;
  topic?: string;
  limit?: number;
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

type ClaimRow = {
  id: number;
  turn_id: number;
  entity: string;
  attribute: string;
  value: string;
  quote: string | null;
  observed_at: string;
};

export function insertTurn(db: DatabaseSync, turn: NewTurn): number {
  const date = formatIso(localDate(turn.at, turn.timeZone));
  const result = db
    .prepare(
      `INSERT INTO turns (thread_id, role, text, utc_ts, tz, local_date, intent, seeded, provenance, outcome, topic_key, resolved)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      turn.threadId,
      turn.role,
      turn.text,
      turn.at.toISOString(),
      turn.timeZone,
      date,
      turn.intent,
      turn.seeded ? 1 : 0,
      turn.provenance ?? "recorded",
      turn.outcome ?? null,
      turn.topicKey ?? null,
      turn.resolved ?? null,
    );
  return Number(result.lastInsertRowid);
}

export function insertClaim(db: DatabaseSync, claim: NewClaim): number {
  const result = db
    .prepare(
      `INSERT INTO claims (turn_id, entity, attribute, value, quote, observed_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      claim.turnId,
      claim.entity,
      claim.attribute,
      claim.value,
      claim.quote ?? null,
      claim.observedAt.toISOString(),
    );
  return Number(result.lastInsertRowid);
}

export function recallTurns(db: DatabaseSync, query: RecallQuery): Turn[] {
  const rows = selectRecall<TurnRow>(db, "turns", "turns_fts", query);
  return rows.map((row) => ({
    id: Number(row.id),
    threadId: row.thread_id,
    role: row.role,
    text: row.text,
    utcTs: row.utc_ts,
    timeZone: row.tz,
    localDate: row.local_date,
    intent: row.intent,
    seeded: row.seeded === 1,
  }));
}

export function recallClaims(db: DatabaseSync, query: RecallQuery): ClaimHit[] {
  const rows = selectRecall<ClaimRow>(db, "claims", "claims_fts", query, {
    dateColumn: null,
    threadColumn: null,
  });
  return rows.map((row) => ({
    id: Number(row.id),
    turnId: Number(row.turn_id),
    entity: row.entity,
    attribute: row.attribute,
    value: row.value,
    quote: row.quote,
    observedAt: row.observed_at,
  }));
}

function selectRecall<T>(
  db: DatabaseSync,
  table: "turns" | "claims",
  fts: "turns_fts" | "claims_fts",
  query: RecallQuery,
  columns: { dateColumn: "local_date" | null; threadColumn: "thread_id" | null } = {
    dateColumn: "local_date",
    threadColumn: "thread_id",
  },
): T[] {
  const where: string[] = [];
  const params: Array<string | number> = [];
  let from: string = table;

  if (query.topic !== undefined) {
    const match = toFtsMatch(query.topic);
    if (!match) return [];
    from = `${table} JOIN ${fts} ON ${fts}.rowid = ${table}.id`;
    where.push(`${fts} MATCH ?`);
    params.push(match);
  }
  if (query.threadId && columns.threadColumn) {
    where.push(`${table}.${columns.threadColumn} = ?`);
    params.push(query.threadId);
  }
  if (query.startDate && columns.dateColumn) {
    where.push(`${table}.${columns.dateColumn} >= ?`);
    params.push(query.startDate);
  }
  if (query.endDate && columns.dateColumn) {
    where.push(`${table}.${columns.dateColumn} <= ?`);
    params.push(query.endDate);
  }

  const rank = query.topic !== undefined ? `bm25(${fts})` : table === "turns" ? "turns.utc_ts DESC" : "claims.observed_at DESC";
  const order = query.topic !== undefined ? rank : rank;
  const sql = `SELECT ${table}.* FROM ${from}${where.length > 0 ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY ${order} LIMIT ?`;
  params.push(query.limit ?? 20);
  return db.prepare(sql).all(...params) as T[];
}

const TOPIC_SKIP = new Set([
  "about", "also", "and", "any", "are", "ask", "asked", "been", "before", "can", "correct", "did", "does",
  "earlier", "for", "from", "has", "have", "her", "him", "his", "how", "into", "its", "me", "my", "not", "our",
  "please", "previously", "since", "still", "tell", "that", "the", "their", "them", "then", "there", "they",
  "this", "today", "was", "we", "were", "what", "when", "where", "which", "who", "whom", "why", "will", "with",
  "would", "you", "your", "could", "should", "is", "it", "of", "on", "or", "to", "in", "at", "an", "be", "do",
  "if", "so", "as", "by", "up", "no", "am", "us", "he", "she", "i", "a",
]);

/** Topic words only. Recall words and stopwords are not part of the subject. Two letters are kept: "cm", "pm", "uk". */
export function topicTerms(text: string): string[] {
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const terms: string[] = [];
  for (const token of tokens) {
    if (token.length < 2 || TOPIC_SKIP.has(token) || terms.includes(token)) continue;
    terms.push(token);
  }
  return terms;
}

/** Two askings are the same subject when this much of their words are shared. */
export const SAME_SUBJECT = 0.75;

/** A stable key for "the same question": sorted topic words. Two askings of one subject share most of it. */
export function topicKey(text: string): string {
  return [...topicTerms(text)].sort().slice(0, 8).join(" ");
}

/** Share of the combined words that two topic keys have in common. */
export function keyOverlap(left: string, right: string): number {
  const a = new Set(left.split(" ").filter(Boolean));
  const b = new Set(right.split(" ").filter(Boolean));
  if (a.size === 0 || b.size === 0) return 0;
  const shared = [...a].filter((term) => b.has(term)).length;
  return shared / new Set([...a, ...b]).size;
}

/** Share of the question's topic words that a passage contains. Code uses it to keep junk out of memory. */
export function coverage(question: string, passage: string): number {
  const terms = topicTerms(question);
  if (terms.length === 0) return 0;
  const words = new Set(topicTerms(passage));
  return terms.filter((term) => words.has(term)).length / terms.length;
}

/**
 * Quote each word so FTS operators in the user's text cannot change the query.
 * OR, because a recall asks for any of the topic words, not every one of them.
 */
export function toFtsMatch(topic: string): string | null {
  const tokens = topic.match(/[\p{L}\p{N}]+/gu);
  if (!tokens || tokens.length === 0) return null;
  return tokens.map((token) => `"${token}"`).join(" OR ");
}

/** Share of the combined topic words that appear in both questions. */
export function topicOverlap(left: string, right: string): number {
  const a = topicTerms(left);
  const b = new Set(topicTerms(right));
  if (a.length === 0 || b.size === 0) return 0;
  const shared = a.filter((term) => b.has(term)).length;
  const union = new Set([...a, ...b]).size;
  return union === 0 ? 0 : shared / union;
}
