import { z } from "zod";
import { INTENTS, type Intent } from "../ledger/recall";
import { asksRecheck } from "../freshness/zone";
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

const META = /\b(who are you|what are you|what can you do|how do you work|what is cortex|are you (?:an? )?(?:ai|bot|chatgpt|gpt))\b/i;
const GREETING = /^(hi|hello|hey|yo|thanks|thank you|thx|good (?:morning|evening|afternoon)|bye)\b[\s!.,?]*$/i;
const REWRITE = /\b(rewrite|rephrase)\b/i;
const MATH = /^\s*\d+\s*[+\-*/]\s*\d+\s*$/;
/** "and in Mumbai?", "what about the price", "tell me more". These continue the previous question of the chat. */
const FOLLOWUP = /^(?:and|also|what about|how about|what else|tell me more|more|go on|elaborate|expand|same (?:for|question)|compare (?:it|that|this|them)|what of)\b/i;
const PRONOUN = /\b(?:its|that|this|they|them|those|these|he|him|she|her|there)\b/i;

/**
 * Pure code. Search is the default: anything that is not clearly about the chat itself,
 * small talk, or a continuation is a web question. The router model is not asked, because
 * a model guess here once sent "CM of Tamil Nadu" to memory.
 */
export function heuristicIntent(text: string, datePhrases: string[] = []): RoutedIntent {
  const trimmed = text.trim();
  if (META.test(trimmed)) return { intent: "meta", confidence: 0.95, queries: [] };
  const memory = memoryAsk(trimmed, datePhrases);
  if (memory) {
    if (memory.kind !== "summary" && asksRecheck(trimmed)) return { intent: "recheck", confidence: 0.92, queries: [] };
    return { intent: "recall", confidence: 0.95, queries: [] };
  }
  if (GREETING.test(trimmed) || REWRITE.test(trimmed) || MATH.test(trimmed)) {
    return { intent: "chat", confidence: 0.9, queries: [] };
  }
  if (asksRecheck(trimmed) || /\bshortlisted\b/i.test(trimmed)) return { intent: "recheck", confidence: 0.9, queries: [] };
  const words = trimmed.split(/\s+/).length;
  if ((FOLLOWUP.test(trimmed) && words <= 14) || (PRONOUN.test(trimmed) && words <= 6)) {
    return { intent: "followup", confidence: 0.85, queries: [] };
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
