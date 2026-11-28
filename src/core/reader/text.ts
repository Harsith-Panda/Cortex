import { estimateTokens } from "../../llm/budgets";

export type Sentence = {
  id: string;
  text: string;
  start: number;
  end: number;
};

const EVIDENCE_TOKEN_CAP = 1_200;

/** Drop script and style, then tags. The reader only sees this text. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function splitSentences(text: string): Sentence[] {
  const sentences: Sentence[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (!isBoundary(text, i)) continue;
    const end = text[i] === "\n" ? i : i + 1;
    pushSentence(text, start, end, sentences);
    let next = end;
    while (next < text.length && /\s/.test(text[next] ?? "")) next += 1;
    start = next;
    i = next - 1;
  }
  if (start < text.length) pushSentence(text, start, text.length, sentences);
  return sentences;
}

/** Keep a prefix of the page that fits the reader token budget. */
export function evidenceSentences(text: string, maxTokens = EVIDENCE_TOKEN_CAP): Sentence[] {
  const kept: Sentence[] = [];
  let tokens = 0;
  for (const sentence of splitSentences(text)) {
    const next = estimateTokens(sentence.text);
    if (kept.length > 0 && tokens + next > maxTokens) break;
    kept.push(sentence);
    tokens += next;
  }
  return kept;
}

export function stripMarkup(text: string): string {
  return decodeEntities(text.replace(/<[^>]*>/g, ""))
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Makes containment checks ignore currency signs, thousands separators, and spacing.
 * "$1,000" and "1000" both become "1000".
 */
export function normalizeForContainment(text: string): string {
  return stripMarkup(text)
    .replace(/[$€£₹¥]/g, "")
    .replace(/(?<=\d),(?=\d{3}(?!\d))/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function pushSentence(text: string, start: number, end: number, out: Sentence[]): void {
  let from = start;
  let to = end;
  while (from < to && /\s/.test(text[from] ?? "")) from += 1;
  while (to > from && /\s/.test(text[to - 1] ?? "")) to -= 1;
  const slice = text.slice(from, to);
  if (slice.length === 0) return;
  out.push({ id: `s${out.length + 1}`, text: slice, start: from, end: to });
}

function isBoundary(text: string, index: number): boolean {
  const ch = text[index];
  if (ch === "\n" && text[index + 1] === "\n") return true;
  if (ch !== "." && ch !== "!" && ch !== "?") return false;
  if (ch === "." && isDecimalDot(text, index)) return false;
  const next = text[index + 1];
  return next == null || /\s/.test(next);
}

function isDecimalDot(text: string, index: number): boolean {
  return /\d/.test(text[index - 1] ?? "") && /\d/.test(text[index + 1] ?? "");
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d{1,6});/g, (whole, code: string) => safeChar(Number(code), whole))
    .replace(/&#x([0-9a-f]{1,6});/gi, (whole, code: string) => safeChar(parseInt(code, 16), whole))
    .replace(/&(?:rsquo|lsquo);/g, "'")
    .replace(/&(?:rdquo|ldquo);/g, '"')
    .replace(/&(?:ndash|mdash);/g, "-")
    .replace(/&hellip;/g, "...")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function safeChar(code: number, fallback: string): string {
  if (!Number.isFinite(code) || code < 32 || code > 0x10ffff) return fallback;
  try {
    return String.fromCodePoint(code);
  } catch {
    return fallback;
  }
}
