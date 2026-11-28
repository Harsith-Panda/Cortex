import type { Clock } from "../../core/time/clock";
import { resolveTimePhrase } from "../../core/time/resolve";
import { formatReadingDate, localDate } from "../../core/time/zone";

/** Live caption. The date half is the resolver, not a string written by hand. */
export function ledgerCaption(clock: Clock, timeZone: string): string {
  const now = clock.now();
  const today = formatReadingDate(localDate(now, timeZone)).replace(/ \d{4}$/, "");
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
  const zone = new Intl.DateTimeFormat("en-GB", { timeZone, timeZoneName: "short" })
    .formatToParts(now)
    .find((part) => part.type === "timeZoneName")?.value ?? timeZone;
  const monday = resolveTimePhrase("Monday", clock, timeZone)[0];
  const mondayDate = monday ? monday.reading.replace(/^Reading 'Monday' as /, "").replace(/ \d{4}\.?$/, "") : "";
  return `Today · ${today} · ${time} ${zone}. "Monday" means ${mondayDate}.`;
}
