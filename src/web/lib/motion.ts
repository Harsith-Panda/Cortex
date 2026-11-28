/** Wall-clock budget for one answer. Motions overlap; the total is the longest, not the sum. */

export const ANSWER_BUDGET_MS = 1_200;
export const ROW_MS = 220;
export const STAGGER_MS = 40;
export const STAMP_MS = 180;
export const STRIKE_MS = 220;
export const SLIDE_MS = 160;
export const SHELF_MS = 300;
export const REINK_MS = 400;
export const REDACT_MS = 250;
export const MARKER_MS = 350;
export const WORD_MS = 25;
export const WORD_FADE_MS = 80;
export const SERVE_MS = 200;
export const THEME_MS = 350;

export type MotionInput = {
  rows: number;
  changed: boolean;
  words: number;
  redaction: boolean;
  reink: boolean;
  reduced: boolean;
};

/** How long the ledger keeps moving. Stagger shrinks so this stays inside the budget. */
export function ledgerEndMs(rows: number, changed: boolean): { staggerMs: number; endMs: number } {
  if (rows <= 0) return { staggerMs: 0, endMs: 0 };
  const base = changed ? STRIKE_MS + SLIDE_MS : Math.max(ROW_MS, SHELF_MS);
  const room = Math.max(0, ANSWER_BUDGET_MS - base);
  const staggerMs = rows === 1 ? 0 : Math.min(STAGGER_MS, Math.floor(room / (rows - 1)));
  return { staggerMs, endMs: (rows - 1) * staggerMs + base };
}

/** Word fade. 25ms apart, never longer than the answer budget. */
export function narrativeTiming(words: number): { stepMs: number; fadeMs: number; totalMs: number } {
  if (words <= 1) return { stepMs: 0, fadeMs: 0, totalMs: 0 };
  const fadeMs = WORD_FADE_MS;
  const room = ANSWER_BUDGET_MS - fadeMs;
  const stepMs = Math.min(WORD_MS, Math.floor(room / (words - 1)));
  return { stepMs, fadeMs, totalMs: (words - 1) * stepMs + fadeMs };
}

/**
 * Longest motion that plays when an answer arrives.
 * The stamp (180ms) sits inside the row. Re-ink, redaction and the narrative run alongside the ledger.
 * A peek's marker (350ms) and the serve (200ms) are gestures, not part of this total.
 */
export function answerMotionMs(input: MotionInput): number {
  if (input.reduced) return 0;
  const ledger = ledgerEndMs(input.rows, input.changed).endMs;
  const narrative = narrativeTiming(input.words).totalMs;
  const redact = input.redaction ? REDACT_MS : 0;
  const reink = input.reink ? REINK_MS : 0;
  return Math.min(ANSWER_BUDGET_MS, Math.max(ledger, narrative, redact, reink));
}

export function countWords(text: string): number {
  const words = text.trim().match(/\S+/g);
  return words ? words.length : 0;
}
