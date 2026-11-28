import type { DatabaseSync } from "node:sqlite";
import { WINDOWS, classifyVolatility } from "../core/freshness/volatility";
import { insertRecordedClaim } from "../core/freshness/store";
import { insertTurn } from "../core/ledger/recall";
import type { Clock } from "../core/time/clock";
import { fixedClock } from "../core/time/clock";
import { resolveTimePhrase } from "../core/time/resolve";
import { localDate, formatIso } from "../core/time/zone";
import { DEMO_SEEDED_ON, DEMO_TODAY_ISO, SAMPLE_PAST } from "../shared/samples";

export const DEMO_THREAD = "demo";

/** Replay fixtures only. Seeded claims do not point at these pages. */
export const DEMO_PAGES: Record<string, string> = {
  "https://www.hubspot.com/pricing":
    "<p>Starter is normally priced at $20/month per seat.</p><p>Sales Hub Professional: starts at $90 per seat per month with an annual commitment.</p>",
  "https://www.salesforce.com/pricing": "<p>The Salesforce Starter Suite costs $25 per user per month.</p>",
  "https://www.pipedrive.com/pricing":
    "<p>Pipedrive plans: Lite $14, Growth $29, Premium $49, Ultimate $79 per seat per month.</p>",
  "https://www.zoho.com/crm/pricing": "<p>The Zoho CRM Standard plan costs $14 per user per month.</p>",
  "https://www.close.com/pricing": "<p>The Close Startup plan costs $49 per user per month.</p>",
  "https://neon.tech/pricing": "<p>The Neon Launch plan costs $19 per month.</p>",
  "https://neon.tech/docs/postgres": "<p>The Neon Postgres plan costs $19 per month.</p>",
};

/**
 * Seeded CRM shortlist — same five tools sample prompt 1 rechecks.
 * Values only (no quote/URL/hash): seeded rows can never be confirmed_live.
 */
export const DEMO_CRM = [
  ["HubSpot", "Starter price", "Sales Hub Starter about $20/seat/month"],
  ["HubSpot", "Professional price", "Sales Hub Professional about $90/seat/month"],
  ["Salesforce", "Starter price", "Starter Suite about $25/user/month"],
  ["Pipedrive", "price", "Essential $14, Advanced $29, Professional $59 per seat/month"],
  ["Pipedrive", "Lite price", "Lite about $14/seat/month"],
  ["Zoho", "Standard price", "Standard about $14/user/month"],
  ["Close", "Startup price", "Startup about $49/user/month"],
] as const;

/** Fixed clock for seeding so phrase dates match asks on demo-today (Sat 28 Nov 2026). */
export function demoClock(): Clock {
  return fixedClock(DEMO_TODAY_ISO);
}

/**
 * Writes the three sample conversations onto the dates those phrases resolve to
 * when "today" is DEMO_TODAY (Mon 23 Nov CRM · 3 Nov Neon · last Tue Postgres).
 * Pack prepared DEMO_SEEDED_ON (yesterday). Pass `refresh: true` to replace a stale demo thread.
 */
export function seedDemo(
  db: DatabaseSync,
  clock: Clock = demoClock(),
  timeZone: string,
  options: { refresh?: boolean } = {},
): boolean {
  const expected = expectedDemoDates(clock, timeZone);
  const existing = demoDates(db);
  if (!options.refresh && existing.length > 0) {
    if (sameDates(existing, expected)) return false;
    // Stale pack (seeded under another "today") — rewrite the demo thread only.
  }
  clearDemoThread(db);

  const monday = mustWindow("On Monday we shortlisted 5 CRM tools", clock, timeZone);
  const november = mustWindow("3 November", clock, timeZone);
  const tuesday = mustWindow("Last Tuesday", clock, timeZone);

  // Prefer the nearer Tuesday candidate (matches topic recall for sample 3).
  const tuesdayDate = tuesday.startDate;

  const mondayAt = atLocalMorning(monday.startDate, timeZone, 11, 0);
  const userMonday = insertTurn(db, {
    threadId: DEMO_THREAD,
    role: "user",
    text: SAMPLE_PAST.monday,
    at: mondayAt,
    timeZone,
    intent: "fresh",
    seeded: true,
  });
  const assistantMonday = insertTurn(db, {
    threadId: DEMO_THREAD,
    role: "assistant",
    text: `Demo history (seeded ${formatSeededOn()}). Shortlisted HubSpot, Salesforce, Pipedrive, Zoho, and Close with starter prices for a 20-person sales team.`,
    at: new Date(mondayAt.getTime() + 1000),
    timeZone,
    intent: "fresh",
    seeded: true,
  });
  void userMonday;
  for (const [entity, attribute, value] of DEMO_CRM) {
    record(db, assistantMonday, entity, attribute, value, mondayAt);
  }

  const novAt = atLocalMorning(november.startDate, timeZone, 11, 0);
  insertTurn(db, {
    threadId: DEMO_THREAD,
    role: "user",
    text: SAMPLE_PAST.november,
    at: novAt,
    timeZone,
    intent: "fresh",
    seeded: true,
  });
  const novAnswer = insertTurn(db, {
    threadId: DEMO_THREAD,
    role: "assistant",
    text: `Demo history (seeded ${formatSeededOn()}). The Neon Launch plan costs $19 per month.`,
    at: new Date(novAt.getTime() + 1000),
    timeZone,
    intent: "fresh",
    seeded: true,
  });
  record(db, novAnswer, "Neon", "price", "$19", novAt);

  const tueAt = atLocalMorning(tuesdayDate, timeZone, 11, 0);
  insertTurn(db, {
    threadId: DEMO_THREAD,
    role: "user",
    text: SAMPLE_PAST.tuesday,
    at: tueAt,
    timeZone,
    intent: "fresh",
    seeded: true,
  });
  const tueAnswer = insertTurn(db, {
    threadId: DEMO_THREAD,
    role: "assistant",
    text: `Demo history (seeded ${formatSeededOn()}). The Neon Postgres plan costs $19 per month.`,
    at: new Date(tueAt.getTime() + 1000),
    timeZone,
    intent: "fresh",
    seeded: true,
  });
  record(db, tueAnswer, "Neon", "price", "$19", tueAt);
  return true;
}

/** Dates the three sample phrases resolve to under `clock` (for refresh checks). */
export function expectedDemoDates(clock: Clock, timeZone: string): string[] {
  return [
    mustWindow("On Monday we shortlisted 5 CRM tools", clock, timeZone).startDate,
    mustWindow("3 November", clock, timeZone).startDate,
    mustWindow("Last Tuesday", clock, timeZone).startDate,
  ];
}

export function clearDemoThread(db: DatabaseSync): void {
  db.prepare(
    `DELETE FROM probes WHERE claim_id IN (
       SELECT claims.id FROM claims
       JOIN turns ON turns.id = claims.turn_id
       WHERE turns.thread_id = ? OR turns.seeded = 1
     )`,
  ).run(DEMO_THREAD);
  db.prepare(
    `DELETE FROM claims WHERE turn_id IN (
       SELECT id FROM turns WHERE thread_id = ? OR seeded = 1
     )`,
  ).run(DEMO_THREAD);
  db.prepare(`DELETE FROM turns WHERE thread_id = ? OR seeded = 1`).run(DEMO_THREAD);
}

function demoDates(db: DatabaseSync): string[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT local_date AS d FROM turns
       WHERE thread_id = ? AND seeded = 1 AND role = 'user'
       ORDER BY local_date ASC`,
    )
    .all(DEMO_THREAD) as Array<{ d: string }>;
  return rows.map((row) => row.d);
}

function sameDates(have: string[], want: string[]): boolean {
  if (have.length !== want.length) return false;
  const a = [...have].sort();
  const b = [...want].sort();
  return a.every((date, index) => date === b[index]);
}

function formatSeededOn(): string {
  const [year, month, day] = DEMO_SEEDED_ON.split("-").map(Number);
  const utc = new Date(Date.UTC(year ?? 2026, (month ?? 11) - 1, day ?? 27, 12));
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(utc);
}

function record(
  db: DatabaseSync,
  turnId: number,
  entity: string,
  attribute: string,
  value: string,
  observedAt: Date,
): void {
  const classified = classifyVolatility({ entity, attribute });
  insertRecordedClaim(db, {
    turnId,
    entity,
    attribute,
    value,
    quote: null,
    sourceUrl: null,
    sourceDomain: null,
    firstParty: false,
    observedAt,
    volatility: classified.volatility,
    trustS: WINDOWS[classified.volatility].trustS,
    shelfS: WINDOWS[classified.volatility].shelfS,
    evidenceHash: null,
    evidenceNorm: null,
  });
}

function mustWindow(phrase: string, clock: Clock, timeZone: string) {
  const window = resolveTimePhrase(phrase, clock, timeZone)[0];
  if (!window) throw new Error(`Seed phrase did not resolve: ${phrase}`);
  return window;
}

/** Local calendar morning on `isoDate` (competitor-style 11:00). */
export function atLocalMorning(isoDate: string, timeZone: string, hour: number, minute: number): Date {
  const [year, month, day] = isoDate.split("-").map(Number);
  let time = Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  for (let step = 0; step < 96; step += 1) {
    const instant = new Date(time);
    if (formatIso(localDate(instant, timeZone)) === isoDate) {
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts(instant);
      const h = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
      const m = Number(parts.find((part) => part.type === "minute")?.value ?? 0);
      if (h === hour && m === minute) return instant;
    }
    time += 15 * 60 * 1000;
  }
  return instantOn(isoDate, timeZone);
}

export function instantOn(isoDate: string, timeZone: string): Date {
  const [year, month, day] = isoDate.split("-").map(Number);
  let time = Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  for (let step = 0; step < 64; step += 1) {
    const instant = new Date(time);
    if (formatIso(localDate(instant, timeZone)) === isoDate) return instant;
    time += 30 * 60 * 1000;
  }
  return new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1, 12));
}
