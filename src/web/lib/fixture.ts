import type { CortexEvent } from "../../shared/events";
import { applyEvent, emptyReply, type Reply } from "./stream";

/** A finished ledger turn, used to build the table before the live stream is attached. */
export const FIXTURE_EVENTS: CortexEvent[] = [
  { event: "status", text: "Checking 3 pages" },
  {
    event: "airlock",
    removed: ["acme-internal"],
    query: "supabase pro plan pricing",
    before: "supabase pro plan acme-internal pricing",
  },
  { event: "time_reading", phrase: "right now", reading: "Reading \"right now\" as Sat 28 Nov, 09:20." },
  { event: "intent", intent: "recheck", confidence: 0.9 },
  {
    event: "card",
    shape: "ledger",
    rows: [
      {
        id: "c1",
        entity: "Pro plan",
        attribute: "price",
        value: "$25/mo",
        priorValue: "$20/mo",
        quote: "The Pro plan starts at $25 per month.",
        sourceUrl: "https://supabase.com/pricing",
        zone: "amber",
        asOf: "09:20",
        verdict: "changed",
        seeded: false,
        kind: "figure",
        residualRisk: false,
        ageS: 86_400,
        trustS: 600,
        shelfS: 604_800,
        age: 86400 / 604800,
        verdictAt: "2026-11-28T03:50:00.000Z",
        hash: "a3f9",
        party: "first",
      },
      {
        id: "c2",
        entity: "Pro plan",
        attribute: "MAU",
        value: "100k",
        priorValue: null,
        quote: "Pro includes 100k monthly active users.",
        sourceUrl: "https://supabase.com/pricing",
        zone: "green",
        asOf: "09:20",
        verdict: "confirmed_live",
        seeded: false,
        kind: "figure",
        residualRisk: false,
        ageS: 120,
        trustS: 600,
        shelfS: 604_800,
        age: 120 / 604800,
        verdictAt: "2026-11-28T03:50:00.000Z",
        hash: "b71c",
        party: "first",
      },
      {
        id: "c3",
        entity: "Team plan",
        attribute: "price",
        value: "$599/mo",
        priorValue: null,
        quote: null,
        sourceUrl: null,
        zone: "red",
        asOf: "09:20",
        verdict: "unverifiable",
        seeded: true,
        kind: "figure",
        residualRisk: true,
        note: "Demo history: illustrative values",
        ageS: 700_000,
        trustS: 600,
        shelfS: 604_800,
        age: 1,
        verdictAt: null,
        hash: null,
        party: "memory",
      },
    ],
  },
  {
    event: "token",
    text: "Pro starts at $25/month. One price changed. Pro includes 100k MAU [2]. The Team plan could not be verified.",
  },
  {
    event: "sources",
    sources: [
      {
        id: "c2",
        n: 2,
        url: "https://supabase.com/pricing",
        domain: "supabase.com",
        seeded: false,
        kind: "page",
        cited: true,
        quote: "Pro includes 100k monthly active users.",
        hash: "b71c",
        party: "first",
        checkedAt: "2026-11-28T03:50:00.000Z",
      },
    ],
  },
  {
    event: "work_log",
    queries: ["supabase pro pricing"],
    resultsRead: 4,
    fetched: [{ url: "https://supabase.com/pricing" }],
    blocked: [],
    probes: [
      { entity: "Pro plan", verdict: "changed" },
      { entity: "Pro plan", verdict: "confirmed_live" },
    ],
    dropped: 0,
    cacheHits: 0,
  },
  { event: "done", text: "One price changed. Pro starts at $25/month.", shape: "ledger", checkedAt: "2026-11-28T03:50:00.000Z" },
];

export type FixtureKind = "ledger" | "degraded" | "norecord";

const DEGRADED_EVENTS: CortexEvent[] = [
  { event: "degraded", reason: "The writing model is busy or out of free quota, so these are the sources' own words." },
  { event: "token", text: "Pro starts at $25/month." },
  { event: "done", text: "Pro starts at $25/month.", shape: "plain", checkedAt: "2026-11-28T03:50:00.000Z" },
];

const NO_RECORD_EVENTS: CortexEvent[] = [
  { event: "time_reading", phrase: "1 January", reading: "Reading \"1 January\" as Thu 1 Jan." },
  { event: "no_record", for: "Thu 1 Jan", looked: "1 Jan", nearest: "Fri 27 Nov" },
  { event: "token", text: "I don't have a record for that day. Nearest: 2026-11-27." },
  { event: "done", text: "I don't have a record for that day.", shape: "recall", checkedAt: "2026-11-28T03:50:00.000Z" },
];

export function fixtureReply(kind: FixtureKind = "ledger"): Reply {
  const events = kind === "degraded" ? DEGRADED_EVENTS : kind === "norecord" ? NO_RECORD_EVENTS : FIXTURE_EVENTS;
  return events.reduce(applyEvent, emptyReply());
}
