import type { CardRow } from "../../shared/events";
import { claimsInRange, latestClaims, listThreadTurns, turnsInRange, type ListedClaim, type ListedTurn } from "../ledger/list";
import { freshnessDecision } from "../freshness/zone";
import { VOLATILITY, type Volatility } from "../freshness/volatility";
import type { TimeWindow } from "../time/resolve";
import type { RoutedIntent } from "../router/intent";
import type { DatabaseSync } from "node:sqlite";

export const NO_SOURCE = "I recorded this answer but can't prove which page it came from.";

export type PendingClaim = {
  entity: string;
  attribute: string;
  value: string;
  quote: string;
  url: string;
  domain: string;
  volatility: Volatility;
  hash: string;
  firstParty: boolean;
};

export type WorkingRow = CardRow & {
  claim?: ListedClaim;
  probe?: boolean;
  pendingClaim?: PendingClaim;
};

export function loadStored(
  db: DatabaseSync,
  threadId: string,
  intent: RoutedIntent["intent"],
  windows: TimeWindow[],
): { claims: ListedClaim[]; turns: ListedTurn[] } {
  if (intent === "followup" || windows.length === 0) {
    return { claims: latestClaims(db, threadId), turns: listThreadTurns(db, threadId).slice(-6) };
  }
  const claims = windows.flatMap((window) => claimsInRange(db, threadId, window.startDate, window.endDate));
  const turns = windows.flatMap((window) => turnsInRange(db, threadId, window.startDate, window.endDate));
  return { claims: uniqueClaims(claims), turns };
}

export function toRow(claim: ListedClaim, message: string, now: Date, timeZone: string): WorkingRow {
  const volatility = isVolatility(claim.volatility) ? claim.volatility : "release";
  const decision = freshnessDecision({
    volatility,
    observedAt: new Date(claim.observedAt),
    now,
    userText: message,
    timeZone,
  });
  const missingSource = !claim.sourceUrl || !claim.quote;
  return {
    id: `c${claim.id}`,
    entity: claim.entity,
    attribute: claim.attribute,
    value: claim.value,
    quote: claim.quote,
    sourceUrl: claim.sourceUrl,
    zone: decision.zone,
    asOf: decision.asOf,
    verdict: decision.action === "serve" ? "served" : null,
    seeded: claim.seeded,
    kind: claim.value === claim.quote ? "statement" : "figure",
    residualRisk: decision.residualRisk,
    note: [claim.seeded ? "Demo history: illustrative values" : "", missingSource ? NO_SOURCE : ""].filter(Boolean).join(" ") || undefined,
    claim,
    probe: !claim.seeded && decision.action !== "serve" && Boolean(claim.sourceUrl && claim.quote),
  };
}

export function questionRows(turns: ListedTurn[]): WorkingRow[] {
  return turns.filter((turn) => turn.role === "user").map((turn) => ({
    id: `t${turn.id}`,
    entity: "you asked",
    attribute: "question",
    value: turn.text,
    quote: null,
    sourceUrl: null,
    zone: null,
    asOf: null,
    verdict: "served",
    seeded: turn.seeded,
    kind: "statement" as const,
    residualRisk: false,
    note: turn.seeded ? "Demo history" : undefined,
  }));
}

export function markConflicts(rows: WorkingRow[]): void {
  const groups = new Map<string, WorkingRow[]>();
  for (const row of rows) {
    const key = `${row.entity.toLowerCase()}|${row.attribute.toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  for (const group of groups.values()) {
    const values = new Set(group.map((row) => row.value));
    if (values.size > 1) {
      for (const row of group) row.note = [row.note, "conflict"].filter(Boolean).join(" ");
    }
  }
}

export function publicRow(row: WorkingRow): CardRow {
  return {
    id: row.id,
    entity: row.entity,
    attribute: row.attribute,
    value: row.value,
    quote: row.quote,
    sourceUrl: row.sourceUrl,
    zone: row.zone,
    asOf: row.asOf,
    verdict: row.verdict,
    seeded: row.seeded,
    kind: row.kind,
    residualRisk: row.residualRisk,
    note: row.note,
  };
}

function uniqueClaims(claims: ListedClaim[]): ListedClaim[] {
  const seen = new Set<number>();
  return claims.filter((claim) => {
    if (seen.has(claim.id)) return false;
    seen.add(claim.id);
    return true;
  });
}

function isVolatility(value: string): value is Volatility {
  return VOLATILITY.includes(value as Volatility);
}
