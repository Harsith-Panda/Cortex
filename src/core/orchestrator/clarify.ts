import type { CortexEvent } from "../../shared/events";
import type { Passage } from "../answer/passages";
import { writeAnswer } from "../answer/write";
import {
  askText,
  claimsForTurn,
  nextAssistantTurn,
  threadBeats,
  type ListedTurn,
  type ThreadBeat,
} from "../ledger/list";
import { TOPIC_PROBE } from "../router/followup";
import { persistTurn } from "./persist";
import { emptyWorkLog } from "./research";
import type { TurnDeps, TurnInput } from "./turn";
import { stamp } from "./web";

/**
 * A follow-up about the ongoing chat ("of what?", "about which topic?", "which year?").
 * Uses the conversation *anchor* (the last real question) plus recent turns — not only the
 * immediate previous clarify hop. No new web search.
 */
export async function* clarifyAnswer(
  input: TurnInput,
  deps: TurnDeps,
  now: Date,
  /** The root question of this flow (e.g. "future of tech"), never a nested clarify. */
  anchor: ListedTurn,
): AsyncGenerator<CortexEvent> {
  const started = deps.clock.now().getTime();
  const log = emptyWorkLog();
  log.memoryNote = "continuing the conversation, no new search";
  const root = askText(anchor);
  const reply = nextAssistantTurn(deps.db, anchor);
  const beats = threadBeats(deps.db, input.threadId, 10);
  if (!reply?.text?.trim() && beats.length === 0) {
    const text = `I don't have earlier answers in this chat to continue from. Ask the question again, or say what you want to know.`;
    yield { event: "token", text };
    const memory = persistTurn(input, deps, "followup", input.message.trim(), text, [], now, {
      outcome: "unanswered",
      topicText: root,
      resolved: root,
    });
    yield { event: "work_log", ...log, memory, elapsedMs: Math.max(0, deps.clock.now().getTime() - started) };
    yield { event: "done", text, shape: "plain", checkedAt: deps.clock.now().toISOString(), userTurnId: memory.userTurnId, assistantTurnId: memory.assistantTurnId };
    return;
  }

  const claims = reply ? claimsForTurn(deps.db, reply.id).filter((claim) => claim.sourceUrl) : [];
  // Passages: root answer first (the facts), then later clarifications in this flow.
  const passages = [
    ...passagesFrom(reply?.text ?? "", Math.max(1, claims.length), 1),
    ...clarificationPassages(beats, anchor, Math.max(1, claims.length)),
  ].slice(0, 10);
  const sources = claims.length > 0
    ? uniqueSources(claims, now)
    : [{
      id: "p1",
      url: "",
      seeded: anchor.seeded,
      n: 1,
      title: "conversation",
      domain: "conversation",
      kind: "snippet" as const,
      cited: true,
      checkedAt: reply?.utcTs ?? now.toISOString(),
      party: "memory" as const,
    }];

  yield { event: "status", text: "Continuing the conversation" };
  // Topic probes must name the root subject in code — the model otherwise invents a meta answer about "years".
  if (TOPIC_PROBE.test(input.message)) {
    const lead = `We were talking about “${root}”.`;
    const bite = stripMeta(reply?.text ?? "").split(/(?<=[.!?])\s+/)[0] ?? "";
    const body = [
      bite && bite.length > 20 ? `${lead} ${bite}` : lead,
      `Continuing from “${root}” (${stamp(new Date(anchor.utcTs), anchor.timeZone || input.timeZone)}).`,
      `As of ${stamp(now, input.timeZone)}.`,
    ].filter(Boolean).join("\n\n");
    yield { event: "token", text: body };
    if (sources.some((source) => source.url)) yield { event: "sources", sources: sources.filter((source) => source.url) };
    const memory = persistTurn(input, deps, "followup", input.message.trim(), body, [], now, {
      outcome: "answered",
      topicText: root,
      resolved: root,
      coreText: lead,
    });
    log.elapsedMs = Math.max(0, deps.clock.now().getTime() - started);
    yield { event: "work_log", ...log, memory };
    yield { event: "done", text: body, shape: "plain", checkedAt: deps.clock.now().toISOString(), userTurnId: memory.userTurnId, assistantTurnId: memory.assistantTurnId };
    return;
  }
  const written = await writeAnswer({
    question: input.message.trim(),
    userMessage: input.message.trim(),
    now,
    timeZone: input.timeZone,
    passages: passages.length > 0 ? passages : [{ text: stripMeta(reply?.text ?? root), sourceN: 1, kind: "snippet", score: 1 }],
    sourceCount: Math.max(sources.length, passages.length > 0 ? Math.max(...passages.map((p) => p.sourceN)) : 1),
    earlierQuestion: root,
    earlierAnswer: stripMeta(reply?.text ?? ""),
    thread: formatThread(beats),
    complete: (messages) => deps.complete("speaker", messages),
  });
  if (written.degraded) {
    yield {
      event: "degraded",
      reason: written.reason === "rejected"
        ? "The model's draft added details the conversation does not contain, so these are the earlier answers' own words."
        : "The writing model is busy or out of free quota, so these are the earlier answers' own words.",
    };
  }

  const body = [
    written.text.trim() || fallbackFrom(beats, reply?.text ?? ""),
    `Continuing from “${root}” (${stamp(new Date(anchor.utcTs), anchor.timeZone || input.timeZone)}).`,
    `As of ${stamp(now, input.timeZone)}.`,
  ].filter(Boolean).join("\n\n");

  yield { event: "token", text: body };
  if (sources.some((source) => source.url)) yield { event: "sources", sources: sources.filter((source) => source.url) };
  // Always keep resolved on the root so the next clarify does not re-anchor on this hop.
  const memory = persistTurn(input, deps, "followup", input.message.trim(), body, [], now, {
    outcome: "answered",
    topicText: root,
    resolved: root,
    coreText: written.text.trim() || fallbackFrom(beats, reply?.text ?? ""),
  });
  log.elapsedMs = Math.max(0, deps.clock.now().getTime() - started);
  yield { event: "work_log", ...log, memory };
  yield { event: "done", text: body, shape: "plain", checkedAt: deps.clock.now().toISOString(), userTurnId: memory.userTurnId, assistantTurnId: memory.assistantTurnId };
}

/** Later clarify replies in this flow, so "about which topic?" still sees the year mention and the root. */
function clarificationPassages(beats: ThreadBeat[], anchor: ListedTurn, sourceCount: number): Passage[] {
  const afterRoot = beats.slice(beats.findIndex((beat) => beat.role === "user" && beat.text === anchor.text) + 1);
  const assistantBits = afterRoot.filter((beat) => beat.role === "assistant").map((beat) => beat.text);
  const out: Passage[] = [];
  let n = 1;
  for (const text of assistantBits) {
    for (const passage of passagesFrom(text, sourceCount, n)) {
      out.push(passage);
      n = Math.min(sourceCount, n + 1);
    }
  }
  return out;
}

function passagesFrom(answer: string, sourceCount: number, startN = 1): Passage[] {
  const body = stripMeta(answer);
  if (!body) return [];
  const sentences = body
    .split(/(?<=[.!?])\s+|\n+/)
    .map((part) => part.replace(/\[\d{1,2}\]/g, "").replace(/\*\*/g, "").trim())
    .filter((part) => part.length >= 20);
  const usable = sentences.length > 0 ? sentences.slice(0, 6) : [body.slice(0, 500)];
  return usable.map((text, index) => ({
    text,
    sourceN: ((startN - 1 + index) % sourceCount) + 1,
    kind: "snippet" as const,
    score: 1,
  }));
}

function formatThread(beats: ThreadBeat[]): string {
  return beats
    .map((beat) => `${beat.role === "user" ? "User" : "Cortex"}: ${beat.text.slice(0, 400)}`)
    .join("\n");
}

function fallbackFrom(beats: ThreadBeat[], rootAnswer: string): string {
  const last = [...beats].reverse().find((beat) => beat.role === "assistant");
  return stripMeta(last?.text ?? rootAnswer);
}

function uniqueSources(
  claims: Array<{ sourceUrl: string | null; sourceDomain: string | null; seeded: boolean; observedAt: string; evidenceKind: string | null }>,
  now: Date,
) {
  const seen = new Set<string>();
  return claims
    .filter((claim) => claim.sourceUrl && !seen.has(claim.sourceUrl) && seen.add(claim.sourceUrl))
    .map((claim, index) => ({
      id: `p${index + 1}`,
      url: claim.sourceUrl ?? "",
      seeded: claim.seeded,
      n: index + 1,
      domain: claim.sourceDomain ?? undefined,
      kind: claim.evidenceKind === "page" ? ("page" as const) : ("snippet" as const),
      cited: true,
      checkedAt: claim.observedAt || now.toISOString(),
      party: "memory" as const,
    }));
}

function stripMeta(text: string): string {
  return text
    .replace(/\n*You asked this before[\s\S]*$/m, "")
    .replace(/\n*Continuing from[\s\S]*$/m, "")
    .replace(/\n*As of [^\n]+/g, "")
    .trim();
}
