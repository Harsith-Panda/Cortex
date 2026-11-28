import type { CardRow } from "../../shared/events";
import type { Reply, SourceItem, WorkLogItem } from "./stream";

/** Everything an entry component is allowed to know. No zone, age or verdict is read in a component. */

export type StampView = { text: string; tone: string; dashed: boolean; tilt: number };
export type ShelfView = { trust: number; hold: number; tail: number; marker: number; caption: string };
export type PeekView = {
  quote: string;
  value: string;
  domain: string;
  party: string;
  fetched: string;
  hash: string;
  href: string | null;
  live: boolean;
};
export type RowView = {
  id: string;
  item: string;
  prior: string | null;
  now: string;
  struck: boolean;
  dashed: boolean;
  rule: string;
  age: number;
  hatch: boolean;
  shelf: ShelfView | null;
  stamp: StampView | null;
  peek: PeekView | null;
  demo: boolean;
};
export type SourceView = {
  n: number;
  id: string;
  line: string;
  peek: PeekView | null;
};
export type EntryView = {
  time: string;
  zone: string;
  mark: { glyph: string; label: string; detail: string } | null;
  demo: boolean;
  lead: string;
  body: string;
  readings: string[];
  shape: "plain" | "ledger" | "recall" | "pending";
  perLine: string | null;
  rows: RowView[];
  footer: string | null;
  sources: SourceView[];
  recall: { when: string; question: string; provenance: string } | null;
  recheck: string | null;
  probe: { label: string; counts: string; ticks: Array<{ id: string; tone: string }>; done: boolean } | null;
  airlock: Array<{ bar: boolean; text: string }>;
  work: { line: string; details: string[] } | null;
  notices: string[];
  degraded: string | null;
  noRecord: { for: string; looked: string; nearest: string; search?: string } | null;
  demoLine: string | null;
  error: string | null;
};

export const DEMO_LINE = "Demo history: illustrative values, not captured from the page.";

const STAMPS: Record<string, { text: string; tone: string; dashed: boolean }> = {
  confirmed_live: { text: "CONFIRMED", tone: "fresh", dashed: false },
  changed: { text: "CHANGED", tone: "aging", dashed: false },
  new_since: { text: "NEW", tone: "fresh", dashed: false },
  served: { text: "SERVED", tone: "fresh", dashed: false },
  unverifiable: { text: "UNVERIFIED", tone: "graphite", dashed: true },
  gone: { text: "GONE", tone: "stale", dashed: false },
};

const MARKS = {
  green: { glyph: "⟡", label: "fresh", detail: "as of" },
  amber: { glyph: "◐", label: "aging", detail: "checking" },
  red: { glyph: "○", label: "stale", detail: "re-researching" },
} as const;

export function presentReply(reply: Reply, at: string, timeZone: string): EntryView {
  const clock = gutterClock(at, timeZone);
  const shape = reply.shape ?? "pending";
  const rows = reply.rows.map((row) => presentRow(row, timeZone));
  const { lead, body } = reply.noRecord ? { lead: "", body: "" } : splitLead(reply.text);
  const demo = reply.rows.some((row) => row.seeded);
  return {
    time: clock.time,
    zone: clock.zone,
    mark: presentMark(reply),
    demo,
    lead,
    body,
    readings: reply.readings,
    shape,
    perLine: shape === "plain" ? perLine(reply.rows[0]) : null,
    rows: shape === "ledger" || shape === "recall" ? rows : [],
    footer: shape === "ledger" ? footer(reply, timeZone) : null,
    sources: reply.sources.map((source) => presentSource(source, timeZone)),
    recall: reply.recall
      ? {
        when: reply.recall.reading,
        question: reply.recall.question,
        provenance: "From memory · not re-checked this turn",
      }
      : null,
    recheck: reply.recheck,
    probe: presentProbe(reply, rows),
    airlock: reply.airlocks.flatMap((item) => redactionParts(item.before || item.query, item.removed)),
    work: reply.log ? presentWork(reply.log) : null,
    notices: reply.notices,
    degraded: reply.notices.length > 0 ? degradedLine(reply.notices[reply.notices.length - 1] ?? "") : null,
    noRecord: reply.noRecord,
    demoLine: demo ? DEMO_LINE : null,
    error: reply.error,
  };
}

/** Narrative-model failures use the spec line. Other reasons stay as the one-line strip. */
export function degradedLine(reason: string): string {
  if (/model busy, showing verified|writing model is busy/i.test(reason)) {
    return "Narrative model busy: showing verified facts now.";
  }
  return reason;
}

export function presentRow(row: CardRow, timeZone = "UTC"): RowView {
  const stamp = STAMPS[row.verdict ?? ""] ?? (row.verdict ? { text: row.verdict.toUpperCase(), tone: "graphite", dashed: true } : null);
  const shelf = row.trustS != null && row.shelfS != null && row.shelfS > 0 ? shelfView(row.trustS, row.shelfS, row.age ?? 0) : null;
  return {
    id: row.id,
    item: `${row.entity} ${row.attribute}`.trim(),
    prior: row.priorValue ?? null,
    now: row.value,
    struck: row.verdict === "changed" && Boolean(row.priorValue),
    dashed: row.verdict === "unverifiable",
    rule: row.verdict === "changed" ? "changed" : "none",
    age: row.age ?? 0,
    hatch: (row.age ?? 0) >= 1,
    shelf,
    stamp: stamp ? { ...stamp, tilt: tiltOf(row.id) } : null,
    peek: row.quote && row.sourceUrl ? peekFrom(row.quote, row.value, domainOf(row.sourceUrl), row, timeZone) : null,
    demo: row.seeded,
  };
}

export function gutterClock(iso: string, timeZone: string): { time: string; zone: string } {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return { time: "", zone: "" };
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  const zone = new Intl.DateTimeFormat("en-GB", { timeZone, timeZoneName: "short" })
    .formatToParts(at)
    .find((part) => part.type === "timeZoneName")?.value ?? "";
  return { time, zone };
}

function presentMark(reply: Reply): EntryView["mark"] {
  const zones = reply.rows.map((row) => row.zone).filter((zone): zone is "green" | "amber" | "red" => zone != null);
  if (zones.length === 0) return null;
  const zone = zones.includes("red") ? "red" : zones.includes("amber") ? "amber" : "green";
  const mark = MARKS[zone];
  const asOf = reply.rows.find((row) => row.asOf)?.asOf;
  const detail = zone === "green" && asOf ? `${mark.detail} ${asOf}` : mark.detail;
  return { glyph: mark.glyph, label: mark.label, detail };
}

function perLine(row: CardRow | undefined): string | null {
  if (!row) return null;
  const note = row.note?.startsWith("Demo history") ? "" : row.note;
  const parts = [note, row.asOf ? `as of ${row.asOf}` : ""].filter((part) => part && part.length > 0);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function footer(reply: Reply, timeZone: string): string {
  const live = reply.rows.filter((row) => row.verdict === "confirmed_live" || row.verdict === "new_since").length;
  const memory = reply.rows.filter((row) => row.seeded || row.party === "memory").length;
  const missed = reply.rows.filter((row) => row.verdict === "unverifiable" || row.verdict === "gone").length;
  const when = reply.checkedAt ? gutterClock(reply.checkedAt, timeZone).time : "";
  return [
    when ? `Checked ${when}` : "",
    `${live} live`,
    `${memory} from memory`,
    missed > 0 ? `${missed} couldn't verify` : "",
  ].filter(Boolean).join(" · ");
}

function presentProbe(reply: Reply, rows: RowView[]): EntryView["probe"] {
  const counts = probeCounts(reply.rows);
  if (reply.done && !counts) return null;
  return {
    label: reply.done ? counts : reply.status,
    counts: reply.done ? "" : counts,
    ticks: reply.done ? [] : rows.map((row) => ({ id: row.id, tone: row.stamp?.tone ?? "" })),
    done: reply.done,
  };
}

/** Bars replace private terms. The term itself is not returned. */
export function redactionParts(before: string, removed: string[]): Array<{ bar: boolean; text: string }> {
  const terms = removed.map((term) => term.trim()).filter((term) => term.length > 0);
  if (!before || terms.length === 0) return [];
  const pattern = new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "ig");
  const parts: Array<{ bar: boolean; text: string }> = [];
  let last = 0;
  for (const match of before.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) parts.push({ bar: false, text: before.slice(last, index) });
    parts.push({ bar: true, text: "" });
    last = index + match[0].length;
  }
  if (parts.length === 0) return [];
  if (last < before.length) parts.push({ bar: false, text: before.slice(last) });
  return parts;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function probeCounts(rows: CardRow[]): string {
  const confirmed = rows.filter((row) => row.verdict === "confirmed_live").length;
  const changed = rows.filter((row) => row.verdict === "changed").length;
  const missed = rows.filter((row) => row.verdict === "unverifiable" || row.verdict === "gone").length;
  const parts = [
    confirmed > 0 ? `${confirmed} confirmed` : "",
    changed > 0 ? `${changed} changed` : "",
    missed > 0 ? `${missed} couldn't verify` : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

function shelfView(trustS: number, shelfS: number, age: number): ShelfView {
  const tail = 8;
  const trust = Math.min(92, Math.round((trustS / shelfS) * 92));
  return {
    trust,
    hold: 92 - trust,
    tail,
    marker: Math.min(92, Math.round(age * 92)),
    caption: `Trusted ${span(trustS)} · re-checked after ${span(shelfS)}`,
  };
}

function span(seconds: number): string {
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  if (seconds < 48 * 3600) return `${Math.round(seconds / 3600)} h`;
  const days = Math.round(seconds / 86400);
  return days === 1 ? "1 day" : `${days} days`;
}

export function presentSource(source: SourceItem, timeZone = "UTC"): SourceView {
  const domain = source.domain || domainOf(source.url);
  const line = source.seeded || source.party === "memory"
    ? `${domain} · from memory`
    : source.party === "third" || source.kind === "snippet"
      ? `per ${domain}`
      : source.kind === "page"
        ? `${domain} ✓live`
        : domain;
  const peek = source.quote
    ? peekFrom(source.quote, "", domain, {
      party: source.party,
      hash: source.hash ?? null,
      verdictAt: source.checkedAt ?? null,
      sourceUrl: source.url,
      seeded: source.seeded,
      verdict: source.kind === "page" ? "confirmed_live" : null,
    }, timeZone)
    : null;
  return { n: source.n ?? 0, id: source.id, line, peek };
}

function peekFrom(
  quote: string,
  value: string,
  domain: string,
  row: { party?: string; hash?: string | null; verdictAt?: string | null; sourceUrl?: string | null; seeded?: boolean; verdict?: string | null },
  timeZone: string,
): PeekView {
  return {
    quote,
    value,
    domain,
    party: row.party === "first" ? "first-party" : row.party === "third" ? "third-party" : row.seeded ? "from memory" : "",
    fetched: row.verdictAt ? gutterClock(row.verdictAt, timeZone).time : "",
    hash: row.hash ? `${row.hash}…` : "",
    href: isHttp(row.sourceUrl ?? "") ? row.sourceUrl ?? null : null,
    live: row.verdict === "confirmed_live",
  };
}

export function presentWork(log: WorkLogItem): { line: string; details: string[] } {
  const blocked = log.blocked.length > 0
    ? `blocked ${log.blocked.length} (${log.blocked.map((item) => item.reason).join(", ")})`
    : "blocked 0";
  const saved = memoryLine(log).replace(/^Memory · /, "memory: ");
  const base = log.memoryNote && log.queries.length === 0
    ? log.memoryNote
    : `Searched ${log.queries.length} · read ${log.resultsRead} · fetched ${log.fetched.length}, ${blocked} · probed ${log.probes.length} · dropped ${log.dropped}`;
  const line = saved ? `${base} · ${saved}` : base;
  const details = [
    ...log.queries.map((query) => `Query · ${query}`),
    ...log.fetched.map((item) => `Fetched · ${domainOf(item.url)}`),
    ...log.blocked.map((item) => `Blocked · ${domainOf(item.url)} · ${item.reason}`),
    ...log.probes.map((probe) => `Probe · ${probe.entity} · ${probe.verdict}`),
    log.cacheHits > 0 ? `Cache hits · ${log.cacheHits}` : "",
    memoryLine(log),
  ].filter(Boolean);
  return { line, details };
}

/** "Memory · saved 3 facts, replaced 2 older". Empty when the turn did not touch stored facts. */
export function memoryLine(log: WorkLogItem): string {
  const memory = log.memory;
  if (!memory) return "";
  if (memory.outcome === "unanswered") return "Memory · question kept, no facts saved (no source answered it)";
  if (memory.outcome !== "answered") return "";
  const facts = `${memory.saved} ${memory.saved === 1 ? "fact" : "facts"}`;
  const older = memory.replaced > 0 ? `, replaced ${memory.replaced} older (${memory.unchanged} unchanged)` : "";
  return memory.saved > 0 ? `Memory · saved ${facts}${older}` : "Memory · question kept, no new facts";
}

function splitLead(text: string): { lead: string; body: string } {
  const trimmed = text.trim();
  if (!trimmed) return { lead: "", body: "" };
  const breakAt = trimmed.search(/\n\n|\n|\. /);
  if (breakAt >= 0 && breakAt <= 180) {
    const end = trimmed[breakAt] === "." ? breakAt + 1 : breakAt;
    return { lead: trimmed.slice(0, end).trim(), body: trimmed.slice(end).trim() };
  }
  if (trimmed.length > 220 || /\s\*\s+\*\*/.test(trimmed)) {
    return { lead: "", body: trimmed };
  }
  return { lead: trimmed, body: "" };
}

function tiltOf(id: string): number {
  let n = 0;
  for (const char of id) n = (n + char.charCodeAt(0)) % 5;
  return n - 2;
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function isHttp(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}
