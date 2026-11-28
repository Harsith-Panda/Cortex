import { numbersIn } from "./guard";

export type Comparison =
  | { kind: "no_facts" }
  | { kind: "same" }
  | { kind: "different"; now: string[]; then: string[] };

/** Capitalised words that start sentences or are filler. They are not names. */
const COMMON = new Set([
  "key", "keys", "recent", "overall", "better", "ongoing", "future", "growth", "force", "forces", "driver",
  "drivers", "role", "roles", "industry", "tech", "technology", "answer", "source", "sources", "today",
  "year", "years", "month", "week", "day", "data", "report", "market", "company", "companies",
]);

const NOT_NAMES = new Set([
  "a", "after", "also", "although", "an", "and", "are", "as", "at", "based", "because", "before", "but", "by",
  "currently", "according", "for", "from", "he", "her", "here", "his", "however", "i", "if", "in", "is", "it",
  "its", "may", "no", "now", "of", "on", "one", "or", "per", "she", "since", "so", "some", "that", "the",
  "their", "there", "these", "they", "this", "those", "to", "today", "was", "were", "when", "where", "which",
  "while", "who", "with", "yes", "you", "your", "as", "sources", "source",
  "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "january", "february",
  "march", "april", "june", "july", "august", "september", "october", "november", "december", "monday",
  "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
]);

const NAME = /\p{Lu}[\p{L}\p{N}'’.-]*(?:\s+\p{Lu}[\p{L}\p{N}'’.-]*)*/gu;

/** Names and numbers an answer states. Lowercased, so "Vijay" and "vijay" are one fact. */
export function factsIn(text: string): string[] {
  const body = clean(text);
  const facts = new Set<string>(numbersIn(body));
  for (const match of body.matchAll(NAME)) {
    const words = match[0].replace(/[.'’-]+$/g, "").split(/\s+/);
    while (words.length > 0 && NOT_NAMES.has((words[0] ?? "").toLowerCase())) words.shift();
    const name = words.join(" ").toLowerCase();
    // One capitalised filler ("Key", "Recent") is noise. A real name has two words, or is long enough to be a proper noun.
    if (words.length >= 2 && name.length >= 5) facts.add(name);
    else if (words.length === 1 && name.length >= 5 && !NOT_NAMES.has(name) && !COMMON.has(name)) facts.add(name);
  }
  return [...facts];
}

/**
 * Did the new answer replace a name or a figure of the earlier one? Code decides this, not the model.
 * Extra detail, or a dropped detail, is rewording and does not count: a difference needs something
 * new and something gone of the same kind (a number for a number, a name for a name).
 * A name counts as gone only when none of its words appear in the other answer, so "C. Joseph Vijay"
 * and "Chandrasekhar Joseph Vijay" are one person. It never says the world is unchanged.
 */
export function compareAnswers(earlier: string, now: string): Comparison {
  const before = new Set(factsIn(earlier));
  const after = new Set(factsIn(now));
  if (before.size === 0 || after.size === 0) return { kind: "no_facts" };
  const earlierWords = wordsOf(earlier);
  const nowWords = wordsOf(now);
  const added = [...after].filter((value) => !before.has(value) && isNew(value, earlierWords));
  const gone = [...before].filter((value) => !after.has(value) && isNew(value, nowWords));
  const replaced = (test: (value: string) => boolean) => added.some(test) && gone.some(test);
  const isNumber = (value: string) => /^-?\d/.test(value);
  const numbers = replaced(isNumber);
  const names = replaced((value) => !isNumber(value));
  if (!numbers && !names) return { kind: "same" };
  const keep = (value: string) => (isNumber(value) ? numbers : names);
  return { kind: "different", now: added.filter(keep).slice(0, 4), then: gone.filter(keep).slice(0, 4) };
}

function wordsOf(text: string): Set<string> {
  return new Set(clean(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

/** A number is new when it is not in the other answer; a name is new when none of its words are. */
function isNew(fact: string, otherWords: Set<string>): boolean {
  if (/^-?\d/.test(fact)) return !otherWords.has(fact);
  const words = fact.split(/\s+/).filter((word) => word.length >= 3);
  return words.length === 0 || words.every((word) => !otherWords.has(word));
}

/** Citation markers, list numbers and the lines code adds are not facts of the answer. */
function clean(text: string): string {
  return text
    .replace(/\[\d{1,2}\]/g, " ")
    .replace(/^\s*\d{1,2}[.)]\s+/gm, " ")
    .replace(/As of [^\n]*/g, " ")
    .replace(/You asked this before[^\n]*/g, " ");
}
