const LEAD = /^(?:and|also|what about|how about|what of)\s+(?:(?:in|for|at|on|of|about)\s+)?(?:the\s+)?(.+?)[?.!\s]*$/i;
/** The last "in X / of X / for X" phrase of a question. */
const TAIL = /\b(?:in|of|for|at|on)\s+([^?.!,]+?)\s*[?.!]*$/i;
const ENTITY = /\p{Lu}[\p{L}\p{N}]*(?:\s+\p{Lu}[\p{L}\p{N}]*)*/u;
const NOT_ENTITY = new Set(["who", "what", "when", "where", "why", "how", "which", "is", "are", "was", "the", "tell", "show", "give", "does", "do", "can"]);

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
