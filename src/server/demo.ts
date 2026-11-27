import type { DatabaseSync } from "node:sqlite";
import { locateEvidence } from "../core/freshness/region";
import { isFirstParty } from "../core/freshness/party";
import { WINDOWS, classifyVolatility } from "../core/freshness/volatility";
import { insertRecordedClaim } from "../core/freshness/store";
import { turnCount } from "../core/ledger/list";
import { insertTurn } from "../core/ledger/recall";
import type { Clock } from "../core/time/clock";
import { resolveTimePhrase } from "../core/time/resolve";
import { localDate, formatIso } from "../core/time/zone";

export const DEMO_THREAD = "demo";

export const DEMO_PAGES: Record<string, string> = {
  "https://www.hubspot.com/pricing": "<p>The HubSpot Starter plan costs $20 per month.</p>",
  "https://www.salesforce.com/pricing": "<p>The Salesforce Starter plan costs $25 per month.</p>",
  "https://www.pipedrive.com/pricing": "<p>The Pipedrive Essential plan costs $14 per month.</p>",
  "https://www.zoho.com/crm/pricing": "<p>The Zoho CRM Standard plan costs $14 per month.</p>",
  "https://www.close.com/pricing": "<p>The Close Startup plan costs $49 per month.</p>",
  "https://neon.tech/pricing": "<p>The Neon Launch plan costs $19 per month.</p>",
  "https://neon.tech/docs/postgres": "<p>The Neon Postgres plan costs $19 per month.</p>",
};

const TOOLS = [
  ["HubSpot", "https://www.hubspot.com/pricing", "The HubSpot Starter plan costs $20 per month.", "$20"],
  ["Salesforce", "https://www.salesforce.com/pricing", "The Salesforce Starter plan costs $25 per month.", "$25"],
  ["Pipedrive", "https://www.pipedrive.com/pricing", "The Pipedrive Essential plan costs $14 per month.", "$14"],
  ["Zoho", "https://www.zoho.com/crm/pricing", "The Zoho CRM Standard plan costs $14 per month.", "$14"],
  ["Close", "https://www.close.com/pricing", "The Close Startup plan costs $49 per month.", "$49"],
] as const;

/** Writes the three sample conversations onto the dates those phrases resolve to. */
export function seedDemo(db: DatabaseSync, clock: Clock, timeZone: string): boolean {
  if (turnCount(db) > 0) return false;
  const monday = mustWindow("On Monday we shortlisted 5 CRM tools", clock, timeZone);
  const november = mustWindow("3 November", clock, timeZone);
  const tuesday = mustWindow("Last Tuesday", clock, timeZone);

  const mondayAt = instantOn(monday.startDate, timeZone);
  const userMonday = insertTurn(db, {
    threadId: DEMO_THREAD,
    role: "user",
    text: "We shortlisted HubSpot, Salesforce, Pipedrive, Zoho, and Close for a 20-person sales team.",
    at: mondayAt,
    timeZone,
    intent: "fresh",
    seeded: true,
  });
  const assistantMonday = insertTurn(db, {
    threadId: DEMO_THREAD,
    role: "assistant",
    text: "Demo history. I recorded a starter price for each shortlisted CRM.",
    at: new Date(mondayAt.getTime() + 1000),
    timeZone,
    intent: "fresh",
    seeded: true,
  });
  void userMonday;
  for (const [entity, url, quote, value] of TOOLS) {
    record(db, assistantMonday, entity, "price", value, quote, url, mondayAt);
  }

  const novAt = instantOn(november.startDate, timeZone);
  insertTurn(db, {
    threadId: DEMO_THREAD,
    role: "user",
    text: "What does the Neon Launch plan cost?",
    at: novAt,
    timeZone,
    intent: "fresh",
    seeded: true,
  });
  const novAnswer = insertTurn(db, {
    threadId: DEMO_THREAD,
    role: "assistant",
    text: "Demo history. The Neon Launch plan costs $19 per month.",
    at: new Date(novAt.getTime() + 1000),
    timeZone,
    intent: "fresh",
    seeded: true,
  });
  record(db, novAnswer, "Neon", "price", "$19", "The Neon Launch plan costs $19 per month.", "https://neon.tech/pricing", novAt);

  const tueAt = instantOn(tuesday.startDate, timeZone);
  insertTurn(db, {
    threadId: DEMO_THREAD,
    role: "user",
    text: "What does Postgres hosting on Neon cost?",
    at: tueAt,
    timeZone,
    intent: "fresh",
    seeded: true,
  });
  const tueAnswer = insertTurn(db, {
    threadId: DEMO_THREAD,
    role: "assistant",
    text: "Demo history. The Neon Postgres plan costs $19 per month.",
    at: new Date(tueAt.getTime() + 1000),
    timeZone,
    intent: "fresh",
    seeded: true,
  });
  record(
    db,
    tueAnswer,
    "Neon",
    "price",
    "$19",
    "The Neon Postgres plan costs $19 per month.",
    "https://neon.tech/docs/postgres",
    tueAt,
  );
  return true;
}

function record(
  db: DatabaseSync,
  turnId: number,
  entity: string,
  attribute: string,
  value: string,
  quote: string,
  url: string,
  observedAt: Date,
): void {
  const page = DEMO_PAGES[url] ?? "";
  const located = locateEvidence(page, quote);
  const classified = classifyVolatility({ entity, attribute, quote });
  const domain = new URL(url).hostname;
  insertRecordedClaim(db, {
    turnId,
    entity,
    attribute,
    value,
    quote,
    sourceUrl: url,
    sourceDomain: domain,
    firstParty: isFirstParty(entity, url),
    observedAt,
    volatility: classified.volatility,
    trustS: WINDOWS[classified.volatility].trustS,
    shelfS: WINDOWS[classified.volatility].shelfS,
    evidenceHash: located?.hash ?? "",
    evidenceNorm: located?.region ?? quote,
  });
}

function mustWindow(phrase: string, clock: Clock, timeZone: string) {
  const window = resolveTimePhrase(phrase, clock, timeZone)[0];
  if (!window) throw new Error(`Seed phrase did not resolve: ${phrase}`);
  return window;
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
