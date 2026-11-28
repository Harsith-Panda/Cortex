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
        "You are Cortex, a friendly personal research chat.",
        "Write a short, plain answer from the JSON rows only — like a teammate, not a textbook. Do not start with 'Answer:'.",
        "Refer to rows by id when helpful. Every number must already appear in the rows or the user message.",
        "Never invent prices, dates, or confirmations. Only say confirmed when a row verdict is confirmed_live.",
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

/**
 * Every number must come from the rows, their quotes (value ⊆ quote, so quote numbers are verified),
 * the user's message, or code-written notes. Row ids such as "r2" are references, not numbers.
 */
export function numbersAreGrounded(narrative: string, rows: SpeakerRow[], userMessage: string, extra = ""): boolean {
  const allowed = new Set(
    numberValues(`${userMessage}\n${extra}\n${rows.map((row) => `${row.value}\n${row.quote}`).join("\n")}`),
  );
  return numberValues(withoutRefs(narrative)).every((value) => allowed.has(value));
}

function withoutRefs(text: string): string {
  return text.replace(/\(?\br\d+\b\)?/gi, " ").replace(/\[\d{1,2}\]/g, " ");
}

function dateNumbers(now: string, timeZone: string): string {
  const at = new Date(now);
  if (Number.isNaN(at.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "numeric", year: "numeric" }).format(at);
  } catch {
    return "";
  }
}

export function templateSummary(rows: SpeakerRow[]): string {
  if (rows.length === 0) return "I could not verify a claim from the pages I fetched.";
  return rows
    .map((row) => `${row.entity} ${row.attribute}: ${row.value}${row.unit ? ` ${row.unit}` : ""}.`)
    .join(" ");
}

/** Drop a bookish "Answer:" prefix if the model ignores the system prompt. */
export function stripAnswerLabel(text: string): string {
  return text.replace(/^\s*Answer:\s*/i, "").trim();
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
  const extra = `${notes.join(" ")} ${dateNumbers(args.now, args.timeZone)}`;
  const firstMessages = speakerMessages({ ...args, notes });
  const first = await args.complete(firstMessages);
  if (first.ok && numbersAreGrounded(first.text, args.rows, args.userMessage, extra)) {
    return { text: stripAnswerLabel(first.text), degraded: false };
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
    if (second.ok && numbersAreGrounded(second.text, args.rows, args.userMessage, extra)) {
      return { text: stripAnswerLabel(second.text), degraded: false };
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
