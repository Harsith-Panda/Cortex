import { z } from "zod";
import { INTENTS, type Intent } from "../ledger/recall";
import { asksRecheck } from "../freshness/zone";
import { isPureCalendarAsk } from "../time/resolve";
import { GREETING, IDENTITY, SMALL_TALK, VAGUE_POINT, isIdentityOrChat, isIncompleteAsk } from "./chat";
import { isFollowup } from "./followup";
import { memoryAsk } from "./memory";

export const routerSchema = z
  .object({
    intent: z.enum(INTENTS),
    queries: z.array(z.string().min(1).max(200)).max(3).default([]),
  })
  .strict();

export const ROUTER_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["intent", "queries"],
  properties: {
    intent: { type: "string", enum: [...INTENTS] },
    queries: { type: "array", maxItems: 3, items: { type: "string" } },
  },
} as const;

export type RoutedIntent = {
  intent: Intent;
  confidence: number;
  queries: string[];
};

const REWRITE = /\b(rewrite|rephrase)\b/i;
const MATH = /^\s*\d+\s*[+\-*/]\s*\d+\s*$/;

/**
 * Pure code. Search is the default: anything that is not clearly about the chat itself,
 * small talk, or a continuation is a web question. The router model is not asked, because
 * a model guess here once sent "CM of Tamil Nadu" to memory.
 *
 * Order matters: identity / small talk before memory cues and before follow-up heuristics,
 * so "what are we?" never becomes a passage clarify or a web search.
 */
export function heuristicIntent(text: string, datePhrases: string[] = [], recentContext = ""): RoutedIntent {
  const trimmed = text.trim();
  if (IDENTITY.test(trimmed)) return { intent: "meta", confidence: 0.95, queries: [] };
  if (
    SMALL_TALK.test(trimmed)
    || GREETING.test(trimmed)
    || VAGUE_POINT.test(trimmed)
    || isIncompleteAsk(trimmed)
    || REWRITE.test(trimmed)
    || MATH.test(trimmed)
  ) {
    return { intent: "chat", confidence: 0.9, queries: [] };
  }
  const memory = memoryAsk(trimmed, datePhrases);
  if (memory) {
    if (memory.kind !== "summary" && asksRecheck(trimmed)) return { intent: "recheck", confidence: 0.92, queries: [] };
    return { intent: "recall", confidence: 0.95, queries: [] };
  }
  if (asksRecheck(trimmed) || /\bshortlisted\b/i.test(trimmed)) return { intent: "recheck", confidence: 0.9, queries: [] };
  // Calendar-only asks before follow-up: "which date does yesterday refer to?" must not open search.
  if (isPureCalendarAsk(trimmed, datePhrases)) {
    return { intent: "chat", confidence: 0.95, queries: [] };
  }
  // Continuations before "fresh", including questions that reuse a year/name from this chat.
  // Identity/chat phrases are never follow-ups even if the thread has context.
  if (!isIdentityOrChat(trimmed) && isFollowup(trimmed, recentContext)) {
    return { intent: "followup", confidence: 0.9, queries: [] };
  }
  return { intent: "fresh", confidence: 0.9, queries: [] };
}

export function parseMath(text: string): number | null {
  const match = text.trim().match(/^(\d+)\s*([+\-*/])\s*(\d+)$/);
  if (!match) return null;
  const left = Number(match[1]);
  const right = Number(match[3]);
  const op = match[2];
  const value = op === "+" ? left + right : op === "-" ? left - right : op === "*" ? left * right : right === 0 ? null : left / right;
  return value == null || !Number.isFinite(value) ? null : value;
}
