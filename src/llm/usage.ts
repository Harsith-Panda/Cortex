import type { DatabaseSync } from "node:sqlite";

export type UsageRow = {
  provider: string;
  model: string;
  day: string;
  requests: number;
  tokensIn: number;
  tokensOut: number;
};

export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function recordUsage(db: DatabaseSync, row: UsageRow): void {
  db.prepare(
    `INSERT INTO usage (provider, model, day, requests, tokens_in, tokens_out)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (provider, model, day) DO UPDATE SET
       requests = requests + excluded.requests,
       tokens_in = tokens_in + excluded.tokens_in,
       tokens_out = tokens_out + excluded.tokens_out`,
  ).run(row.provider, row.model, row.day, row.requests, row.tokensIn, row.tokensOut);
}

export function tokensUsed(db: DatabaseSync, provider: string, model: string, day: string): number {
  const row = db
    .prepare(
      `SELECT tokens_in + tokens_out AS tokens
       FROM usage WHERE provider = ? AND model = ? AND day = ?`,
    )
    .get(provider, model, day) as { tokens: number } | undefined;
  return row?.tokens ?? 0;
}

export function readUsage(db: DatabaseSync, provider: string, model: string, day: string): UsageRow {
  const row = db
    .prepare(
      `SELECT requests, tokens_in, tokens_out
       FROM usage WHERE provider = ? AND model = ? AND day = ?`,
    )
    .get(provider, model, day) as
    | { requests: number; tokens_in: number; tokens_out: number }
    | undefined;
  return {
    provider,
    model,
    day,
    requests: row?.requests ?? 0,
    tokensIn: row?.tokens_in ?? 0,
    tokensOut: row?.tokens_out ?? 0,
  };
}
