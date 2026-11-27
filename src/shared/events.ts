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
});

export type CardRow = z.infer<typeof cardRowSchema>;

export const cortexEventSchema = z.discriminatedUnion("event", [
  z.object({ event: z.literal("status"), text: z.string() }),
  z.object({ event: z.literal("intent"), intent: z.enum(INTENTS), confidence: z.number() }),
  z.object({ event: z.literal("time_reading"), phrase: z.string(), reading: z.string() }),
  z.object({ event: z.literal("card"), rows: z.array(cardRowSchema) }),
  z.object({ event: z.literal("card_patch"), rows: z.array(cardRowSchema) }),
  z.object({ event: z.literal("airlock"), removed: z.array(z.string()) }),
  z.object({ event: z.literal("token"), text: z.string() }),
  z.object({
    event: z.literal("sources"),
    sources: z.array(z.object({ id: z.string(), url: z.string(), seeded: z.boolean() })),
  }),
  z.object({ event: z.literal("degraded"), reason: z.string() }),
  z.object({ event: z.literal("done"), text: z.string() }),
  z.object({ event: z.literal("error"), message: z.string() }),
]);

export type CortexEvent = z.infer<typeof cortexEventSchema>;

export function encodeEvent(event: CortexEvent): string {
  return `event: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`;
}
