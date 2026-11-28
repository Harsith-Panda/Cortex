/** Fold case and strip hyphens/spaces/punctuation so "spiderman" matches "Spider-Man". */
export function fold(text: string): string {
  return text.toLowerCase().replace(/[''']/g, "").replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Tokens plus folded forms for matching. */
export function matchForms(term: string): string[] {
  const raw = term.toLowerCase();
  const forms = new Set<string>([raw, fold(term)]);
  // spider-man / spider man → also try joined
  if (raw.includes("-") || raw.includes(" ")) forms.add(fold(raw));
  return [...forms].filter((form) => form.length >= 2);
}

/** True when any form of the term appears in the haystack (raw or folded). */
export function termIn(haystack: string, term: string): boolean {
  const lower = haystack.toLowerCase();
  const foldedHay = fold(haystack);
  return matchForms(term).some((form) => lower.includes(form) || foldedHay.includes(form));
}
