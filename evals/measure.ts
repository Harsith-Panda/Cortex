import { writeResult } from "./lib/write";
import { doneText, mutableClock, runTurn, scriptedSearch, speakerEcho, workLog } from "./lib/turn";
import { locateEvidence } from "../src/core/freshness/region";
import { probeClaim } from "../src/core/freshness/probe";
import { fetchPage } from "../src/search/fetch";
import { startFixtureServer } from "./fixture-server/server";

type Sample = { cardMs: number; firstTokenMs: number; totalMs: number };

const QUOTE = "The Launch plan costs $19 per month.";
const NEXT = "The Launch plan costs $29 per month.";
const PAGE = (s: string) => `<p>${s}</p>`;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1]! + sorted[mid]!) / 2) : sorted[mid]!;
}

async function sampleChat(): Promise<Sample> {
  const t0 = Date.now();
  const search = scriptedSearch();
  const events = await runTurn({ message: "hello", search, complete: speakerEcho("Hello from Cortex.") });
  const totalMs = Date.now() - t0;
  const log = workLog(events);
  return {
    cardMs: log?.stages?.ledgerMs ?? 0,
    firstTokenMs: log?.stages?.speakerMs ?? totalMs,
    totalMs,
  };
}

async function sampleFresh(): Promise<Sample> {
  const t0 = Date.now();
  const search = scriptedSearch([
    { url: "https://neon.tech/pricing", domain: "neon.tech", snippet: QUOTE },
  ]);
  const events = await runTurn({
    message: "What does Neon Launch cost?",
    search,
    clock: mutableClock("2026-11-28T12:00:00.000Z"),
    complete: speakerEcho(`${QUOTE} [1]`),
  });
  const totalMs = Date.now() - t0;
  const log = workLog(events);
  void doneText(events);
  return {
    cardMs: log?.stages?.ledgerMs ?? 0,
    firstTokenMs: (log?.stages?.searchMs ?? 0) + (log?.stages?.speakerMs ?? 0) || totalMs,
    totalMs,
  };
}

async function sampleRecheck(changed: boolean): Promise<Sample> {
  const server = await startFixtureServer();
  try {
    server.set("/m", PAGE(QUOTE));
    const url = `${server.url}/m`;
    const first = await fetchPage(url, { allowLoopback: true });
    if (!first.ok) return { cardMs: 0, firstTokenMs: 0, totalMs: 0 };
    const located = locateEvidence(first.text, QUOTE);
    if (changed) server.set("/m", PAGE(NEXT));
    const t0 = Date.now();
    await probeClaim(
      {
        url,
        quote: QUOTE,
        value: "$19",
        firstParty: true,
        evidenceHash: located?.hash ?? "",
        etag: first.etag,
      },
      {
        fetchDeps: { allowLoopback: true },
        readRegion: async () => (changed ? { value: "$29", quote: NEXT, hash: "n" } : null),
      },
    );
    const totalMs = Date.now() - t0;
    return { cardMs: totalMs, firstTokenMs: totalMs, totalMs };
  } finally {
    await server.close();
  }
}

async function sampleShortlist(): Promise<Sample> {
  const t0 = Date.now();
  const search = scriptedSearch(
    ["HubSpot", "Salesforce", "Pipedrive", "Zoho", "Close"].map((name) => ({
      url: `https://www.${name.toLowerCase()}.com/pricing`,
      domain: `${name.toLowerCase()}.com`,
      snippet: `The ${name} Starter plan costs $20 per month.`,
    })),
  );
  const events = await runTurn({
    message: "On Monday we shortlisted 5 CRM tools. Has any pricing changed since?",
    search,
    clock: mutableClock("2026-11-28T12:00:00.000Z"),
    complete: speakerEcho("HubSpot Starter is $20 [1]"),
  });
  const totalMs = Date.now() - t0;
  const log = workLog(events);
  return {
    cardMs: log?.stages?.ledgerMs ?? 0,
    firstTokenMs: log?.stages?.searchMs ?? totalMs,
    totalMs,
  };
}

async function passes(n: number, fn: () => Promise<Sample>): Promise<Sample[]> {
  const out: Sample[] = [];
  for (let i = 0; i < n; i += 1) out.push(await fn());
  return out;
}

function summarize(label: string, samples: Sample[]) {
  return {
    label,
    n: samples.length,
    medianCardMs: median(samples.map((s) => s.cardMs)),
    medianFirstTokenMs: median(samples.map((s) => s.firstTokenMs)),
    medianTotalMs: median(samples.map((s) => s.totalMs)),
  };
}

async function main(): Promise<void> {
  const n = 3;
  const chat = await passes(n, sampleChat);
  const fresh = await passes(n, sampleFresh);
  const recheckSame = await passes(n, () => sampleRecheck(false));
  const recheckChange = await passes(n, () => sampleRecheck(true));
  const shortlist = await passes(n, sampleShortlist);

  const payload = {
    suite: "latency",
    mode: "synthetic",
    machine: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
    },
    caveats: [
      "Measured with scripted search/LLM doubles and a local fixture server — not live network or Groq latency.",
      "Use these as harness overhead baselines; live numbers will be higher.",
    ],
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    passes: n,
    scenarios: [
      summarize("chat", chat),
      summarize("fresh_search", fresh),
      summarize("recheck_no_change", recheckSame),
      summarize("recheck_with_change", recheckChange),
      summarize("shortlist_recheck", shortlist),
    ],
  };
  writeResult("latency.json", payload);
  console.log("Latency medians (ms)");
  for (const row of payload.scenarios) {
    console.log(`  ${row.label}: card=${row.medianCardMs} firstToken=${row.medianFirstTokenMs} total=${row.medianTotalMs}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
