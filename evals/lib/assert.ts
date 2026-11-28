import type { Check } from "./types";

export function check(name: string, ok: boolean, detail?: string): Check {
  return { name, ok, detail: ok ? undefined : detail };
}

export function expectEqual<T>(name: string, actual: T, expected: T): Check {
  const ok = Object.is(actual, expected) || JSON.stringify(actual) === JSON.stringify(expected);
  return check(name, ok, ok ? undefined : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

export function expectIncludes(name: string, haystack: string, needle: string): Check {
  const ok = haystack.toLowerCase().includes(needle.toLowerCase());
  return check(name, ok, ok ? undefined : `missing ${JSON.stringify(needle)} in ${JSON.stringify(haystack.slice(0, 200))}`);
}

export function expectNotIncludes(name: string, haystack: string, needle: string): Check {
  const ok = !haystack.toLowerCase().includes(needle.toLowerCase());
  return check(name, ok, ok ? undefined : `found forbidden ${JSON.stringify(needle)}`);
}

export function expectMatch(name: string, haystack: string, pattern: RegExp): Check {
  const ok = pattern.test(haystack);
  return check(name, ok, ok ? undefined : `${pattern} did not match`);
}
