import type { DatabaseSync } from "node:sqlite";
import type { ChatMessage } from "../../llm/types";
import type { FetchDeps } from "../../search/fetch";
import type { SearchClient } from "../../search/tavily";
import type { CortexEvent } from "../../shared/events";
import { claimsForTurn, claimsMatching, lastUserTurn, nextAssistantTurn, latestUserStatement, nearestUserTurns, turnsBetween, userTurnBefore } from "../ledger/list";
import { insertTurn, recallTurns, topicOverlap, topicTerms } from "../ledger/recall";
import { isLiveQuestion } from "../freshness/volatility";
import { heuristicIntent, routerSchema, type RoutedIntent } from "../router/intent";
import type { Clock } from "../time/clock";
import { formatReadingDate, localDate } from "../time/zone";
import { resolveTimePhrase } from "../time/resolve";
import { chatTurn, narrate } from "./narrate";
import { persistTurn } from "./persist";
import { webAnswer } from "./web";
import { emptyWorkLog, probeRows, researchGaps } from "./research";
import { entryShape, loadStored, markConflicts, publicRow, questionRows, toRow, type WorkingRow } from "./rows";
import { normalizeForContainment } from "../reader/text";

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
    yield { event: "work_log", ...emptyWorkLog() };
    return;
  }

  if (isUserList(message)) {
    insertTurn(deps.db, {
      threadId: input.threadId,
      role: "user",
      text: message,
      at: now,
      timeZone: input.timeZone,
      intent: "fresh",
      seeded: false,
      provenance: "user",
    });
    const text = "Recorded your list. Later checks will use these names.";
    yield { event: "token", text };
    yield { event: "work_log", ...emptyWorkLog(), memoryNote: "stored as user stated" };
    yield { event: "done", text, shape: "plain", checkedAt: deps.clock.now().toISOString() };
    return;
  }

  // Any factual question is answered from a web search made this turn. Memory only adds "what I said before".
  if (routed.intent === "fresh" || routed.intent === "followup") {
    const previous = routed.intent === "followup" ? lastUserTurn(deps.db, input.threadId) : null;
    yield* webAnswer(input, deps, now, { routed, context: previous?.text });
    return;
  }

  const live = isLiveQuestion(message);
  const stored = loadStored(deps.db, message, routed.intent, windows);
  const priors = live ? claimsMatching(deps.db, topicTerms(message).join(" ")) : [];

  if (routed.intent === "recall") {
    yield* recallAnswer(input, deps, stored, windows, now);
    return;
  }
  let rows = stored.claims.map((claim) => toRow(claim, message, now, input.timeZone));
  if (/what did i ask|i asked/i.test(message)) {
    rows = [...questionRows(stored.turns), ...rows];
  }
  markConflicts(rows);
  yield { event: "card", rows: rows.map(publicRow), shape: entryShape(routed.intent, rows) };

  const probed = rows.filter((row) => row.probe && row.claim);
  if (probed.length > 0) {
    yield { event: "status", text: "Checking the stored pages" };
    const results = await probeRows(probed, deps);
    yield { event: "card_patch", rows: results.map(publicRow) };
  }

  const assumed = rows.length === 0 && /shortlisted|for a \d+-person/i.test(message);
  const stated = statedNames(deps.db);
  const research = await researchGaps(input, deps, routed, rows, windows, { live, stated, assumed });
  for (const event of research.events) yield event;
  rows = [...rows, ...research.rows];
  if (research.rows.length > 0) yield { event: "card_patch", rows: research.rows.map(publicRow) };

  // A recheck with nothing the ledger can serve or probe becomes a fresh, cited answer to the original question.
  if (routed.intent === "recheck" && !assumed && !rows.some((row) => servable(row) || (row.seeded && row.claim)) && (rows.some((row) => row.claim) || stored.turns.length > 0)) {
    const claim = rows.find((row) => row.claim)?.claim;
    const original = (claim ? userTurnBefore(deps.db, claim.turnId) : null) ?? stored.turns.find((turn) => turn.role === "user") ?? null;
    if (original) {
      yield* webAnswer(input, deps, now, {
        routed,
        question: original.text,
        hits: research.hits.length > 0 ? research.hits : undefined,
        log: research.log,
      });
      return;
    }
  }

  const narrative = await narrate(input, deps, rows, research.notes, stored.turns.length === 0 && rows.length === 0 && research.rows.length === 0, windows);
  for (const event of narrative.events) yield event;
  const extra = [
    repeatLine(message, priors, rows, input.timeZone),
    assumed ? "I have no record of that list. ASSUMED from a search. Tell me your five if they differ?" : "",
    rows.some((row) => row.note?.startsWith("per ")) ? `as of ${clockLabel(deps.clock.now(), input.timeZone)}` : "",
  ].filter((part) => part.length > 0).join(" ");
  const text = [narrative.text, extra].filter((part) => part.trim().length > 0).join(" ");
  research.log.probes = probed.map((row) => ({ entity: row.entity, verdict: row.verdict ?? "unverifiable" }));
  yield { event: "work_log", ...research.log };

  persistTurn(input, deps, routed.intent, message, text, rows, now);
  yield { event: "done", text, shape: entryShape(routed.intent, rows), checkedAt: deps.clock.now().toISOString() };
}

async function* recallAnswer(
  input: TurnInput,
  deps: TurnDeps,
  stored: { claims: import("../ledger/list").ListedClaim[]; turns: import("../ledger/list").ListedTurn[] },
  windows: import("../time/resolve").TimeWindow[],
  now: Date,
): AsyncGenerator<CortexEvent> {
  const topic = topicTerms(input.message).join(" ");
  const dated = windows.flatMap((window) => turnsBetween(deps.db, window.startDate, window.endDate));
  const turns = (windows.length > 0 ? dated : recallTurns(deps.db, { topic, limit: 4 })).filter((turn) => turn.role === "user" && turn.intent !== "recall");
  const top = turns[0];
  const claims = stored.claims.filter((claim) => !claim.seeded || topicTerms(claim.entity).some((term) => topic.includes(term))).slice(0, 3);
  const rows = claims.map((claim) => {
    const row = toRow(claim, input.message, now, input.timeZone);
    row.probe = false;
    row.verdict = "served";
    return row;
  });
  if (top) {
    yield {
      event: "recall_entry",
      question: top.text,
      at: top.utcTs,
      timeZone: top.timeZone,
      reading: formatReadingDate(localDate(new Date(top.utcTs), top.timeZone)),
    };
  }
  const reply = top ? nextAssistantTurn(deps.db, top) : null;
  // When the earlier answer is in the ledger, show it as it was said. Claim rows are only for turns that have no reply.
  yield { event: "card", rows: reply ? [] : rows.map(publicRow), shape: "recall" };
  yield { event: "recheck_action", label: "Re-check now" };
  const looked = windows.map((window) => window.reading).join(" ");
  const nearest = windows[0] ? nearestUserTurns(deps.db, input.threadId, windows[0].startDate) : [];
  const nearestText = nearest.length > 0 ? ` Nearest: ${nearest.map((turn) => turn.localDate).join(", ")}.` : "";
  const when = top ? `${formatReadingDate(localDate(new Date(top.utcTs), top.timeZone))}, ${clockTime(new Date(top.utcTs), top.timeZone)}` : "";
  let text: string;
  if (top && reply) {
    text = `${top.seeded ? "Demo history. " : ""}You asked on ${when}: "${top.text}"\n\nWhat I answered then (from memory, not re-checked this turn):\n\n${excerpt(reply.text)}`;
    const earlierSources = claimsForTurn(deps.db, reply.id).filter((claim) => claim.sourceUrl);
    const seen = new Set<string>();
    const sources = earlierSources.filter((claim) => !seen.has(claim.sourceUrl ?? "") && seen.add(claim.sourceUrl ?? "")).map((claim, index) => ({
      id: `m${index + 1}`,
      url: claim.sourceUrl ?? "",
      seeded: claim.seeded,
      n: index + 1,
      domain: claim.sourceDomain ?? undefined,
      kind: claim.evidenceKind === "page" ? ("page" as const) : ("snippet" as const),
      cited: true,
      checkedAt: claim.observedAt,
    }));
    if (sources.length > 0) yield { event: "sources", sources };
  } else if (top) {
    text = `You asked ${when}. ${rows.map((row) => `${row.entity} ${row.attribute}: ${row.value}`).join(" ")} From memory, not re-checked this turn.`;
  } else {
    text = `${looked || "I looked through the ledger."} I don't have a record for that day.${nearestText} I can look it up fresh.`;
  }
  yield { event: "token", text };
  const log = emptyWorkLog();
  log.memoryNote = "from memory, not re-checked this turn";
  yield { event: "work_log", ...log };
  persistTurn(input, deps, "recall", input.message.trim(), text, [], now);
  yield { event: "done", text, shape: "recall", checkedAt: deps.clock.now().toISOString() };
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
  return text.split(/,| and /).map((part) => part.trim()).filter((part) => part.length > 1).slice(0, 5);
}

function excerpt(text: string): string {
  const flat = text.replace(/[ \t]+\n/g, "\n").trim();
  return flat.length <= 700 ? flat : `${flat.slice(0, 700).trimEnd()}…`;
}

function clockTime(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
}

function servable(row: WorkingRow): boolean {
  return row.verdict === "served" || row.verdict === "confirmed_live" || row.verdict === "changed" || row.verdict === "new_since";
}

function isUserList(message: string): boolean {
  if (message.includes("?")) return false;
  const parts = message.split(",").map((part) => part.trim()).filter(Boolean);
  return parts.length >= 3 && parts.every((part) => part.split(/\s+/).length <= 3);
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
