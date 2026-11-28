const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE = /\b(?:\+\d{1,3}[\s-]?)?\(?\d{3}\)?[\s-]?\d{3}[\s-]?\d{4}\b/g;
const KEY = /\b(?:(?:sk|api|key)[_-][A-Za-z0-9]{16,}|gsk_[A-Za-z0-9]{8,}|tvly-[A-Za-z0-9]{8,}|AIza[0-9A-Za-z_-]{8,}|ghp_[A-Za-z0-9]{8,})\b/g;

/** Common words are not private just because an earlier message used them. */
const STOPWORDS = new Set([
  "about",
  "and",
  "any",
  "asked",
  "changed",
  "correct",
  "cost",
  "costs",
  "does",
  "for",
  "from",
  "has",
  "have",
  "plan",
  "plans",
  "price",
  "prices",
  "pricing",
  "since",
  "still",
  "team",
  "that",
  "the",
  "them",
  "this",
  "today",
  "what",
  "with",
  "you",
  "your",
]);
const IP = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const LOCAL_HOST = /\b[\w.-]+\.(?:local|internal)\b/gi;
const OUR_NAME = /\b(?:my|our)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/g;

/**
 * Drops private-looking terms before a query leaves the machine.
 * Keeps: words from the current message, stopwords/common words, and `publicTerms`
 * (web-sourced claim text). Removes: pattern hits (email/phone/key/IP/host/my-name)
 * and words that exist only in past user messages (cross-thread via pastPrivateText).
 */
export function filterQuery(
  query: string,
  currentMessage: string,
  pastUserText: string,
  publicTerms: string[] = [],
): { query: string; removed: string[] } {
  const removed: string[] = [];
  let next = query;
  for (const pattern of [EMAIL, PHONE, KEY, IP, LOCAL_HOST]) {
    next = next.replace(pattern, (hit) => {
      removed.push(hit);
      return " ";
    });
  }
  for (const match of query.matchAll(OUR_NAME)) {
    const name = match[1];
    if (!name) continue;
    if (currentMessage.toLowerCase().includes(name.toLowerCase())) continue;
    removed.push(name);
    next = next.replace(name, " ");
  }
  const current = new Set(words(currentMessage));
  const past = new Set(words(pastUserText));
  const publicWords = new Set(publicTerms.flatMap((term) => words(term)));
  // Short words ("of", "AI", "PM", "UK") are kept: they are never private and they carry meaning.
  const kept = tokens(next).filter((word) => {
    if (word.length <= 2 || STOPWORDS.has(word)) return true;
    if (past.has(word) && !current.has(word) && !publicWords.has(word)) {
      removed.push(word);
      return false;
    }
    return true;
  });
  return { query: kept.join(" "), removed: unique(removed) };
}

function tokens(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+(?:['’.+#-][\p{L}\p{N}]+)*/gu) ?? [];
}

function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => word.length > 2);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
