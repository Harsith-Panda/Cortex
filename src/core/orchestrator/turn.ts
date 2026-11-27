import type { DatabaseSync } from "node:sqlite";
import type { ChatMessage } from "../../llm/types";
import type { FetchDeps } from "../../search/fetch";
import type { SearchClient } from "../../search/tavily";
import type { CortexEvent } from "../../shared/events";
import { heuristicIntent, routerSchema, type RoutedIntent } from "../router/intent";
import type { Clock } from "../time/clock";
import { resolveTimePhrase } from "../time/resolve";
import { chatTurn, narrate } from "./narrate";
import { persistTurn } from "./persist";
import { probeRows, researchGaps } from "./research";
import { loadStored, markConflicts, publicRow, questionRows, toRow } from "./rows";

export type TurnInput = {
  message: string;
  threadId: string;
  timeZone: string;
};

export type TurnDeps = {
  db: DatabaseSync;
  clock: Clock;
  search: SearchClient;
  fetchDeps?: FetchDeps;
  complete: (
    role: "router" | "reader" | "speaker",
    messages: ChatMessage[],
  ) => Promise<{ ok: true; text: string } | { ok: false }>;
};

export async function* handleTurn(input: TurnInput, deps: TurnDeps): AsyncGenerator<CortexEvent> {
  const message = input.message.trim();
  if (!message) {
    yield { event: "error", message: "Message is empty." };
    return;
  }
  const now = deps.clock.now();
  yield { event: "status", text: "Checking the ledger" };

  const windows = resolveTimePhrase(message, deps.clock, input.timeZone);
  for (const window of windows) {
    yield { event: "time_reading", phrase: window.phrase, reading: window.reading };
  }

  const routed = await route(message, deps);
  yield { event: "intent", intent: routed.intent, confidence: routed.confidence };

  if (routed.intent === "chat" || routed.intent === "meta") {
    yield* chatTurn(input, deps, routed.intent, now);
    return;
  }

  const stored = loadStored(deps.db, input.threadId, routed.intent, windows);
  let rows = stored.claims.map((claim) => toRow(claim, message, now, input.timeZone));
  if (/what did i ask|i asked/i.test(message)) {
    rows = [...questionRows(stored.turns), ...rows];
  }
  markConflicts(rows);
  yield { event: "card", rows: rows.map(publicRow) };

  const probed = rows.filter((row) => row.probe && row.claim);
  if (probed.length > 0) {
    yield { event: "status", text: "Checking the stored pages" };
    const results = await probeRows(probed, deps);
    yield { event: "card_patch", rows: results.map(publicRow) };
  }

  const research = await researchGaps(input, deps, routed, rows, windows);
  for (const event of research.events) yield event;
  rows = [...rows, ...research.rows];
  if (research.rows.length > 0) yield { event: "card_patch", rows: research.rows.map(publicRow) };

  const narrative = await narrate(input, deps, rows, research.notes, stored.turns.length === 0 && rows.length === 0, windows);
  for (const event of narrative.events) yield event;

  persistTurn(input, deps, routed.intent, message, narrative.text, rows, now);
  yield { event: "done", text: narrative.text };
}

async function route(message: string, deps: TurnDeps): Promise<RoutedIntent> {
  const heuristic = heuristicIntent(message);
  if (heuristic.confidence >= 0.8) return heuristic;
  const result = await deps.complete("router", [
    {
      role: "system",
      content: "Pick an intent. Return JSON only. queries has at most 3 search strings.",
    },
    { role: "user", content: message },
  ]);
  if (!result.ok) return heuristic;
  try {
    const parsed = routerSchema.parse(JSON.parse(result.text));
    return { intent: parsed.intent, confidence: 0.8, queries: parsed.queries };
  } catch {
    return heuristic;
  }
}
