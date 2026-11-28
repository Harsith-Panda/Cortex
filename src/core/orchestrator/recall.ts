import type { CortexEvent } from "../../shared/events";
import {
  claimsForTurn,
  memoryStats,
  nearestUserTurns,
  askText,
  nextAssistantTurn,
  rememberedQuestions,
  turnKey,
  type ListedTurn,
} from "../ledger/list";
import { fold, termIn } from "../ledger/match";
import { SAME_SUBJECT, keyOverlap, topicTerms } from "../ledger/recall";
import { memoryTerms, type MemoryAsk } from "../router/memory";
import type { TimeWindow } from "../time/resolve";
import { formatReadingDate, localDate } from "../time/zone";
import { describeMiss } from "./norecord";
import { persistTurn } from "./persist";
import { emptyWorkLog } from "./research";
import type { TurnDeps, TurnInput } from "./turn";
import { stamp } from "./web";

const LIST_MAX = 12;

/**
 * Memory questions are answered here, from the database, in code. No search, no model.
 * "Which state CM did I ask about earlier", "What all did I ask today", "What do you remember".
 */
export async function* recallTurn(
  input: TurnInput,
  deps: TurnDeps,
  ask: MemoryAsk,
  windows: TimeWindow[],
  now: Date,
): AsyncGenerator<CortexEvent> {
  const message = input.message.trim();
  const log = emptyWorkLog();
  log.memoryNote = "from memory, not re-checked this turn";
  const finish = function* (text: string): Generator<CortexEvent> {
    const memory = persistTurn(input, deps, "recall", message, text, [], now, { outcome: "recall" });
    yield { event: "token", text };
    yield { event: "work_log", ...log, memory };
    yield { event: "done", text, shape: "recall", checkedAt: deps.clock.now().toISOString(), userTurnId: memory.userTurnId, assistantTurnId: memory.assistantTurnId };
  };

  if (ask.kind === "summary") {
    yield { event: "card", rows: [], shape: "recall" };
    yield* finish(summaryText(deps, input.timeZone));
    return;
  }

  const terms = memoryTerms(message, windows.map((window) => window.phrase));
  const pool = poolFor(deps, windows);

  if (terms.length === 0) {
    yield* listOrDetail(input, deps, pool, windows, now, finish);
    return;
  }

  const matches = matchTurns(deps, pool, terms);
  const best = matches[0]?.turn;

  if (!best) {
    const subject = terms.join(" ");
    const recent = pool.slice(0, 5);
    yield { event: "card", rows: [], shape: "recall" };
    yield { event: "no_record", for: "", looked: "", nearest: "", search: subject };
    const nearby = recent.length > 0 ? `\n\nYour most recent questions:\n${bullets(recent, input.timeZone)}` : "";
    yield* finish(`I don't have a record of you asking about “${subject}”. I can look it up fresh.${nearby}`);
    return;
  }

  // The same subject asked more than once: the newest answered asking is the current record.
  const key = turnKey(best);
  const group = matches.map((match) => match.turn).filter((turn) => keyOverlap(key, turnKey(turn)) >= SAME_SUBJECT);
  const latest = group.reduce((a, b) => (Date.parse(b.utcTs) > Date.parse(a.utcTs) ? b : a), best);
  const others = matches
    .map((match) => match.turn)
    .filter((turn) => keyOverlap(key, turnKey(turn)) < SAME_SUBJECT)
    .filter((turn, index, all) => all.findIndex((other) => keyOverlap(turnKey(other), turnKey(turn)) >= SAME_SUBJECT) === index)
    .slice(0, 3);
  yield* detail(input, deps, latest, group, others, now, finish);
}

function poolFor(deps: TurnDeps, windows: TimeWindow[]): ListedTurn[] {
  const inWindow = (turn: ListedTurn) =>
    windows.length === 0 || windows.some((window) => turn.localDate >= window.startDate && turn.localDate <= window.endDate);
  return rememberedQuestions(deps.db, { limit: 500 }).filter(inWindow);
}

/** Answered questions that are about the asked subject, best first, newest first among equals. */
function matchTurns(
  deps: TurnDeps,
  pool: ListedTurn[],
  terms: string[],
): Array<{ turn: ListedTurn; score: number }> {
  return pool
    .filter((turn) => turn.outcome === "answered" || turn.outcome === null || turn.provenance === "user")
    .map((turn) => ({ turn, score: matchScore(deps, terms, turn) }))
    .filter((match) => match.score >= 0.5)
    .sort((a, b) => b.score - a.score || Date.parse(b.turn.utcTs) - Date.parse(a.turn.utcTs));
}

/** The remembered question a subject refers to ("is the Tamil Nadu CM still right?"), or null. */
export function rememberedQuestion(deps: TurnDeps, terms: string[]): ListedTurn | null {
  const matches = matchTurns(deps, poolFor(deps, []), terms).filter((match) => match.turn.provenance === "recorded");
  return matches[0]?.turn ?? null;
}

function* detail(
  input: TurnInput,
  deps: TurnDeps,
  turn: ListedTurn,
  group: ListedTurn[],
  others: ListedTurn[],
  _now: Date,
  finish: (text: string) => Generator<CortexEvent>,
): Generator<CortexEvent> {
  const when = stamp(new Date(turn.utcTs), turn.timeZone || input.timeZone);
  yield {
    event: "recall_entry",
    question: askText(turn),
    at: turn.utcTs,
    timeZone: turn.timeZone,
    reading: formatReadingDate(localDate(new Date(turn.utcTs), turn.timeZone)),
  };
  yield { event: "card", rows: [], shape: "recall" };
  const demo = turn.seeded ? "Demo history. " : "";

  if (turn.provenance === "user") {
    yield* finish(`${demo}You told me on ${when}: “${turn.text}”. I use this when you ask about it; I did not search for it.`);
    return;
  }

  yield { event: "recheck_action", label: "Re-check now" };
  const reply = nextAssistantTurn(deps.db, turn);
  const times = group.length > 1
    ? `\n\nYou have asked this ${group.length} times: ${group.slice().sort((a, b) => Date.parse(a.utcTs) - Date.parse(b.utcTs)).map((item) => stamp(new Date(item.utcTs), item.timeZone || input.timeZone)).join(" · ")}. This is the latest answer; each check replaced the older record.`
    : "";
  const more = others.length > 0
    ? `\n\nAlso matching: ${others.map((item) => `“${item.text}”`).join(", ")}.`
    : "";
  if (!reply) {
    yield* finish(`${demo}You asked on ${when}: “${turn.text}”. I have no stored answer for it. I can look it up fresh.${times}${more}`);
    return;
  }
  const seen = new Set<string>();
  const sources = claimsForTurn(deps.db, reply.id)
    .filter((claim) => claim.sourceUrl && !seen.has(claim.sourceUrl) && seen.add(claim.sourceUrl))
    .map((claim, index) => ({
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
  yield* finish(
    `${demo}You asked on ${when}: “${turn.text}”${turn.resolved ? ` (searched as “${turn.resolved}”)` : ""}\n\nWhat I answered then (from memory, not re-checked this turn):\n\n${excerpt(reply.text)}${times}${more}`,
  );
}

function* listOrDetail(
  input: TurnInput,
  deps: TurnDeps,
  pool: ListedTurn[],
  windows: TimeWindow[],
  now: Date,
  finish: (text: string) => Generator<CortexEvent>,
): Generator<CortexEvent> {
  const dated = windows.length > 0;
  if (pool.length === 0) {
    const nearest = windows[0] ? nearestUserTurns(deps.db, input.threadId, windows[0].startDate) : [];
    const looked = windows.map((window) => window.reading).join(" ");
    yield { event: "card", rows: [], shape: "recall" };
    if (dated) yield { event: "no_record", ...describeMiss(windows, nearest) };
    const near = nearest.length > 0 ? ` Nearest: ${nearest.map((turn) => turn.localDate).join(", ")}.` : "";
    yield* finish(dated
      ? `${looked || "I looked through the ledger."} I don't have a record for that day.${near} I can look it up fresh.`
      : "I have no saved questions yet. Ask me something and I will remember it.");
    return;
  }
  // One question on that day: show it with its answer. Several: list them.
  const answered = pool.filter((turn) => turn.outcome !== "unanswered");
  if (dated && pool.length === 1 && pool[0] && answered.length === 1) {
    yield* detail(input, deps, pool[0], [pool[0]], [], now, finish);
    return;
  }
  const shown = pool.slice(0, LIST_MAX);
  const scope = dated ? windows.map((window) => window.reading).join(" ") : "most recent";
  const head = dated
    ? `${scope}: you asked ${pool.length} ${pool.length === 1 ? "question" : "questions"}.`
    : `Your ${shown.length} most recent questions, newest first:`;
  const more = pool.length > shown.length ? `\n\n…and ${pool.length - shown.length} more.` : "";
  yield { event: "card", rows: [], shape: "recall" };
  yield* finish(`${head}\n\n${bullets(shown, input.timeZone)}${more}\n\nAsk “What did I ask about <topic>?” to see the answer I gave.`);
}

function bullets(turns: ListedTurn[], timeZone: string): string {
  return turns
    .map((turn) => {
      const tag = turn.seeded ? " (demo history)" : turn.provenance === "user" ? " (you told me)" : turn.outcome === "unanswered" ? " (no source answered it)" : "";
      return `- ${stamp(new Date(turn.utcTs), turn.timeZone || timeZone)} · ${turn.text}${tag}`;
    })
    .join("\n");
}

/**
 * Share of the asked subject words found in the question, its answer, or its stored claims.
 * "What did I ask about in Marvel?" matches "Who is Doom" when the answer said Marvel Comics.
 */
function matchScore(deps: TurnDeps, terms: string[], turn: ListedTurn): number {
  if (terms.length === 0) return 0;
  const reply = nextAssistantTurn(deps.db, turn);
  const claims = reply ? claimsForTurn(deps.db, reply.id) : [];
  const blob = [
    turn.text,
    askText(turn),
    reply?.text ?? "",
    ...claims.flatMap((claim) => [claim.entity, claim.attribute, claim.value, claim.quote ?? "", claim.sourceDomain ?? ""]),
  ].join("\n");
  const have = new Set([...turnKey(turn).split(" "), ...topicTerms(blob)].map((term) => term.toLowerCase()));
  const foldedHave = new Set([...have].map((term) => fold(term)));
  foldedHave.add(fold(blob));
  // "spiderman" matches "Spider-Man"; "marvel" matches "Marvel Comics" in the answer.
  return terms.filter((term) => {
    const key = term.toLowerCase();
    return have.has(key) || foldedHave.has(fold(term)) || termIn(blob, term) || [...have].some((h) => fold(h).includes(fold(term)) || fold(term).includes(fold(h)));
  }).length / terms.length;
}

function summaryText(deps: TurnDeps, timeZone: string): string {
  const stats = memoryStats(deps.db);
  if (stats.questions === 0 && stats.facts === 0) {
    return "I have nothing saved yet. Each question you ask is kept here, with the sources I used.";
  }
  const lines = [
    "This is what I have saved, read from my database just now:",
    `- ${stats.questions} ${stats.questions === 1 ? "question" : "questions"} across ${stats.chats} ${stats.chats === 1 ? "chat" : "chats"}: ${stats.answered} answered with sources, ${stats.unanswered} where no source answered it.`,
    `- ${stats.facts} ${stats.facts === 1 ? "fact" : "facts"} currently stored from web pages and snippets. ${stats.replaced} older ${stats.replaced === 1 ? "one was" : "ones were"} replaced when you asked again or re-checked.`,
    stats.seededTurns > 0 ? `- ${stats.seededTurns} of the questions are labelled demo history.` : "",
    stats.latest ? `- Latest: “${stats.latest.text}” on ${stamp(new Date(stats.latest.utcTs), stats.latest.timeZone || timeZone)}.` : "",
    "I use memory only when you ask about your own history or repeat a question. Every factual answer still comes from a web search made this turn.",
  ];
  return lines.filter(Boolean).join("\n");
}

function excerpt(text: string): string {
  const flat = text.replace(/[ \t]+\n/g, "\n").trim();
  return flat.length <= 700 ? flat : `${flat.slice(0, 700).trimEnd()}…`;
}
