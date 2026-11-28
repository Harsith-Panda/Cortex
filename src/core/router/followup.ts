import { topicTerms } from "../ledger/recall";
import { isIdentityOrChat } from "./chat";

/**
 * How this message continues the previous turn of the chat.
 * Decided in code. "of what?" and "for which year were you speaking about?" are clarify;
 * "and in Mumbai?" is a swap; "what about the price?" extends the previous search.
 * A question that reuses a year or name from the recent thread ("Which start at 1962?")
 * is clarify — not a fresh search that drifts to Navy SEALs.
 */
export type FollowupPlan =
  | { kind: "clarify" }
  | { kind: "swap"; query: string }
  | { kind: "extend" };

const LEAD = /^(?:and|also|what about|how about|what of)\s+(?:(?:in|for|at|on|of|about)\s+)?(?:the\s+)?(.+?)[?.!\s]*$/i;
const TAIL = /\b(?:in|of|for|at|on)\s+([^?.!,]+?)\s*[?.!]*$/i;
const ENTITY = /\p{Lu}[\p{L}\p{N}]*(?:\s+\p{Lu}[\p{L}\p{N}]*)*/u;
const NOT_ENTITY = new Set(["who", "what", "when", "where", "why", "how", "which", "is", "are", "was", "the", "tell", "show", "give", "does", "do", "can"]);

/** "about which topic…", "what were we talking about", "which subject mentioned 2000". */
export const TOPIC_PROBE = /\b(?:which|what)\s+(?:topic|subject)\b|\btopic\b.{0,40}\b(?:mention|mentioned|discuss|discussed|talking|about)\b|\b(?:mention|mentioned|discuss|discussed|talking)\b.{0,40}\b(?:topic|subject)\b|\bwhat\s+(?:were|are|was)\s+we\s+(?:talking|discussing|speaking)\b|\bwhat\s+(?:is|was)\s+this\s+(?:about|on)\b/i;

const CLARIFY = [
  TOPIC_PROBE,
  /^(?:of|for|about|to|from|with|by|on)\s+(?:what|whom|which|who)\b/i,
  /^(?:which|what)\s+(?:year|one|ones|date|time|month|day|name|part|kind|type|topic|subject|ones?)\b/i,
  /^(?:about\s+)?(?:which|what)\s+(?:topic|subject|one)\b/i,
  /\babout\s+what\b|\bwhat\s+(?:the\s+)?(?:year|date|figure|number)\s+\d{2,4}\s+refers?\b/i,
  /\b(?:previous|earlier|prior)\s+(?:convo|conversation|chat|answer|reply|message)\b/i,
  /^(?:why|how so|how come|meaning|explain(?:\s+that)?|clarify|go on|continue|and then|so what|what then)\s*\??$/i,
  /\b(?:you\s+(?:just\s+)?(?:said|mentioned|meant|wrote|spoke|speaking|talking|referring)|your\s+(?:answer|reply|previous|last)|(?:just\s+)?(?:now|above)|previously|earlier(?:\s+on)?)\b/i,
  /\b(?:speaking|talking|referring)\s+about\b/i,
  /^(?:that|this|those|these|it)\s+(?:one|year|date|time|mean|means)?\s*\??$/i,
  /^\s*(?:and\s+)?(?:you\??|huh\??|ok\??|okay\??)\s*$/i,
];

const CONTINUE = /^(?:and|also|what about|how about|what else|what of|tell me more|more|go on|elaborate|expand|same (?:for|question)|compare (?:it|that|this|them)|of what|for what|about what|which year|which one)\b/i;
const PRONOUN = /\b(?:its|that|this|they|them|those|these|he|him|she|her|there|it)\b/i;
const ASK_WH = /^(?:which|what|who|whom|when|where|whose|about)\b/i;
const FIGURE = /\b(?:1[6-9]\d{2}|20\d{2}|\d{3,})\b/g;

export function isFollowup(text: string, recentContext = ""): boolean {
  const trimmed = text.trim();
  // "what are we?" / greetings / "what is this?" are chat — not passage clarify.
  if (isIdentityOrChat(trimmed)) return false;
  const words = trimmed.split(/\s+/).filter(Boolean).length;
  const subjects = topicTerms(trimmed).length;
  if (TOPIC_PROBE.test(trimmed)) return true;
  if (CLARIFY.some((pattern) => pattern.test(trimmed))) return true;
  if (CONTINUE.test(trimmed) && words <= 16) return true;
  if (PRONOUN.test(trimmed) && words <= 8 && subjects <= 1) return true;
  // Short bare questions are follow-ups only when they look anaphoric (he/it/this) or clarifying.
  // Pure "what/who are we|you|i" already excluded above.
  if (words <= 5 && trimmed.includes("?") && subjects <= 1) {
    if (/^(?:what|who|why|how)\s+(?:are|am|is)\s+(?:we|you|i|us)\b/i.test(trimmed)) return false;
    return true;
  }
  if (recentContext && refersToPriorFact(trimmed, recentContext)) return true;
  return false;
}

export function planFollowup(
  previous: string | null | undefined,
  followup: string,
  recentContext = "",
): FollowupPlan | null {
  if (!previous?.trim()) return null;
  const trimmed = followup.trim();
  if (TOPIC_PROBE.test(trimmed)) return { kind: "clarify" };
  if (CLARIFY.some((pattern) => pattern.test(trimmed))) return { kind: "clarify" };
  if (/^(?:of|for|about|to|from|with|by)\s+what\??$/i.test(trimmed)) return { kind: "clarify" };
  if (topicTerms(trimmed).length === 0 && trimmed.split(/\s+/).length <= 6) return { kind: "clarify" };
  if (recentContext && refersToPriorFact(trimmed, recentContext)) return { kind: "clarify" };

  const swapped = followupQuery(previous, trimmed);
  if (swapped) return { kind: "swap", query: swapped };
  return { kind: "extend" };
}

export function refersToPriorFact(text: string, context: string): boolean {
  const ctx = context.toLowerCase();
  if (!ctx.trim()) return false;
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const figures = text.match(FIGURE) ?? [];
  const figuresInCtx = figures.filter((figure) => ctx.includes(figure.toLowerCase()));
  // Topic probe with years from this chat ("about which topic … 2000 and 2026") — always stay here.
  if (TOPIC_PROBE.test(text) && figuresInCtx.length > 0) return true;
  // A year/figure from this chat in a wh-/about-question (up to ~20 words).
  if (figuresInCtx.length > 0 && ASK_WH.test(text) && words <= 20) return true;
  if (!ASK_WH.test(text) || words > 8) return false;
  const filler = new Set(["start", "started", "appear", "appeared", "first", "begin", "began", "come", "came", "happen", "happened", "year", "years"]);
  const terms = topicTerms(text).filter((term) => !filler.has(term) && !/^\d+$/.test(term));
  if (terms.length === 0 || terms.length >= 3) return false;
  const ctxTerms = new Set(topicTerms(context));
  const hit = terms.filter((term) => ctxTerms.has(term) || ctx.includes(term));
  return hit.length >= Math.ceil(terms.length * 0.6) && hit.length > 0;
}

export function followupQuery(previous: string, followup: string): string | null {
  const subject = followup.trim().match(LEAD)?.[1]?.trim();
  if (!subject || subject.split(/\s+/).length > 4) return null;
  const withPreposition = /^(?:and|also|what about|how about|what of)\s+(?:in|for|at|on|of|about)\b/i.test(followup.trim());
  const capitalised = /^\p{Lu}/u.test(subject);
  if (!withPreposition && !capitalised) return null;
  const tail = previous.match(TAIL);
  if (tail?.[1]) return previous.replace(tail[1], subject);
  const entity = previous.match(ENTITY)?.[0];
  if (entity && !NOT_ENTITY.has(entity.toLowerCase())) return previous.replace(entity, subject);
  return null;
}
