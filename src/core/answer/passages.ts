import { estimateTokens } from "../../llm/budgets";
import { topicTerms } from "../ledger/recall";
import { htmlToText, normalizeForContainment, splitSentences } from "../reader/text";
import type { SearchHit } from "../../search/rank";

/** `page` = we fetched the page this turn. `snippet` = the search engine's stored copy. */
export type SourceKind = "page" | "snippet";

export type Evidence = {
  hit: SearchHit;
  /** Readable text of the page when the fetch worked, else null. */
  pageText: string | null;
};

export type AnswerSource = {
  n: number;
  url: string;
  domain: string;
  title: string;
  kind: SourceKind;
};

export type Passage = {
  sourceN: number;
  text: string;
  kind: SourceKind;
  score: number;
};

export type Selected = {
  sources: AnswerSource[];
  passages: Passage[];
};

const MIN_CHARS = 24;
const MAX_CHARS = 380;
const PER_SOURCE = 3;
const MAX_PASSAGES = 10;
const TOKEN_CAP = 1_000;
/** Code, URLs, API samples and menus are not answers. */
const CODE_LIKE = /[{};=<>]|https?:\/\/|\bapi[_ ]?key\b|\b[a-z]+[A-Z][a-z]+[A-Z]/;
const BOILERPLATE = /\b(cookie|subscribe|sign in|log in|privacy policy|all rights reserved|enable javascript|advertisement|newsletter|click here|terms of use|skip to)\b/i;

/**
 * Picks the sentences that answer the question. No model is involved: every passage is an exact
 * sentence of the snippet or page, so quotes are verbatim by construction.
 */
export function selectPassages(question: string, evidence: Evidence[]): Selected {
  const terms = topicTerms(question);
  const latin = mostlyLatin(question);
  const sources: AnswerSource[] = evidence.map((item, index) => ({
    n: index + 1,
    url: item.hit.url,
    domain: item.hit.domain,
    title: item.hit.title,
    kind: item.pageText ? "page" : "snippet",
  }));

  const candidates: Passage[] = [];
  evidence.forEach((item, index) => {
    const sourceN = index + 1;
    const fromSnippet = sentencesOf(item.hit.snippet, latin);
    const fromPage = item.pageText ? sentencesOf(item.pageText, latin) : [];
    const seen = new Set<string>();
    for (const [list, kind] of [[fromPage, "page"], [fromSnippet, "snippet"]] as const) {
      for (const text of list) {
        const key = normalizeForContainment(text).slice(0, 80);
        if (seen.has(key)) continue;
        seen.add(key);
        const score = scoreSentence(text, terms, kind);
        if (score > 0) candidates.push({ sourceN, text, kind, score: Number((score + authority(item.hit.domain)).toFixed(3)) });
      }
    }
  });

  return { sources, passages: pick(candidates) };
}

const LOW_VALUE = ["tracxn.com", "tavily.com", "zoominfo.com", "crunchbase.com", "quora.com", "pinterest.com"];

/** Official and encyclopedic hosts first. Company-profile scrapers last. Small, so relevance still decides. */
export function authority(domain: string): number {
  if (/(^|\.)(gov|edu|mil)(\.[a-z]{2})?$/.test(domain) || /\.(gov|nic)\.[a-z]{2}$/.test(domain) || domain === "wikipedia.org" || domain.endsWith(".wikipedia.org")) return 0.2;
  if (LOW_VALUE.some((host) => domain === host || domain.endsWith(`.${host}`))) return -0.25;
  return 0;
}

function pick(candidates: Passage[]): Passage[] {
  const ranked = [...candidates].sort((a, b) => b.score - a.score);
  const chosen: Passage[] = [];
  const perSource = new Map<number, number>();
  let tokens = 0;
  const take = (passage: Passage): boolean => {
    if (chosen.length >= MAX_PASSAGES) return false;
    if ((perSource.get(passage.sourceN) ?? 0) >= PER_SOURCE) return false;
    const cost = estimateTokens(passage.text);
    if (tokens + cost > TOKEN_CAP) return false;
    if (chosen.some((other) => sameSentence(other.text, passage.text))) return false;
    chosen.push(passage);
    perSource.set(passage.sourceN, (perSource.get(passage.sourceN) ?? 0) + 1);
    tokens += cost;
    return true;
  };
  // Diversity first: the best passage of every source, then the next best overall.
  const bestPerSource = new Set<number>();
  for (const passage of ranked) {
    if (bestPerSource.has(passage.sourceN)) continue;
    if (take(passage)) bestPerSource.add(passage.sourceN);
  }
  for (const passage of ranked) take(passage);
  return chosen.sort((a, b) => a.sourceN - b.sourceN || b.score - a.score);
}

function sentencesOf(text: string, latinOnly: boolean): string[] {
  if (!text.trim()) return [];
  return splitSentences(htmlToText(text))
    .map((sentence) => sentence.text.replace(/\s+/g, " ").trim())
    .filter((sentence) => sentence.length >= MIN_CHARS && sentence.length <= MAX_CHARS)
    .filter((sentence) => sentence.split(" ").length >= 4)
    .filter((sentence) => !BOILERPLATE.test(sentence) && !CODE_LIKE.test(sentence))
    .filter((sentence) => !looksLikeMenu(sentence))
    // A Latin-script question is not answered with a Thai or Cyrillic sentence the user cannot check.
    .filter((sentence) => !latinOnly || mostlyLatin(sentence));
}

function mostlyLatin(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return true;
  const latin = letters.filter((letter) => /\p{Script=Latin}/u.test(letter)).length;
  return latin / letters.length >= 0.7;
}

/** Many Capitalised Words in a row with no verb-like glue is a nav bar or a company card. */
function looksLikeMenu(sentence: string): boolean {
  const words = sentence.split(" ");
  if (words.length < 10) return false;
  const capitalised = words.filter((word) => /^[A-Z&]/.test(word)).length;
  return capitalised / words.length > 0.5;
}

function scoreSentence(sentence: string, terms: string[], kind: SourceKind): number {
  const lower = sentence.toLowerCase();
  const matched = terms.filter((term) => lower.includes(term)).length;
  const coverage = terms.length === 0 ? 0.5 : matched / terms.length;
  // A page sentence with no topic word is navigation or filler. A snippet was already chosen by the search engine.
  if (kind === "page" && matched === 0) return 0;
  let score = coverage;
  // A FAQ heading ("Q: What is the latest CPU?") repeats the question without answering it.
  if (/\?\s*$/.test(sentence)) {
    if (kind === "page") return 0;
    score -= 0.5;
  }
  if (kind === "snippet") score += 0.25;
  if (/\d/.test(sentence)) score += 0.1;
  const letters = (sentence.match(/\p{L}/gu) ?? []).length;
  if (letters / sentence.length < 0.6) score -= 0.3;
  return score > 0 ? Number(score.toFixed(3)) : 0;
}

function sameSentence(a: string, b: string): boolean {
  const left = normalizeForContainment(a);
  const right = normalizeForContainment(b);
  return left === right || left.includes(right) || right.includes(left);
}
