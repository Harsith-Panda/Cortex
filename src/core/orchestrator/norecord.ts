import type { ListedTurn } from "../ledger/list";
import type { TimeWindow } from "../time/resolve";
import { formatReadingDate } from "../time/zone";

export type RecordMiss = {
  /** `Mon 24 Nov`. Empty when the question had no date. */
  for: string;
  /** `23-25 Nov`, or one day when the window is a single date. */
  looked: string;
  /** Nearest stored day, or empty. */
  nearest: string;
};

/** The dates the UI prints for a miss. The model does not format them. */
export function describeMiss(windows: TimeWindow[], nearest: ListedTurn[]): RecordMiss {
  const days = windows.flatMap((window) => [window.startDate, window.endDate]).filter((day) => day.length > 0).sort();
  const start = days[0] ?? "";
  const end = days[days.length - 1] ?? "";
  return {
    for: windows[0] ? shortDay(windows[0].startDate) : "",
    looked: start.length === 0 ? "" : start === end ? shortDay(start) : range(start, end),
    nearest: nearest[0] ? shortDay(nearest[0].localDate) : "",
  };
}

function shortDay(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  if (!year || !month || !day) return iso;
  return formatReadingDate({ year, month, day }).replace(/ \d{4}$/, "");
}

function range(start: string, end: string): string {
  const left = shortDay(start).split(" ");
  const right = shortDay(end).split(" ");
  if (left.length === 3 && right.length === 3 && left[2] === right[2]) return `${left[1]}-${right[1]} ${left[2]}`;
  return `${shortDay(start)}–${shortDay(end)}`;
}
