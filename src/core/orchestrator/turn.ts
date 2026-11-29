import type { DatabaseSync } from "node:sqlite";
import type { ChatMessage } from "../../llm/types";
import type { FetchDeps } from "../../search/fetch";
import type { SearchClient } from "../../search/tavily";
import type { CortexEvent } from "../../shared/events";
import { askText, claimsMatching, conversationAnchor, lastAnsweredTurn, latestUserStatement, threadBeats, userTurnBefore } from "../ledger/list";
import { truncateFromTurn } from "../ledger/truncate";
import { insertTurn, topicTerms, topicOverlap } from "../ledger/recall";
import { isLiveQuestion } from "../freshness/volatility";
import { heuristicIntent } from "../router/intent";
import { planFollowup } from "../router/followup";
import { memoryAsk, statedFact, subjectTerms, subjectText } from "../router/memory";
import type { Clock } from "../time/clock";
import { resolveTimePhrase } from "../time/resolve";
import { chatTurn, narrate } from "./narrate";
import { persistTurn } from "./persist";
import { clarifyAnswer } from "./clarify";
import { webAnswer } from "./web";
import { recallTurn, rememberedQuestion } from "./recall";
import { emptyWorkLog, probeRows, researchGaps, since, stampStage } from "./research";
import { entryShape, isCrmClaim, isShortlistAsk, loadStored, markConflicts, publicRow, questionRows, toRow, type WorkingRow } from "./rows";
import { normalizeForContainment } from "../reader/text";

export type TurnInput = {
  message: string;
  threadId: string;
  timeZone: string;
  /**
   * Edit: delete this user turn and every later turn (and their facts), then answer `message` as new.
   * The conversation below the edit disappears; memory is rewound to match.
   */
  replaceTurnId?: number;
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
  if (input.replaceTurnId != null) {
    const truncated = truncateFromTurn(deps.db, input.threadId, input.replaceTurnId);
    yield { event: "status", text: "Rewound the chat from the edit" };
    yield { event: "truncated", ...truncated };
  }
  const freshQuestion = forcedFresh(message);
  if (freshQuestion) {
    yield* webAnswer({ ...input, message: freshQuestion }, deps, now, {
      routed: { intent: "fresh", confidence: 1, queries: [] },
    });
    return;
  }
  yield { event: "status", text: "Checking the ledger" };

  const windows = resolveTimePhrase(message, deps.clock, input.timeZone);
  for (const window of windows) {
    yield { event: "time_reading", phrase: window.phrase, reading: window.reading };
  }

  const recentContext = threadBeats(deps.db, input.threadId, 10).map((beat) => beat.text).join("\n");
  const routed = heuristicIntent(message, windows.map((window) => window.phrase), recentContext);
  yield { event: "intent", intent: routed.intent, confidence: routed.confidence };

  if (routed.intent === "chat" || routed.intent === "meta") {
    yield* chatTurn(input, deps, routed.intent, now, windows);
    yield { event: "work_log", ...emptyWorkLog() };
    return;
  }

  if (isUserList(message) || statedFact(message)) {
    insertTurn(deps.db, {
      threadId: input.threadId,
      role: "user",
      text: message,
      at: now,
      timeZone: input.timeZone,
      intent: "fresh",
      seeded: false,
      provenance: "user",
      outcome: "answered",
    });
    const text = "Noted. I saved that as you said it. Later checks and “what did I tell you” questions will use it.";
    yield { event: "token", text };
    yield { event: "work_log", ...emptyWorkLog(), memoryNote: "stored as user stated" };
    yield { event: "done", text, shape: "plain", checkedAt: deps.clock.now().toISOString() };
    return;
  }

  if (routed.intent === "recall") {
    const ask = memoryAsk(message, windows.map((window) => window.phrase)) ?? { kind: "list" as const, terms: [] };
    yield* recallTurn(input, deps, ask, windows, now);
    return;
  }

  // Any factual question is answered from a web search made this turn. Memory only adds "what I said before".
  if (routed.intent === "fresh" || routed.intent === "followup") {
    if (routed.intent === "followup") {
      const anchor = conversationAnchor(deps.db, input.threadId);
      const root = anchor ? askText(anchor) : null;
      const plan = planFollowup(root, message, recentContext);
      if (anchor && plan?.kind === "clarify") {
        yield* clarifyAnswer(input, deps, now, anchor);
        return;
      }
      if (anchor && plan?.kind === "swap") {
        yield* webAnswer(input, deps, now, { routed, question: plan.query });
        return;
      }
      // extend: search with the root subject as context so the thread stays on topic.
      yield* webAnswer(input, deps, now, { routed, context: root ?? undefined });
      return;
    }
    yield* webAnswer(input, deps, now, { routed });
    return;
  }

  const live = isLiveQuestion(message);
  const ledgerAt = deps.clock.now().getTime();
  const stored = loadStored(deps.db, message, routed.intent, windows);
  const ledgerMs = since(deps.clock.now(), ledgerAt);
  const priors = live ? claimsMatching(deps.db, topicTerms(message).join(" ")) : [];

  const assumedList = isShortlistAsk(message);
  // "Is that still true?" with no subject points at the last answered question of this chat.
  if (routed.intent === "recheck" && windows.length === 0 && !assumedList && subjectTerms(message).length === 0) {
    const target = lastAnsweredTurn(deps.db, input.threadId);
    if (target) {
      yield* webAnswer(input, deps, now, { routed, question: askText(target) });
      return;
    }
  }
  // "Is the CM of Tamil Nadu still right?" — if the ledger has claims, probe them; otherwise re-ask the remembered question.
  if (routed.intent === "recheck" && windows.length === 0 && !assumedList && stored.claims.length === 0) {
    const remembered = rememberedQuestion(deps, subjectTerms(message));
    if (remembered) {
      yield* webAnswer(input, deps, now, { routed, question: askText(remembered) });
      return;
    }
    // Nothing remembered about this subject, and no list of names to check: a recheck is a fresh question.
    if (statedNames(deps.db).length === 0) {
      yield* webAnswer(input, deps, now, { routed, question: message });
      return;
    }
  }
  let rows = stored.claims.map((claim) => toRow(claim, message, now, input.timeZone));
  if (/what did i ask|i asked/i.test(message)) {
    rows = [...questionRows(stored.turns), ...rows];
  }
  markConflicts(rows);
  yield { event: "card", rows: rows.map(publicRow), shape: entryShape(routed.intent, rows) };

  const probed = rows.filter((row) => row.probe && row.claim);
  const probeAt = deps.clock.now().getTime();
  if (probed.length > 0) {
    yield { event: "status", text: "Checking the stored pages" };
    const results = await probeRows(probed, deps);
    yield { event: "card_patch", rows: results.map(publicRow) };
  }
  const probeMs = since(deps.clock.now(), probeAt);

  const assumed = rows.length === 0 && assumedList;
  const stated = statedNames(deps.db);
  const research = await researchGaps(input, deps, routed, rows, windows, { live, stated, assumed });
  for (const event of research.events) yield event;
  // Shortlist: keep live extracts on CRM — don't append Arc/politics reader noise.
  const added = assumedList
    ? research.rows.filter((row) => !row.entity || isCrmClaim(row))
    : research.rows;
  rows = [...rows, ...added];
  if (added.length > 0) yield { event: "card_patch", rows: added.map(publicRow) };

  // A recheck with nothing the ledger can serve or probe becomes a fresh, cited answer to the original question.
  if (routed.intent === "recheck" && !assumed && !rows.some((row) => servable(row) || (row.seeded && row.claim)) && (rows.some((row) => row.claim) || stored.turns.length > 0)) {
    const claim = rows.find((row) => row.claim)?.claim;
    const original = (claim ? userTurnBefore(deps.db, claim.turnId) : null) ?? stored.turns.find((turn) => turn.role === "user") ?? null;
    if (original) {
      stampStage(research.log, "ledgerMs", ledgerMs);
      stampStage(research.log, "probeMs", probeMs);
      yield* webAnswer(input, deps, now, {
        routed,
        question: askText(original),
        hits: research.hits.length > 0 ? research.hits : undefined,
        log: research.log,
      });
      return;
    }
  }

  const speakAt = deps.clock.now().getTime();
  const narrative = await narrate(
    input,
    deps,
    rows,
    research.notes,
    stored.turns.length === 0 && rows.length === 0 && added.length === 0,
    windows,
  );
  stampStage(research.log, "ledgerMs", ledgerMs);
  stampStage(research.log, "probeMs", probeMs);
  stampStage(research.log, "speakerMs", since(deps.clock.now(), speakAt));
  for (const event of narrative.events) yield event;
  const extra = [
    repeatLine(message, priors, rows, input.timeZone),
    assumed ? "I have no record of that list. ASSUMED from a search. Tell me your five if they differ?" : "",
    rows.some((row) => row.note?.startsWith("per ")) ? `as of ${clockLabel(deps.clock.now(), input.timeZone)}` : "",
  ].filter((part) => part.length > 0).join(" ");
  const text = [narrative.text, extra].filter((part) => part.trim().length > 0).join(" ");
  research.log.probes = probed.map((row) => ({ entity: row.entity, verdict: row.verdict ?? "unverifiable" }));
  yield { event: "work_log", ...research.log };

  const memory = persistTurn(input, deps, routed.intent, message, text, rows, now, { topicText: subjectText(message) || message });
  yield {
    event: "done",
    text,
    shape: entryShape(routed.intent, rows),
    checkedAt: deps.clock.now().toISOString(),
    userTurnId: memory.userTurnId,
    assistantTurnId: memory.assistantTurnId,
  };
}

function repeatLine(message: string, priors: import("../ledger/list").ListedClaim[], rows: WorkingRow[], timeZone: string): string {
  const lines: string[] = [];
  for (const row of rows) {
    const prior = priors.find((claim) => claim.entity.toLowerCase() === row.entity.toLowerCase() && claim.attribute.toLowerCase() === row.attribute.toLowerCase());
    if (!prior) continue;
    if (topicOverlap(message, `${prior.entity} ${prior.attribute} ${prior.value}`) < 0.5) continue;
    const same = normalizeForContainment(prior.value) === normalizeForContainment(row.value);
    lines.push(`Now ${row.value}. At ${clockLabel(new Date(prior.observedAt), timeZone)} I said ${prior.value}: ${same ? "unchanged" : "changed"}.`);
  }
  return lines.join(" ");
}

function statedNames(db: import("node:sqlite").DatabaseSync): string[] {
  const text = latestUserStatement(db);
  if (!text) return [];
  return text
    .split(/,| and /)
    .map((part) => part.trim())
    .filter((part) => {
      const words = part.split(/\s+/);
      if (words.length < 1 || words.length > 3 || part.length < 2) return false;
      // Drop sentence fragments from "we shortlisted … for a 20-person sales team".
      if (/\b(shortlist|person|sales|team|tools|today|monday|pricing|changed|shipped)\b/i.test(part)) return false;
      return /^[A-Z]/.test(part);
    })
    .slice(0, 5);
}

function servable(row: WorkingRow): boolean {
  return row.verdict === "served" || row.verdict === "confirmed_live" || row.verdict === "changed" || row.verdict === "new_since";
}

function isUserList(message: string): boolean {
  if (message.includes("?")) return false;
  const parts = message.split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length >= 3 && parts.every((part) => part.split(/\s+/).length <= 3)) return true;
  // "Shortlist 5 CRM tools for a 20-person sales team." is the user handing us a list,
  // not a question to research. Store it so a later "has any pricing changed?" can use it.
  const stated = /^(?:(?:please\s+)?(?:shortlist|list|pick|choose)\b|we\s+(?:shortlisted|picked|chose)\b)/i.test(message.trim());
  const counted = /\b\d+\s+(?:crm\s+)?(?:tools?|options?|items?|vendors?|companies|names|products|services|brands)\b/i.test(message);
  return stated && counted;
}

function clockLabel(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
}

/** The no-record chip. Stripped before routing so "what did I ask" cannot pull it back into recall. */
export function forcedFresh(message: string): string | null {
  const match = message.match(/^search fresh:\s*([\s\S]+)$/i);
  const question = match?.[1]?.trim() ?? "";
  return question.length > 0 ? question : null;
}
