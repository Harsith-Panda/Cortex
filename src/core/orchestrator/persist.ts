import { insertTurn } from "../ledger/recall";
import type { RoutedIntent } from "../router/intent";
import { insertRecordedClaim } from "../freshness/store";
import { WINDOWS } from "../freshness/volatility";
import type { WorkingRow } from "./rows";
import type { TurnDeps, TurnInput } from "./turn";

export function persistTurn(
  input: TurnInput,
  deps: TurnDeps,
  intent: RoutedIntent["intent"],
  userText: string,
  assistantText: string,
  rows: WorkingRow[],
  userAt: Date,
): void {
  insertTurn(deps.db, {
    threadId: input.threadId,
    role: "user",
    text: userText,
    at: userAt,
    timeZone: input.timeZone,
    intent,
    seeded: false,
  });
  const assistantId = insertTurn(deps.db, {
    threadId: input.threadId,
    role: "assistant",
    text: assistantText,
    at: deps.clock.now(),
    timeZone: input.timeZone,
    intent,
    seeded: false,
  });
  for (const row of rows) {
    if (!row.pendingClaim) continue;
    const pending = row.pendingClaim;
    const classified = WINDOWS[pending.volatility];
    insertRecordedClaim(deps.db, {
      turnId: assistantId,
      entity: pending.entity,
      attribute: pending.attribute,
      value: pending.value,
      quote: pending.quote,
      sourceUrl: pending.url,
      sourceDomain: pending.domain,
      firstParty: pending.firstParty,
      observedAt: deps.clock.now(),
      volatility: pending.volatility,
      trustS: classified.trustS,
      shelfS: classified.shelfS,
      evidenceHash: pending.hash || null,
      evidenceNorm: pending.quote,
      evidenceKind: pending.evidenceKind,
    });
  }
}
