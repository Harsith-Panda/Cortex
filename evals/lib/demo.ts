import { handleTurn, type TurnDeps } from "../../src/core/orchestrator/turn";
import { openLedger } from "../../src/core/ledger/db";
import { demoClock, DEMO_PAGES, seedDemo } from "../../src/server/demo";
import { replayFetchDeps, replaySearchClient } from "../../src/search/replay";
import { SAMPLE_PROMPTS } from "../../src/shared/samples";
import type { CortexEvent } from "../../src/shared/events";
import { cardRows, doneText, workLog } from "./turn";

/**
 * The three brief prompts through the real harness with ZERO model calls.
 * Search and page fetches are the same replay doubles the server uses in
 * CORTEX_MODE=replay; `complete` always refuses, so the extractive path runs.
 */

export type DemoTurn = {
  prompt: string;
  events: CortexEvent[];
  cards: ReturnType<typeof cardRows>;
  log: ReturnType<typeof workLog>;
  answer: string;
};

export type DemoReport = {
  timeZone: string;
  /** Attempts the harness made to speak; every one is refused here. */
  llmCalls: number;
  /** Successful model responses. Must be zero — no key, no network, no tokens. */
  llmSuccesses: number;
  /** A card arrived before the first model attempt in that turn. */
  cardBeforeLlm: boolean;
  turns: DemoTurn[];
  failures: string[];
  ok: boolean;
};

export async function runZeroLlmDemo(timeZone = "Asia/Kolkata"): Promise<DemoReport> {
  const db = openLedger(":memory:");
  const clock = demoClock();
  seedDemo(db, clock, timeZone);
  const llm = { calls: 0, successes: 0, firstCallAt: Number.POSITIVE_INFINITY };
  let seenEvents = 0;
  const complete: TurnDeps["complete"] = async () => {
    llm.calls += 1;
    // The call happens after `seenEvents` events and before the next one; +0.5 keeps that order exact.
    llm.firstCallAt = Math.min(llm.firstCallAt, seenEvents + 0.5);
    return { ok: false };
  };
  const turns: DemoTurn[] = [];
  const failures: string[] = [];
  let cardCount = 0;
  let firstCardAt = Number.POSITIVE_INFINITY;
  try {
    for (const prompt of SAMPLE_PROMPTS) {
      const events: CortexEvent[] = [];
      for await (const event of handleTurn(
        { message: prompt, threadId: "demo", timeZone },
        {
          db,
          clock,
          search: replaySearchClient(),
          fetchDeps: replayFetchDeps(DEMO_PAGES),
          complete,
        },
      )) {
        events.push(event);
        seenEvents += 1;
        if ((event.event === "card" || event.event === "card_patch") && event.rows.length > 0) {
          cardCount += 1;
          firstCardAt = Math.min(firstCardAt, seenEvents);
        }
      }
      const answer = doneText(events);
      const cards = cardRows(events);
      turns.push({ prompt, events, cards, log: workLog(events), answer });
      if (answer.length === 0) failures.push(`No answer for: ${prompt}`);
      if (events.some((event) => event.event === "error")) failures.push(`Error event for: ${prompt}`);
      if (!events.some((event) => event.event === "work_log")) failures.push(`No work log for: ${prompt}`);
    }
  } finally {
    db.close();
  }
  if (llm.successes !== 0) failures.push(`Expected zero successful model calls, saw ${llm.successes}`);
  if (cardCount === 0) failures.push("No ledger card was emitted without a model");
  const cardBeforeLlm = cardCount > 0 && firstCardAt < llm.firstCallAt;
  if (!cardBeforeLlm) failures.push("The first ledger card did not arrive before the first model attempt");
  return {
    timeZone,
    llmCalls: llm.calls,
    llmSuccesses: llm.successes,
    cardBeforeLlm,
    turns,
    failures,
    ok: failures.length === 0,
  };
}
