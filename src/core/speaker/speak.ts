import type { ChatMessage } from "../../llm/types";
import type { VerifiedClaim } from "../reader/verify";

export type SpeakerRow = {
  id: string;
  entity: string;
  attribute: string;
  value: string;
  unit?: string;
  quote: string;
  sourceUrl: string;
};

const NUMBER = /\d[\d,]*(?:\.\d+)?/g;

export function rowsFromClaims(claims: VerifiedClaim[], sourceUrl: string): SpeakerRow[] {
  return claims.map((claim, index) => ({
    id: `r${index + 1}`,
    entity: claim.entity,
    attribute: claim.attribute,
    value: claim.value,
    unit: claim.unit,
    quote: claim.quote,
    sourceUrl,
  }));
}

export function speakerMessages(input: {
  userMessage: string;
  now: string;
  timeZone: string;
  rows: SpeakerRow[];
  notes: string[];
}): ChatMessage[] {
  return [
    {
      role: "system",
      content: [
        "Write a short answer from the JSON data only.",
        "Refer to rows by id.",
        "Every number you write must already appear in the rows or the user message.",
      ].join(" "),
    },
    {
      role: "user",
      content: JSON.stringify({
        user_message: input.userMessage,
        now: input.now,
        tz: input.timeZone,
        rows: input.rows,
        notes: input.notes,
      }),
    },
  ];
}

export function numbersAreGrounded(narrative: string, rows: SpeakerRow[], userMessage: string): boolean {
  const allowed = new Set(numberValues(`${userMessage}\n${rows.map((row) => row.value).join("\n")}`));
  return numberValues(narrative).every((value) => allowed.has(value));
}

export function templateSummary(rows: SpeakerRow[]): string {
  if (rows.length === 0) return "I could not verify a claim from the pages I fetched.";
  return rows
    .map((row) => `${row.entity} ${row.attribute}: ${row.value}${row.unit ? ` ${row.unit}` : ""}.`)
    .join(" ");
}

/** One regeneration when the narrative invents a number, then the template. */
export async function speak(args: {
  userMessage: string;
  now: string;
  timeZone: string;
  rows: SpeakerRow[];
  notes?: string[];
  complete: (messages: ChatMessage[]) => Promise<{ ok: true; text: string } | { ok: false }>;
}): Promise<{ text: string; degraded: boolean }> {
  const notes = args.notes ?? [];
  const firstMessages = speakerMessages({ ...args, notes });
  const first = await args.complete(firstMessages);
  if (first.ok && numbersAreGrounded(first.text, args.rows, args.userMessage)) {
    return { text: first.text, degraded: false };
  }
  if (first.ok) {
    const second = await args.complete([
      ...firstMessages,
      { role: "assistant", content: first.text },
      {
        role: "user",
        content: "That answer used a number that is not in the rows or the user message. Rewrite without new numbers.",
      },
    ]);
    if (second.ok && numbersAreGrounded(second.text, args.rows, args.userMessage)) {
      return { text: second.text, degraded: false };
    }
  }
  return { text: templateSummary(args.rows), degraded: true };
}

function numberValues(text: string): string[] {
  return [...text.matchAll(NUMBER)].map((match) => {
    const value = Number(match[0].replaceAll(",", ""));
    return Number.isFinite(value) ? String(value) : "";
  }).filter((value) => value.length > 0);
}
