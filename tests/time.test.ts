import { describe, expect, it } from "vitest";
import { fixedClock } from "../src/core/time/clock";
import { calendarReply, isPureCalendarAsk, resolveTimePhrase, type TimeWindow } from "../src/core/time/resolve";

/** Friday 27 Nov 2026, noon UTC. The same calendar day in Asia/Kolkata. */
const FRIDAY = "2026-11-27T12:00:00.000Z";

/**
 * Sunday 22 Nov 2026 20:30 UTC is Monday 23 Nov 2026 02:00 in Asia/Kolkata.
 * Weekday phrases must follow that local date, not the server zone.
 */
const WEEK_BOUNDARY = "2026-11-22T20:30:00.000Z";

const BARE_WEEKDAY_ON_FRIDAY: Record<string, string> = {
  Monday: "2026-11-23",
  Tuesday: "2026-11-24",
  Wednesday: "2026-11-25",
  Thursday: "2026-11-26",
  Friday: "2026-11-27",
  Saturday: "2026-11-21",
  Sunday: "2026-11-22",
};

const LAST_WEEKDAY_ON_FRIDAY: Record<string, [string, string]> = {
  Monday: ["2026-11-23", "2026-11-16"],
  Tuesday: ["2026-11-24", "2026-11-17"],
  Wednesday: ["2026-11-25", "2026-11-18"],
  Thursday: ["2026-11-26", "2026-11-19"],
  Friday: ["2026-11-20", "2026-11-13"],
  Saturday: ["2026-11-21", "2026-11-14"],
  Sunday: ["2026-11-22", "2026-11-15"],
};

function windows(text: string, instant: string, timeZone: string): TimeWindow[] {
  return resolveTimePhrase(text, fixedClock(instant), timeZone);
}

describe("fixed clock", () => {
  it("returns the same instant and ignores mutation of a previous result", () => {
    const clock = fixedClock(FRIDAY);
    const first = clock.now();
    first.setUTCFullYear(1999);
    expect(clock.now().toISOString()).toBe(FRIDAY);
  });
});

describe("resolveTimePhrase weekdays", () => {
  const clock = fixedClock(FRIDAY);

  it.each(Object.entries(BARE_WEEKDAY_ON_FRIDAY))(
    "reads bare %s as %s and never a future day",
    (weekday, iso) => {
      const found = resolveTimePhrase(`What about ${weekday}?`, clock, "UTC");
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({
        phrase: weekday,
        startDate: iso,
        endDate: iso,
        reading: `Reading '${weekday}' as ${readingDate(iso)}`,
      });
    },
  );

  it.each(Object.entries(BARE_WEEKDAY_ON_FRIDAY))(
    "reads this %s as the same non-future day",
    (weekday, iso) => {
      const phrase = `this ${weekday}`;
      const found = resolveTimePhrase(phrase, clock, "Asia/Kolkata");
      expect(found).toEqual([
        {
          phrase,
          startDate: iso,
          endDate: iso,
          reading: `Reading '${phrase}' as ${readingDate(iso)}`,
        },
      ]);
    },
  );

  it.each(Object.entries(LAST_WEEKDAY_ON_FRIDAY))(
    "reads last %s as this week's past day and the week before",
    (weekday, [recent, previous]) => {
      const phrase = `last ${weekday}`;
      const found = resolveTimePhrase(`I asked ${phrase}`, clock, "UTC");
      expect(found.map((window) => window.startDate)).toEqual([recent, previous]);
      expect(found.every((window) => window.phrase === phrase && window.startDate === window.endDate)).toBe(
        true,
      );
    },
  );

  it("states the reading for a bare Monday inside a sentence", () => {
    const found = windows("On Monday we shortlisted 5 CRM tools", FRIDAY, "Asia/Kolkata");
    expect(found).toEqual([
      {
        phrase: "Monday",
        startDate: "2026-11-23",
        endDate: "2026-11-23",
        reading: "Reading 'Monday' as Mon 23 Nov 2026",
      },
    ]);
  });
});

describe("resolveTimePhrase this Monday", () => {
  it("uses today when today is Monday", () => {
    const found = windows("this Monday", "2026-11-23T12:00:00.000Z", "UTC");
    expect(found[0]?.startDate).toBe("2026-11-23");
  });

  it("uses the previous Monday when this week's Monday is still ahead", () => {
    const found = windows("this Monday", "2026-11-22T12:00:00.000Z", "UTC");
    expect(found).toEqual([
      {
        phrase: "this Monday",
        startDate: "2026-11-16",
        endDate: "2026-11-16",
        reading: "Reading 'this Monday' as Mon 16 Nov 2026",
      },
    ]);
  });
});

describe("resolveTimePhrase calendar dates", () => {
  it("reads 3 November as the most recent past occurrence", () => {
    expect(windows("3 November", FRIDAY, "UTC")[0]).toMatchObject({
      phrase: "3 November",
      startDate: "2026-11-03",
      endDate: "2026-11-03",
      reading: "Reading '3 November' as Tue 3 Nov 2026",
    });
  });

  it("reads November 3 the same way", () => {
    expect(windows("November 3", FRIDAY, "Asia/Kolkata")[0]?.startDate).toBe("2026-11-03");
  });

  it("keeps today when the month-day is today", () => {
    expect(windows("3 November", "2026-11-03T12:00:00.000Z", "UTC")[0]?.startDate).toBe("2026-11-03");
  });

  it("steps back a year when this year's date is still in the future", () => {
    expect(windows("3 November", "2026-11-02T12:00:00.000Z", "UTC")).toEqual([
      {
        phrase: "3 November",
        startDate: "2025-11-03",
        endDate: "2025-11-03",
        reading: "Reading '3 November' as Mon 3 Nov 2025",
      },
    ]);
  });

  it("keeps an explicit year even when that day is in the future", () => {
    expect(windows("3 November 2027", FRIDAY, "UTC")[0]?.startDate).toBe("2027-11-03");
  });
});

describe("resolveTimePhrase relative days", () => {
  it("reads yesterday, last week, and N days ago", () => {
    expect(windows("yesterday", FRIDAY, "UTC")[0]).toMatchObject({
      startDate: "2026-11-26",
      endDate: "2026-11-26",
      reading: "Reading 'yesterday' as Thu 26 Nov 2026",
    });
    expect(windows("5 days ago", FRIDAY, "UTC")[0]?.startDate).toBe("2026-11-22");
    expect(windows("last week", FRIDAY, "UTC")).toEqual([
      {
        phrase: "last week",
        startDate: "2026-11-16",
        endDate: "2026-11-22",
        reading: "Reading 'last week' as Mon 16 Nov 2026–Sun 22 Nov 2026",
      },
    ]);
  });

  it("returns no windows when the message has no time phrase", () => {
    expect(windows("what is a primary key?", FRIDAY, "UTC")).toEqual([]);
  });
});

describe("pure calendar asks", () => {
  it("detects date-only questions and rejects factual ones that mention a day", () => {
    expect(isPureCalendarAsk("Which date does yesterday refer to?", ["yesterday"])).toBe(true);
    expect(isPureCalendarAsk("What was the date yesterday?", ["yesterday"])).toBe(true);
    expect(isPureCalendarAsk("What day is today?", ["today"])).toBe(true);
    expect(isPureCalendarAsk("Who won the match yesterday?", ["yesterday"])).toBe(false);
    expect(isPureCalendarAsk("Neon pricing yesterday", ["yesterday"])).toBe(false);
    expect(isPureCalendarAsk("What is a primary key?", [])).toBe(false);
  });

  it("answers from resolved windows and today's clock", () => {
    const resolved = windows("yesterday", FRIDAY, "UTC");
    expect(calendarReply(resolved, fixedClock(FRIDAY).now(), "UTC")).toBe(
      "'yesterday' is Thu 26 Nov 2026. Today is Fri 27 Nov 2026.",
    );
  });
});

describe("resolveTimePhrase timezone boundary", () => {
  it("reads yesterday in the user's zone", () => {
    expect(windows("yesterday", WEEK_BOUNDARY, "UTC")[0]?.startDate).toBe("2026-11-21");
    expect(windows("yesterday", WEEK_BOUNDARY, "Asia/Kolkata")[0]?.startDate).toBe("2026-11-22");
  });

  it("reads Monday in the user's zone, never the server zone", () => {
    expect(windows("Monday", WEEK_BOUNDARY, "UTC")[0]?.startDate).toBe("2026-11-16");
    expect(windows("Monday", WEEK_BOUNDARY, "Asia/Kolkata")[0]).toMatchObject({
      startDate: "2026-11-23",
      reading: "Reading 'Monday' as Mon 23 Nov 2026",
    });
  });

  it("reads last week from the local week, not UTC", () => {
    expect(windows("last week", WEEK_BOUNDARY, "UTC")[0]).toMatchObject({
      startDate: "2026-11-09",
      endDate: "2026-11-15",
    });
    expect(windows("last week", WEEK_BOUNDARY, "Asia/Kolkata")[0]).toMatchObject({
      startDate: "2026-11-16",
      endDate: "2026-11-22",
    });
  });

  it("rejects a time zone the platform does not know", () => {
    expect(() => windows("Monday", FRIDAY, "Not/AZone")).toThrow(/time zone/i);
  });
});

function readingDate(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][
    new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay()
  ];
  const monthName = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][
    month! - 1
  ];
  return `${weekday} ${day} ${monthName} ${year}`;
}
