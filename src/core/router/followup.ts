import { topicTerms } from "../ledger/recall";

/**
 * How this message continues the previous turn of the chat.
 * Decided in code. "of what?" and "for which year were you speaking about?" are clarify;
 * "and in Mumbai?" is a swap; "what about the price?" extends the previous search.
 */
export type FollowupPlan =
  /** Answer from the previous reply. No new web search. */
  | { kind: "clarify" }
  /** Search this standalone question (place/name swapped in). */
  | { kind: "swap"; query: string }
  /** Search previous question + this message. */
  | { kind: "extend" };

const LEAD = /^(?:and|also|what about|how about|what of)\s+(?:(?:in|for|at|on|of|about)\s+)?(?:the\s+)?(.+?)[?.!\s]*$/i;
const TAIL = /\b(?:in|of|for|at|on)\s+([^?.!,]+?)\s*[?.!]*$/i;
const ENTITY = /\p{Lu}[\p{L}\p{N}]*(?:\s+\p{Lu}[\p{L}\p{N}]*)*/u;
const NOT_ENTITY = new Set(["who", "what", "when", "where", "why", "how", "which", "is", "are", "was", "the", "tell", "show", "give", "does", "do", "can"]);

/** Continues the last answer: elliptical, "you said", "previously", "of what?", "which year?". */
const CLARIFY = [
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

/** Surface forms that start a continuation of the previous question. */
const CONTINUE = /^(?:and|also|what about|how about|what else|what of|tell me more|more|go on|elaborate|expand|same (?:for|question)|compare (?:it|that|this|them)|of what|for what|about what|which year|which one)\b/i;
const PRONOUN = /\b(?:its|that|this|they|them|those|these|he|him|she|her|there|it)\b/i;

/**
 * True when this message only makes sense with the previous turn of the chat.
 * Used by intent routing. Does not need the previous text.
 */
export function isFollowup(text: string): boolean {
  const trimmed = text.trim();
  const words = trimmed.split(/\s+/).filter(Boolean).length;
  const subjects = topicTerms(trimmed).length;
  // Unambiguous continuations about the previous reply (even when long).
  if (CLARIFY.some((pattern) => pattern.test(trimmed))) return true;
  if (CONTINUE.test(trimmed) && words <= 16) return true;
  // A pronoun or a tiny question only counts when there is almost no new subject.
  // "Is it true that Bitcoin hit 100k?" and "Why is the sky blue?" stay fresh searches.
  if (PRONOUN.test(trimmed) && words <= 8 && subjects <= 1) return true;
  if (words <= 5 && trimmed.includes("?") && subjects <= 1) return true;
  return false;
}

/**
 * Pick how to continue. `previous` is the last answered question of this chat (standalone form).
 * Returns null only when there is no previous question to continue.
 */
export function planFollowup(previous: string | null | undefined, followup: string): FollowupPlan | null {
  if (!previous?.trim()) return null;
  const trimmed = followup.trim();
  if (CLARIFY.some((pattern) => pattern.test(trimmed))) return { kind: "clarify" };
  // Bare "of what?" / "about what?" with no new noun: clarify, never a dictionary search.
  if (/^(?:of|for|about|to|from|with|by)\s+what\??$/i.test(trimmed)) return { kind: "clarify" };
  if (topicTerms(trimmed).length === 0 && trimmed.split(/\s+/).length <= 6) return { kind: "clarify" };

  const swapped = followupQuery(previous, trimmed);
  if (swapped) return { kind: "swap", query: swapped };
  return { kind: "extend" };
}

/**
 * "and in Mumbai?" after "Delhi weather" is "Mumbai weather". Code swaps the place or name when the
 * follow-up names a new one, so the search is not "delhi weather and in mumbai". Returns null when
 * the follow-up asks about another attribute ("what about the price?"): then the two are joined.
 */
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
