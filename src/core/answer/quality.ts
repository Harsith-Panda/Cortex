import { coverage } from "../ledger/recall";

/** A passage must contain at least half of the question's subject words to be worth remembering. */
export const MIN_COVERAGE = 0.5;

/**
 * The speaker said it could not answer ("the excerpts do not mention…"). Such a turn is kept as a
 * question but never saved as facts, so memory does not fill with the passages that did not help.
 */
const REFUSAL = /\b(?:do(?:es)?\s+not|don'?t|doesn'?t|cannot|can'?t|can\s+not|unable\s+to|could\s+not|couldn'?t)\b[^.\n]{0,70}\b(?:contain|mention|include|say|state|provide|determine|answer|find|specify|tell)\b|\bno\s+(?:mention|information|reference|record|data|relevant)\b|\bnot\s+enough\s+information\b/i;

export function looksUnanswered(text: string): boolean {
  return REFUSAL.test((text.split("\n\n")[0] ?? text).replace(/[’‘]/g, "'"));
}

/** Passages that are about the question. Only these may become stored facts. */
export function onTopic<T extends { text: string }>(question: string, passages: T[]): T[] {
  const years = question.match(/\b(?:1[6-9]\d{2}|20\d{2})\b/g) ?? [];
  return passages.filter((passage) => {
    if (coverage(question, passage.text) >= MIN_COVERAGE) return true;
    // Compare-across-years questions often share only the years with a passage; still on topic.
    return years.length >= 2 && years.filter((year) => passage.text.includes(year)).length >= 2;
  });
}
