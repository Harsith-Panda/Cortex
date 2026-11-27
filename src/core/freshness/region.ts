import { createHash } from "node:crypto";
import { htmlToText, normalizeForContainment, splitSentences } from "../reader/text";

export type EvidenceRegion = {
  region: string;
  quote: string;
  hash: string;
};

/** The stored quote, plus one sentence on either side. The hash ignores currency marks and spacing. */
export function locateEvidence(page: string, storedQuote: string): EvidenceRegion | null {
  const text = htmlToText(page);
  const sentences = splitSentences(text);
  const needle = normalizeForContainment(storedQuote);
  if (!needle) return null;
  const index = findSentence(sentences.map((sentence) => sentence.text), needle);
  if (index < 0) return null;
  const around = sentences.slice(Math.max(0, index - 1), index + 2);
  const region = around.map((sentence) => sentence.text).join(" ");
  const quote = sentences[index]?.text ?? "";
  return { region, quote, hash: hashEvidence(region) };
}

export function hashEvidence(region: string): string {
  return createHash("sha256").update(normalizeForContainment(region)).digest("hex");
}

export function looksJsOnly(page: string): boolean {
  if (!/<script\b/i.test(page)) return false;
  const text = htmlToText(page);
  return text.length === 0 || /javascript is required|enable javascript/i.test(text);
}

const STOPWORDS = new Set(["the", "and", "for", "per", "with", "from", "that", "this", "was", "are"]);

function findSentence(sentences: string[], needle: string): number {
  const exact = sentences.findIndex((sentence) => {
    const normalized = normalizeForContainment(sentence);
    return normalized.includes(needle) || needle.includes(normalized);
  });
  if (exact >= 0) return exact;
  const words = needle.split(" ").filter((word) => word.length > 3 && !STOPWORDS.has(word) && !/^\d+$/.test(word));
  if (words.length === 0) return -1;
  let best = -1;
  let bestScore = 0;
  sentences.forEach((sentence, index) => {
    const normalized = normalizeForContainment(sentence);
    const score = words.filter((word) => normalized.includes(word)).length;
    if (score > bestScore) {
      best = index;
      bestScore = score;
    }
  });
  return bestScore >= Math.min(3, words.length) ? best : -1;
}
