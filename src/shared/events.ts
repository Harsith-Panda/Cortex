import { z } from "zod";
import { INTENTS } from "../core/ledger/recall";

export const cardRowSchema = z.object({
  id: z.string(),
  entity: z.string(),
  attribute: z.string(),
  value: z.string(),
  quote: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  zone: z.enum(["green", "amber", "red"]).nullable(),
  asOf: z.string().nullable(),
  verdict: z.string().nullable(),
  seeded: z.boolean(),
  kind: z.enum(["figure", "statement"]),
  residualRisk: z.boolean(),
  note: z.string().optional(),
  /** Seconds since the claim was observed. Null when the row has no clock. */
  ageS: z.number().nullable().optional(),
  trustS: z.number().nullable().optional(),
  shelfS: z.number().nullable().optional(),
  /** ageS / shelfS, clamped 0–1. The UI applies this as --age and does not divide. */
  age: z.number().optional(),
  /** ISO time of the probe that produced the verdict. Null when nothing was probed. */
  verdictAt: z.string().nullable().optional(),
  /** Previous value when a probe returned changed. Null otherwise. */
  priorValue: z.string().nullable().optional(),
  /** First four characters of the evidence hash, for the peek. */
  hash: z.string().nullable().optional(),
  party: z.enum(["first", "third", "memory", "none"]).optional(),
});

export type CardRow = z.infer<typeof cardRowSchema>;

export const cortexEventSchema = z.discriminatedUnion("event", [
  z.object({ event: z.literal("status"), text: z.string() }),
  z.object({ event: z.literal("intent"), intent: z.enum(INTENTS), confidence: z.number() }),
  z.object({ event: z.literal("time_reading"), phrase: z.string(), reading: z.string() }),
  z.object({
    event: z.literal("card"),
    rows: z.array(cardRowSchema),
    /** The server picks the entry shape. The UI does not. */
    shape: z.enum(["plain", "ledger", "recall"]).optional(),
  }),
  z.object({ event: z.literal("card_patch"), rows: z.array(cardRowSchema) }),
  z.object({
    event: z.literal("airlock"),
    removed: z.array(z.string()),
    /** Query after the airlock, safe to show. */
    query: z.string().optional(),
    /** Query before the airlock. Removed terms are barred, never printed. */
    before: z.string().optional(),
  }),
  z.object({ event: z.literal("token"), text: z.string() }),
  z.object({
    event: z.literal("sources"),
    sources: z.array(z.object({
      id: z.string(),
      url: z.string(),
      seeded: z.boolean(),
      /** Citation number shown as [n] in the answer. */
      n: z.number().optional(),
      title: z.string().optional(),
      domain: z.string().optional(),
      /** page: fetched live this turn. snippet: the search engine's stored copy. */
      kind: z.enum(["page", "snippet"]).optional(),
      cited: z.boolean().optional(),
      checkedAt: z.string().optional(),
      quote: z.string().optional(),
      hash: z.string().optional(),
      party: z.enum(["first", "third", "memory", "none"]).optional(),
    })),
  }),
  z.object({ event: z.literal("degraded"), reason: z.string() }),
  z.object({
    event: z.literal("work_log"),
    queries: z.array(z.string()),
    resultsRead: z.number(),
    fetched: z.array(z.object({ url: z.string() })),
    blocked: z.array(z.object({ url: z.string(), reason: z.string() })),
    probes: z.array(z.object({ entity: z.string(), verdict: z.string() })),
    dropped: z.number(),
    cacheHits: z.number(),
    memoryNote: z.string().optional(),
    /** What this turn did to memory. Code-written, shown so the user can see that memory is kept and updated. */
    memory: z.object({
      outcome: z.enum(["answered", "unanswered", "recall", "chat"]),
      saved: z.number(),
      replaced: z.number(),
      unchanged: z.number(),
      topic: z.string(),
    }).optional(),
    elapsedMs: z.number().optional(),
    stages: z.object({
      ledgerMs: z.number(),
      probeMs: z.number(),
      searchMs: z.number(),
      readerMs: z.number(),
      speakerMs: z.number(),
    }).optional(),
  }),
  z.object({
    event: z.literal("no_record"),
    for: z.string(),
    looked: z.string(),
    nearest: z.string(),
    /** What "Search fresh" should look up. Set when the miss is about a subject, not a date. */
    search: z.string().optional(),
  }),
  z.object({
    event: z.literal("recall_entry"),
    question: z.string(),
    at: z.string(),
    timeZone: z.string(),
    reading: z.string(),
  }),
  z.object({ event: z.literal("recheck_action"), label: z.string() }),
  z.object({
    event: z.literal("done"),
    text: z.string(),
    shape: z.enum(["plain", "ledger", "recall"]).optional(),
    /** ISO time the turn finished checking. The ledger footer prints this. */
    checkedAt: z.string().optional(),
    /** Database ids so the client can edit this prompt and truncate memory from here. */
    userTurnId: z.number().optional(),
    assistantTurnId: z.number().optional(),
  }),
  z.object({
    event: z.literal("truncated"),
    turns: z.number(),
    claims: z.number(),
    restored: z.number(),
  }),
  z.object({ event: z.literal("error"), message: z.string() }),
]);

export type CortexEvent = z.infer<typeof cortexEventSchema>;

export function encodeEvent(event: CortexEvent): string {
  return `event: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`;
}
