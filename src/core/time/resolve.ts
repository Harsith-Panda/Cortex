import { parse, type ParsedComponents } from "chrono-node";
import type { Clock } from "./clock";
import { addDays, compareDates, formatIso, formatReadingDate, localDate, weekdayIndex, type LocalDate } from "./zone";

export type TimeWindow = {
  phrase: string;
  /** Exact sentence code will show, e.g. Reading 'Monday' as Mon 23 Nov 2026. */
  reading: string;
  /** Inclusive local calendar date, YYYY-MM-DD, in the caller's time zone. */
  startDate: string;
  /** Inclusive local calendar date, YYYY-MM-DD. */
  endDate: string;
};

/** Words that only ask what a date phrase means — not a web subject. */
const CALENDAR_SCAFFOLD =
  /\b(?:which|what|when|date|day|does|did|do|is|was|were|the|a|an|of|on|to|for|refer|refers|referring|mean|means|meant|please|tell|me|about|exactly|precisely|again)\b/gi;

/**
 * True when every content word is a resolved date phrase (or calendar scaffolding).
 * "Which date does yesterday refer to?" → true. "Who won yesterday?" → false.
 */
export function isPureCalendarAsk(text: string, datePhrases: string[]): boolean {
  if (datePhrases.length === 0) return false;
  let rest = text;
  for (const phrase of [...datePhrases].sort((a, b) => b.length - a.length)) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    rest = rest.replace(new RegExp(escaped, "ig"), " ");
  }
  rest = rest.replace(CALENDAR_SCAFFOLD, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return rest.length === 0;
}

/** Code-owned reply for pure calendar asks. Never invents a date the windows did not resolve. */
export function calendarReply(windows: TimeWindow[], now: Date, timeZone: string): string {
  const today = formatReadingDate(localDate(now, timeZone));
  const lines = [...new Set(windows.map((window) => {
    const start = formatReadingDate(isoToLocal(window.startDate));
    if (window.startDate === window.endDate) return `'${window.phrase}' is ${start}.`;
    return `'${window.phrase}' is ${start}\u2013${formatReadingDate(isoToLocal(window.endDate))}.`;
  }))];
  return `${lines.join(" ")} Today is ${today}.`;
}

function isoToLocal(iso: string): LocalDate {
  const [year, month, day] = iso.split("-").map(Number);
  return { year: year!, month: month!, day: day! };
}

const WEEKDAY = "sunday|monday|tuesday|wednesday|thursday|friday|saturday";
const WEEKDAY_PHRASE = new RegExp(`^(?:(?:this|last|next)\\s+)?(?:${WEEKDAY})$`, "i");
const LAST_WEEKDAY = new RegExp(`^last\\s+(?:${WEEKDAY})$`, "i");

/**
 * chrono-node finds the phrase in the user's zone. These rules then decide the
 * window: "this Monday" cannot be in the future, a month-day with no year is the
 * latest past occurrence, and "last Tuesday" stays two candidates so memory can choose.
 */
export function resolveTimePhrase(text: string, clock: Clock, timeZone: string): TimeWindow[] {
  const today = localDate(clock.now(), timeZone);
  const found = parse(text, { instant: clock.now(), timezone: timeZone }, { forwardDate: false });
  const windows: TimeWindow[] = [];

  for (const result of found) {
    const phrase = result.text.replace(/^on\s+/i, "");
    if (phrase.length === 0) continue;

    if (/^last\s+week$/i.test(phrase)) {
      const start = previousWeekStart(today);
      windows.push(windowFor(phrase, start, addDays(start, 6)));
      continue;
    }

    const parsed = readDate(result.start);
    if (!parsed) continue;

    let day = parsed;
    if (WEEKDAY_PHRASE.test(phrase) && !/^next\b/i.test(phrase)) {
      day = notAfter(day, today);
    } else if (!result.start.isCertain("year") && compareDates(day, today) > 0) {
      day = { year: day.year - 1, month: day.month, day: day.day };
    }

    windows.push(windowFor(phrase, day, day));
    if (LAST_WEEKDAY.test(phrase)) {
      const previous = addDays(day, -7);
      windows.push(windowFor(phrase, previous, previous));
    }
  }

  return windows;
}

function readDate(components: ParsedComponents): LocalDate | null {
  const year = components.get("year");
  const month = components.get("month");
  const day = components.get("day");
  if (year == null || month == null || day == null) return null;
  return { year, month, day };
}

function notAfter(date: LocalDate, today: LocalDate): LocalDate {
  let cursor = date;
  while (compareDates(cursor, today) > 0) {
    cursor = addDays(cursor, -7);
  }
  return cursor;
}

/** Monday of the week before the week that contains `today`. Weeks start on Monday. */
function previousWeekStart(today: LocalDate): LocalDate {
  const sinceMonday = weekdayIndex(today) === 0 ? 6 : weekdayIndex(today) - 1;
  return addDays(today, -(sinceMonday + 7));
}

function windowFor(phrase: string, start: LocalDate, end: LocalDate): TimeWindow {
  const startLabel = formatReadingDate(start);
  const sameDay = formatIso(start) === formatIso(end);
  const reading = sameDay
    ? `Reading '${phrase}' as ${startLabel}`
    : `Reading '${phrase}' as ${startLabel}\u2013${formatReadingDate(end)}`;
  return {
    phrase,
    reading,
    startDate: formatIso(start),
    endDate: formatIso(end),
  };
}
