import type { Passage } from "./passages";

const CITATION = /\[(\d{1,2})\]/g;
const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
const URL_PATTERN = /https?:\/\/\S+/i;
const LIST_MARKER = /^\s*\d{1,2}[.)]\s+/gm;

export type GuardResult = { ok: true } | { ok: false; reason: string };

export function citationsIn(text: string): number[] {
  const found = [...text.matchAll(CITATION)].map((match) => Number(match[1]));
  return [...new Set(found)];
}

export function numbersIn(text: string): string[] {
  return [...text.matchAll(NUMBER)]
    .map((match) => Number(match[0].replaceAll(",", "")))
    .filter((value) => Number.isFinite(value))
    .map(String);
}

/** The model proposes the wording. Code checks what must be exact: citations, numbers, links. */
export function checkAnswer(args: {
  text: string;
  passages: Passage[];
  sourceCount: number;
  userMessage: string;
  /** Today's date parts, so "as of 28 November 2026" is allowed. */
  today: string;
  /** Previous assistant reply, when the user is clarifying what was just said. */
  earlierAnswer?: string;
}): GuardResult {
  const text = args.text.trim();
  if (text.length === 0) return { ok: false, reason: "The answer was empty." };
  if (text.length > 3_000) return { ok: false, reason: "The answer was too long. Keep it under 180 words." };
  if (/!\[[^\]]*\]\(/.test(text)) return { ok: false, reason: "Do not include images." };

  const cited = citationsIn(text);
  if (args.passages.length > 0 && cited.length === 0) {
    return { ok: false, reason: "Cite the source number in square brackets, for example [1], after each statement." };
  }
  const bad = cited.find((n) => n < 1 || n > args.sourceCount);
  if (bad !== undefined) return { ok: false, reason: `[${bad}] is not a listed source.` };

  const known = new Set(args.passages.map((passage) => passage.sourceN));
  const unsupported = cited.find((n) => !known.has(n));
  if (unsupported !== undefined) return { ok: false, reason: `Source [${unsupported}] has no passage. Cite only sources that have passages.` };

  if (URL_PATTERN.test(text)) return { ok: false, reason: "Do not write links. The sources list is added for you." };

  const allowed = new Set(numbersIn([
    args.userMessage,
    args.today,
    args.earlierAnswer ?? "",
    ...args.passages.map((passage) => passage.text),
  ].join("\n")));
  const body = text.replace(CITATION, " ").replace(LIST_MARKER, " ");
  const invented = numbersIn(body).find((value) => !allowed.has(value));
  if (invented !== undefined) {
    return { ok: false, reason: `The number ${invented} is not in the passages. Do not compute or add numbers.` };
  }
  return { ok: true };
}
