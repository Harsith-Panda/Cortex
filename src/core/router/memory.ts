import { topicTerms } from "../ledger/recall";

/**
 * Is the user asking about the conversation itself? Decided in code, from a list of phrasings,
 * never by a model. Anything that is not a memory question is a web question.
 */
export type MemoryAsk =
  | { kind: "summary" }
  /** "What all did I ask today?" No subject, so the answer is a list of questions. */
  | { kind: "list"; terms: string[] }
  /** "Which state CM did I ask about earlier?" A subject, so the answer is that earlier turn. */
  | { kind: "topic"; terms: string[] };

const SUMMARY = [
  /\bwhat\s+(?:do|did)\s+you\s+(?:remember|know|store|save|keep)\s+(?:about\s+)?(?:me|us|our)\b/i,
  /\bwhat\s+(?:is|'s|have\s+you)\s+(?:in\s+)?(?:your\s+)?(?:memory|saved|stored|remembered)\b/i,
  /\bhow\s+does\s+(?:your|the)\s+memory\s+work\b/i,
  /\bdo\s+you\s+(?:save|store|keep|log|record)\s+(?:my|our|what)\b/i,
  /\bwhat\s+(?:have\s+you\s+)?(?:saved|stored)\b/i,
];

/** Phrasings of "I said / you said / we discussed / earlier". Each needs a first or second person. */
const CUES = [
  /\b(?:did|have|had|was|were)\s+(?:i|we)\s+(?:\w+\s+){0,2}?(?:ask|asked|say|said|tell|told|mention|mentioned|search|searched|discuss|discussed|talk|talked|speak|spoke|check|checked|look|looked|query|queried|request|requested|wonder|wondered|type|typed)\b/i,
  // After typo repair: "What I did ask about…" (was "Idid").
  /\b(?:i|we)\s+did\s+(?:ask|say|tell|mention|search|check|look)\b/i,
  /\b(?:i|we)\s+(?:\w+\s+){0,2}?(?:asked|said|told|mentioned|searched|queried|discussed|talked|spoke|shortlisted|picked|chose|compared|decided)\b/i,
  /\byou\s+(?:\w+\s+){0,2}?(?:told|said|answered|replied|gave|showed|mentioned|found|searched|recommended|suggested)\b/i,
  /\bwhat\s+(?:did|have)\s+you\s+(?:\w+\s+){0,2}?(?:tell|say|told|said|answer|find|found|reply|give|gave|show|showed|recommend)/i,
  /\b(?:remind|recap)\b/i,
  /\bdo\s+you\s+remember\b/i,
  /\bmy\s+(?:last|previous|earlier|first|recent|latest|past|old)\s+(?:question|questions|query|queries|message|messages|search|searches|prompt|prompts|chat|chats)\b/i,
  /\b(?:our|the|my)\s+(?:earlier\s+|previous\s+|past\s+)?(?:conversation|chat)\b/i,
  /\b(?:question|chat|conversation|search|query)\s+history\b/i,
  /\b(?:list|show|give|see)\s+(?:me\s+)?(?:all\s+)?(?:of\s+)?(?:my|the|our)\s+(?:past\s+|previous\s+|earlier\s+|recent\s+)?(?:questions|queries|searches|prompts|messages|history)\b/i,
  /^\s*(?:show\s+|see\s+)?(?:my\s+)?history\s*\??\s*$/i,
];

/** Words that point at the past or at the chat, not at the subject. */
const RECALL_WORDS = new Set([
  "ask", "asked", "asking", "said", "say", "told", "tell", "mention", "mentioned", "search", "searched",
  "discuss", "discussed", "talk", "talked", "spoke", "question", "questions", "query", "queries", "prompt",
  "prompts", "message", "messages", "remember", "remind", "recap", "summarize", "summarise", "answer",
  "answered", "replied", "gave", "give", "show", "list", "see", "know", "whom", "earlier", "previously", "previous",
  "before", "ago", "last", "past", "recent", "recently", "first", "latest", "time", "times", "chat", "chats",
  "conversation", "history", "yesterday", "today", "tonight", "week", "month", "year", "morning", "evening",
  "night", "all", "else", "much", "many", "far", "everything", "anything", "something", "thing", "things",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "jan", "feb", "mar", "apr",
  "may", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "january", "february", "march", "april",
  "june", "july", "august", "september", "october", "november", "december", "was", "did", "have", "had",
  "check", "checked", "look", "looked", "found", "find", "recommended", "suggested", "typed", "wondered",
  "again", "once", "ever", "already", "just", "now", "then",
]);

const LIST_WORDS = /\b(?:what\s+all|what\s+else|everything|all\s+(?:my|the|of)|so\s+far|history|list|recap|summari[sz]e)\b/i;

/**
 * Fix common glued typos before cue matching: "Iast"/"Ilast" → "I last", "Idid" → "I did",
 * "did last ask" (missing I) → "did I last ask". Code only — the model never sees these.
 */
export function normalizeMemoryCue(text: string): string {
  return text
    // "I last" with the space gone and often the leading "l" dropped → "Iast".
    .replace(/\bIast\b/gi, "I last")
    .replace(/\b(I|we|you)(last|first|earlier|previous|recent|latest|did|have|had|asked|said|told|mentioned|searched)\b/gi, "$1 $2")
    .replace(/\b(did|have|had|was|were)(I|we|you)\b/gi, "$1 $2")
    .replace(/\b(last|earlier|previous|recent)(ask|asked|question|questions|query|queries)\b/gi, "$1 $2")
    // Dropped pronoun: "What did last ask about…" → "What did I last ask about…"
    .replace(/\b(did|have|had)\s+(last|earlier|previously)\s+(ask|asked|say|said|tell|told)\b/gi, "$1 I $2 $3");
}

export function memoryAsk(text: string, datePhrases: string[] = []): MemoryAsk | null {
  const normalized = normalizeMemoryCue(text);
  if (SUMMARY.some((pattern) => pattern.test(normalized))) return { kind: "summary" };
  if (!CUES.some((pattern) => pattern.test(normalized))) return null;
  const terms = memoryTerms(normalized, datePhrases);
  if (terms.length === 0) return { kind: "list", terms };
  return LIST_WORDS.test(normalized) && terms.length <= 1 ? { kind: "list", terms } : { kind: "topic", terms };
}

export function isMemoryQuestion(text: string): boolean {
  return memoryAsk(text) !== null;
}

/** The subject of a memory question, with the date phrases and the recall words taken out. */
export function memoryTerms(text: string, datePhrases: string[] = []): string[] {
  let rest = normalizeMemoryCue(text);
  for (const phrase of datePhrases) {
    if (phrase.length > 0) rest = rest.replace(new RegExp(escape(phrase), "i"), " ");
  }
  return topicTerms(rest).filter((term) => !RECALL_WORDS.has(term));
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const DATE_WORDS = new Set([
  "yesterday", "today", "tonight", "ago", "last", "week", "month", "morning", "evening", "night", "monday",
  "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "jan", "feb", "mar", "apr", "may", "jun",
  "jul", "aug", "sep", "sept", "oct", "nov", "dec", "january", "february", "march", "april", "june", "july",
  "august", "september", "october", "november", "december",
]);
const CHANGE_WORDS = new Set([
  "changed", "change", "changes", "since", "still", "correct", "right", "true", "valid", "accurate", "date",
  "recheck", "check", "again", "verify", "update", "updated", "anymore", "any", "anything", "new", "shipped",
]);

/**
 * The subject of a question for memory: its topic words without "changed / still correct / since Monday".
 * "Has Neon changed pricing since Monday?" and "Neon pricing" are the same subject.
 */
export function subjectText(text: string): string {
  return topicTerms(text).filter((term) => !CHANGE_WORDS.has(term) && !DATE_WORDS.has(term)).join(" ");
}

/** "Remember that my team is 20 people." A stated fact, stored as the user's own words. */
export function statedFact(text: string): string | null {
  const match = text.match(/^\s*(?:please\s+)?(?:remember|note|keep in mind|fyi|for the record)\b[:,]?\s*(?:that\s+)?([\s\S]{3,})$/i);
  return match?.[1]?.trim() ? text.trim() : null;
}

/** Subject words of a recheck: no recall words, no "changed / still correct", no dates. */
export function subjectTerms(text: string, datePhrases: string[] = []): string[] {
  return memoryTerms(text, datePhrases).filter((term) => !CHANGE_WORDS.has(term) && !DATE_WORDS.has(term));
}
