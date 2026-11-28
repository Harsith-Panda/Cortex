import type { CardRow } from "../../shared/events";
import { claimsBetween, claimsMatching, turnsBetween, type ListedClaim, type ListedTurn } from "../ledger/list";
import { topicTerms } from "../ledger/recall";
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
  evidenceKind: "page" | "snippet";
};

export type WorkingRow = CardRow & {
  claim?: ListedClaim;
  probe?: boolean;
  pendingClaim?: PendingClaim;
};

export function loadStored(
  db: DatabaseSync,
  message: string,
  intent: RoutedIntent["intent"],
  windows: TimeWindow[],
): { claims: ListedClaim[]; turns: ListedTurn[] } {
  if (windows.length > 0) {
    const claims = windows.flatMap((window) => claimsBetween(db, window.startDate, window.endDate));
    const turns = windows.flatMap((window) => turnsBetween(db, window.startDate, window.endDate));
    return { claims: uniqueClaims(claims), turns };
  }
  if (intent === "fresh") return { claims: [], turns: [] };
  const topic = topicTerms(message).join(" ");
  if (!topic) return { claims: [], turns: [] };
  return { claims: claimsMatching(db, topic), turns: [] };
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
    note: [claim.seeded ? "Demo history: illustrative values, not captured from the page." : "", missingSource ? NO_SOURCE : ""].filter(Boolean).join(" ") || undefined,
    ageS: Math.max(0, Math.floor((now.getTime() - new Date(claim.observedAt).getTime()) / 1000)),
    trustS: decision.trustS,
    shelfS: decision.shelfS,
    claim,
    probe: !claim.seeded && claim.evidenceKind !== "snippet" && decision.action !== "serve" && Boolean(claim.sourceUrl && claim.quote && claim.evidenceHash),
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

/** The server chooses the entry. A component must not infer this from the rows. */
export function entryShape(
  intent: "recall" | "recheck" | "fresh" | "followup" | "chat" | "meta",
  rows: Array<{ entity: string }>,
): "plain" | "ledger" | "recall" {
  if (intent === "recall") return "recall";
  if (intent === "recheck") return "ledger";
  const names = new Set(rows.map((row) => row.entity.toLowerCase()));
  return names.size > 1 ? "ledger" : "plain";
}

/** Fills age, verdictAt and the shelf numbers. Call this on every row that leaves the server. */
export function publish(row: CardRow): CardRow {
  const ageS = row.ageS ?? null;
  const trustS = row.trustS ?? null;
  const shelfS = row.shelfS ?? null;
  const shelf = shelfS != null && shelfS > 0 ? shelfS : 0;
  const age = shelf > 0 && ageS != null ? Math.min(1, Math.max(0, ageS / shelf)) : 0;
  return {
    ...row,
    ageS,
    trustS,
    shelfS,
    age,
    verdictAt: row.verdictAt ?? null,
    priorValue: row.priorValue ?? null,
    hash: row.hash ?? null,
    party: row.party ?? (row.seeded ? "memory" : "none"),
  };
}

export function publicRow(row: WorkingRow): CardRow {
  const hash = row.claim?.evidenceHash ?? row.pendingClaim?.hash ?? null;
  const first = row.claim?.firstParty ?? row.pendingClaim?.firstParty ?? false;
  const party = row.seeded ? "memory" : row.note?.startsWith("per ") ? "third" : first ? "first" : row.sourceUrl ? "third" : "none";
  return publish({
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
    ageS: row.ageS ?? null,
    trustS: row.trustS ?? null,
    shelfS: row.shelfS ?? null,
    verdictAt: row.verdictAt ?? null,
    priorValue: row.priorValue ?? null,
    hash: hash ? hash.slice(0, 4) : null,
    party,
  });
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
