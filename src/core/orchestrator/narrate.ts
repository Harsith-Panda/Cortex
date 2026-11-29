import type { CardRow, CortexEvent } from "../../shared/events";
import { nearestUserTurns } from "../ledger/list";
import { describeMiss } from "./norecord";
import { chatReply, isIdentityOrChat } from "../router/chat";
import { parseMath } from "../router/intent";
import { speak, templateSummary, type SpeakerRow } from "../speaker/speak";
import { calendarReply, isPureCalendarAsk, type TimeWindow } from "../time/resolve";
import { persistTurn } from "./persist";
import { NO_SOURCE, publish, type WorkingRow } from "./rows";
import type { TurnDeps, TurnInput } from "./turn";

const BUSY = "Model busy, showing verified facts only";

export async function narrate(
  input: TurnInput,
  deps: TurnDeps,
  rows: WorkingRow[],
  notes: string[],
  empty: boolean,
  windows: TimeWindow[],
): Promise<{ text: string; events: CortexEvent[] }> {
  const events: CortexEvent[] = [];
  const factual = rows.filter(narratable);
  const speakerRows: SpeakerRow[] = factual.map((row, index) => ({
    id: `r${index + 1}`,
    entity: row.entity,
    attribute: row.attribute,
    value: row.value,
    quote: row.quote ?? "",
    sourceUrl: row.sourceUrl ?? "",
  }));
  const prefix: string[] = [];
  if (rows.some((row) => row.seeded)) prefix.push("Demo history.");
  if (empty) {
    const looked = windows.map((window) => window.reading).join(" ");
    const nearest = windows[0] ? nearestUserTurns(deps.db, input.threadId, windows[0].startDate) : [];
    const nearestText = nearest.length > 0 ? ` Nearest: ${nearest.map((turn) => turn.localDate).join(", ")}.` : "";
    const dated = windows.length > 0;
    const text = dated
      ? `${looked || "I looked through the ledger."} I don't have a record for that day.${nearestText} I can look it up fresh. ${notes.join(" ")}`.trim()
      : `${notes.join(" ")} I looked, and nothing usable came back.`.trim();
    if (dated) {
      const miss = describeMiss(windows, nearest);
      events.push({ event: "no_record", ...miss });
    }
    events.push({ event: "token", text });
    return { text, events };
  }
  // The number guard reads the whole narrative, so this is one verified block, not a live stream.
  const spoken = await speak({
    userMessage: input.message,
    now: deps.clock.now().toISOString(),
    timeZone: input.timeZone,
    rows: speakerRows,
    notes: [
      ...notes,
      ...factual.flatMap((row) => (row.note?.startsWith("per ") ? [`${row.entity} ${row.note}`] : [])),
      "Do not say a claim is confirmed unless its verdict is confirmed_live.",
      "Sound friendly and concise — not bookish. Never invent products or people that are not in the rows.",
      "Do not start with 'Answer:'.",
    ],
    complete: (messages) => deps.complete("speaker", messages),
  });
  if (spoken.degraded) events.push({ event: "degraded", reason: BUSY });
  const attribution = [...new Set(
    factual.filter((row) => row.note?.startsWith("per ")).map((row) => `${row.entity} ${row.note}`),
  )].join(" ");
  const text = [prefix.join(" "), spoken.text, attribution, notes.join(" ")].filter((part) => part.trim().length > 0).join(" ");
  events.push({ event: "token", text });
  const sources = factual
    .filter((row) => row.sourceUrl)
    .map((row, index) => ({
      id: row.id,
      url: row.sourceUrl ?? "",
      seeded: row.seeded,
      n: index + 1,
      domain: hostOf(row.sourceUrl ?? ""),
      kind: row.note?.startsWith("per ") ? "snippet" as const : "page" as const,
      cited: true,
      checkedAt: row.verdictAt ?? undefined,
      quote: row.quote ?? undefined,
      hash: row.hash ?? undefined,
      party: row.party,
    }));
  if (sources.length > 0) events.push({ event: "sources", sources });
  const unproven = rows.some((row) => row.claim && (!row.sourceUrl || !row.quote));
  return { text: unproven ? `${text} ${NO_SOURCE}` : text, events };
}

export async function* chatTurn(
  input: TurnInput,
  deps: TurnDeps,
  intent: "chat" | "meta",
  now: Date,
  windows: TimeWindow[] = [],
): AsyncGenerator<CortexEvent> {
  const math = parseMath(input.message);
  const calendar = windows.length > 0 && isPureCalendarAsk(input.message, windows.map((window) => window.phrase));
  const rows: CardRow[] = math == null
    ? []
    : [{
      id: "r1",
      entity: "calculation",
      attribute: "result",
      value: String(math),
      quote: null,
      sourceUrl: null,
      zone: null,
      asOf: null,
      verdict: "served",
      seeded: false,
      kind: "figure" as const,
      residualRisk: false,
      note: "computed, not from the web",
    }].map((row) => publish(row));
  yield { event: "card", rows, shape: "plain" };
  // Identity / greetings / calendar / math: code writes the reply (zero LLM). Open chat may use the speaker.
  const scripted = math != null
    ? templateSummary(rows.map((row) => ({
      id: row.id,
      entity: row.entity,
      attribute: row.attribute,
      value: row.value,
      quote: "",
      sourceUrl: "",
    })))
    : calendar
      ? calendarReply(windows, now, input.timeZone)
      : chatReply(input.message, intent);
  const useScript = intent === "meta" || isIdentityOrChat(input.message) || math != null || calendar;
  let text = scripted;
  if (!useScript) {
    const spoken = await speak({
      userMessage: input.message,
      now: now.toISOString(),
      timeZone: input.timeZone,
      rows: [],
      notes: [
        "This is small talk, not a web question. Answer briefly as Cortex.",
        "Do not invent facts, URLs, or citations. No search was run.",
      ],
      complete: (messages) => deps.complete("speaker", messages),
    });
    text = spoken.degraded ? scripted : spoken.text;
    if (spoken.degraded) yield { event: "degraded", reason: BUSY };
  }
  yield { event: "token", text };
  const memory = persistTurn(input, deps, intent, input.message, text, [], now, { outcome: "chat" });
  yield { event: "done", text, shape: "plain", checkedAt: now.toISOString(), userTurnId: memory.userTurnId, assistantTurnId: memory.assistantTurnId };
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function narratable(row: WorkingRow): boolean {
  if (row.seeded && row.verdict === "confirmed_live") return false;
  if (row.id.startsWith("t")) return true;
  if (row.verdict === "served" || row.verdict === "confirmed_live" || row.verdict === "changed" || row.verdict === "new_since") {
    return true;
  }
  return Boolean(row.seeded && row.claim);
}
