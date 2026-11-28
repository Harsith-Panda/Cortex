import type { CardRow, CortexEvent } from "../../shared/events";

export type SourceItem = Extract<CortexEvent, { event: "sources" }>["sources"][number];
export type WorkLogItem = Extract<CortexEvent, { event: "work_log" }>;
export type RecallItem = Extract<CortexEvent, { event: "recall_entry" }>;

export type Reply = {
  status: string;
  text: string;
  rows: CardRow[];
  sources: SourceItem[];
  notices: string[];
  airlocks: Array<{ removed: string[]; query: string; before: string }>;
  log: WorkLogItem | null;
  recall: RecallItem | null;
  recheck: string | null;
  readings: string[];
  shape: "plain" | "ledger" | "recall" | null;
  checkedAt: string | null;
  done: boolean;
  error: string | null;
  noRecord: { for: string; looked: string; nearest: string; search?: string } | null;
  userTurnId?: number;
  assistantTurnId?: number;
};

export const emptyReply = (): Reply => ({
  status: "Starting",
  text: "",
  rows: [],
  sources: [],
  notices: [],
  airlocks: [],
  log: null,
  recall: null,
  recheck: null,
  readings: [],
  shape: null,
  checkedAt: null,
  done: false,
  error: null,
  noRecord: null,
});

/** One SSE block to one event. Anything that does not parse is ignored, never rendered. */
export function parseEvent(block: string): CortexEvent | null {
  const data = block.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
  if (!data) return null;
  try {
    return JSON.parse(data) as CortexEvent;
  } catch {
    return null;
  }
}

export function applyEvent(reply: Reply, event: CortexEvent): Reply {
  switch (event.event) {
    case "status":
      return { ...reply, status: event.text };
    case "time_reading":
      // "now" is not worth a line. The reading text already starts with "Reading '...' as".
      return event.phrase.toLowerCase() === "now" ? reply : { ...reply, readings: [...reply.readings, event.reading] };
    case "card":
      return { ...reply, rows: event.rows, shape: event.shape ?? reply.shape };
    case "card_patch": {
      const merged = new Map(reply.rows.map((row) => [row.id, row]));
      for (const row of event.rows) merged.set(row.id, row);
      return { ...reply, rows: [...merged.values()] };
    }
    case "token":
      return { ...reply, text: event.text };
    case "sources":
      return { ...reply, sources: event.sources };
    case "degraded":
      return { ...reply, notices: [...reply.notices, event.reason] };
    case "no_record":
      return { ...reply, noRecord: { for: event.for, looked: event.looked, nearest: event.nearest, search: event.search } };
    case "airlock":
      return {
        ...reply,
        airlocks: event.removed.length === 0 ? reply.airlocks : [...reply.airlocks, {
          removed: event.removed,
          query: event.query ?? "",
          before: event.before ?? event.query ?? "",
        }],
      };
    case "work_log":
      return { ...reply, log: event };
    case "recall_entry":
      return { ...reply, recall: event };
    case "recheck_action":
      return { ...reply, recheck: event.label };
    case "done":
      return {
        ...reply,
        text: reply.text || event.text,
        done: true,
        shape: event.shape ?? reply.shape,
        checkedAt: event.checkedAt ?? reply.checkedAt,
        userTurnId: event.userTurnId,
        assistantTurnId: event.assistantTurnId,
      };
    case "truncated":
      return reply;
    case "error":
      return { ...reply, error: event.message, done: true };
    default:
      return reply;
  }
}

export async function streamTurn(
  body: { message: string; threadId: string; timeZone: string; replaceTurnId?: number },
  onEvent: (event: CortexEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok || !response.body) throw new Error(`Chat failed (${response.status})`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      const event = parseEvent(part);
      if (event) onEvent(event);
    }
  }
}
