import { numbersIn } from "./guard";

export type Comparison =
  | { kind: "no_figures" }
  | { kind: "same_figures" }
  | { kind: "different_figures"; now: string[]; then: string[] };

/**
 * Compares the numbers in two answers. Code decides this, not the model.
 * It says what the answers contain, never that the world is unchanged.
 */
export function compareAnswers(earlier: string, now: string): Comparison {
  const before = new Set(numbersIn(clean(earlier)));
  const after = new Set(numbersIn(clean(now)));
  if (before.size === 0 || after.size === 0) return { kind: "no_figures" };
  const added = [...after].filter((value) => !before.has(value));
  const gone = [...before].filter((value) => !after.has(value));
  if (added.length === 0 && gone.length === 0) return { kind: "same_figures" };
  return { kind: "different_figures", now: added.slice(0, 4), then: gone.slice(0, 4) };
}

/** Citation markers, list numbers and the code-written "As of" stamp are not figures of the answer. */
function clean(text: string): string {
  return text
    .replace(/\[\d{1,2}\]/g, " ")
    .replace(/^\s*\d{1,2}[.)]\s+/gm, " ")
    .replace(/As of [^\n]*/g, " ");
}
