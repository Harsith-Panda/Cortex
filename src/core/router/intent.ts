import { z } from "zod";
import { INTENTS, type Intent } from "../ledger/recall";
import { isLiveQuestion } from "../freshness/volatility";
import { asksRecheck } from "../freshness/zone";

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

const META = /\b(who are you|what can you do|how do you work|what is cortex)\b/i;
const GREETING = /^(hi|hello|hey|thanks|thank you)\b/i;
const REWRITE = /\b(rewrite|rephrase)\b/i;
const EXPLAIN = /^(explain|define)\b/i;
const MATH = /^\s*\d+\s*[+\-*/]\s*\d+\s*$/;
const ASKED = /\b(what did i ask|i asked)\b/i;
const FOLLOWUP = /^(what about|and the|and)\b/i;
/** A plain question is a search. The router model is only for text that is none of the above. */
const QUESTION = /^(who|what|when|where|why|how|which|is|are|was|were|do|does|did|can|could|will|should|tell me|show me|give me|find|list|compare|best|top|latest|recent|news)\b/i;

/** Code decides when it is sure. The model runs only below 0.8, and only to pick an enum. */
export function heuristicIntent(text: string): RoutedIntent {
  const trimmed = text.trim();
  if (META.test(trimmed)) return { intent: "meta", confidence: 0.95, queries: [] };
  if (ASKED.test(trimmed) && asksRecheck(trimmed)) return { intent: "recheck", confidence: 0.92, queries: [] };
  if (ASKED.test(trimmed)) return { intent: "recall", confidence: 0.9, queries: [] };
  if (GREETING.test(trimmed) || REWRITE.test(trimmed) || MATH.test(trimmed)) {
    return { intent: "chat", confidence: 0.9, queries: [] };
  }
  if (EXPLAIN.test(trimmed) || isLiveQuestion(trimmed)) {
    return { intent: "fresh", confidence: 0.9, queries: [] };
  }
  if (asksRecheck(trimmed) || /\bshortlisted\b/i.test(trimmed)) return { intent: "recheck", confidence: 0.9, queries: [] };
  if (FOLLOWUP.test(trimmed) && trimmed.length < 80) return { intent: "followup", confidence: 0.85, queries: [] };
  if (QUESTION.test(trimmed) || trimmed.includes("?")) return { intent: "fresh", confidence: 0.85, queries: [] };
  return { intent: "fresh", confidence: 0.55, queries: [] };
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
