export type LocalDate = {
  year: number;
  month: number;
  day: number;
};

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** Calendar date in an IANA zone. Uses Intl so the server's own zone cannot leak in. */
export function localDate(instant: Date, timeZone: string): LocalDate {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    throw new Error(`Unknown time zone: ${timeZone}`);
  }
  const parts = formatter.formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value;
  const year = Number(read("year"));
  const month = Number(read("month"));
  const day = Number(read("day"));
  if (!year || !month || !day) {
    throw new Error(`Unknown time zone: ${timeZone}`);
  }
  return { year, month, day };
}

export function formatIso(date: LocalDate): string {
  const month = String(date.month).padStart(2, "0");
  const day = String(date.day).padStart(2, "0");
  return `${date.year}-${month}-${day}`;
}

/** `Mon 23 Nov 2026`. Code inserts this; the model never computes it. */
export function formatReadingDate(date: LocalDate): string {
  const utc = new Date(Date.UTC(date.year, date.month - 1, date.day));
  const weekday = WEEKDAYS[utc.getUTCDay()] ?? "Sun";
  const month = MONTHS[date.month - 1] ?? "Jan";
  return `${weekday} ${date.day} ${month} ${date.year}`;
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const utc = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: utc.getUTCFullYear(), month: utc.getUTCMonth() + 1, day: utc.getUTCDate() };
}

/** Negative when `a` is before `b`. */
export function compareDates(a: LocalDate, b: LocalDate): number {
  return a.year - b.year || a.month - b.month || a.day - b.day;
}

/** 0 = Sunday … 6 = Saturday, from the calendar date, not from the server clock. */
export function weekdayIndex(date: LocalDate): number {
  return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
}
