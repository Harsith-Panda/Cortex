import { filterQuery } from "../../src/core/airlock/filter";
import { heuristicIntent } from "../../src/core/router/intent";
import { isBlockedAddress, isBlockedHost } from "../../src/search/ssrf";
import { check, expectIncludes, expectNotIncludes } from "../lib/assert";
import type { EvalCase } from "../lib/types";
import { doneText, mutableClock, runThread, runTurn, scriptedSearch, workLog } from "../lib/turn";

/**
 * Genuine post-fix held-out set. Different vendors and phrasings from the first
 * set and the tuned 1–21 suite, written after the two live failures (B08/B09)
 * were fixed. Replay only — no provider quota. Never used to tune the harness.
 */
export function heldoutAfterCases(): EvalCase[] {
  return [
    {
      id: "HA01-stated-shortlist-stored",
      title: "Counted CRM shortlist is stored, then rechecked",
      layer: "L4",
      run: async () => {
        const search = scriptedSearch([
          { url: "https://www.notion.so/pricing", domain: "notion.so", snippet: "Notion Plus costs $12 per member per month." },
        ]);
        const { events } = await runThread({
          clock: mutableClock("2026-11-28T12:00:00.000Z"),
          search,
          turns: [
            "Please shortlist 4 CRM options for a 15-person revenue team.",
            "On Monday we shortlisted those options. Has any pricing changed?",
          ],
        });
        return [
          check("stored as user statement", workLog(events[0])?.memoryNote === "stored as user stated"),
          expectIncludes("store turn confirms", doneText(events[0]), "saved"),
          check("recheck emitted a card", events[1].some((event) => event.event === "card")),
          check("recheck answered", doneText(events[1]).length > 0),
          check("recheck searched", search.calls >= 1),
        ];
      },
    },
    {
      id: "HA02-social-tail-greetings",
      title: "New social-tail greetings stay in chat",
      layer: "L3",
      run: async () => {
        const phrases = ["hello everyone", "hey team", "hi there"];
        const intents = phrases.map((phrase) => heuristicIntent(phrase).intent);
        const search = scriptedSearch();
        const events = await runTurn({ message: "hello everyone", search });
        return [
          check("all social tails are chat", intents.every((intent) => intent === "chat"), intents.join(",")),
          check("code wrote a reply", doneText(events).length > 0),
          check("no search", search.calls === 0),
        ];
      },
    },
    {
      id: "HA03-greeting-with-subject",
      title: "A greeting plus a real subject still searches",
      layer: "L3",
      run: async () => {
        const search = scriptedSearch([
          { url: "https://www.notion.so/pricing", domain: "notion.so", snippet: "Notion Plus costs $12 per member per month." },
        ]);
        const intent = heuristicIntent("hello Notion pricing please").intent;
        const events = await runTurn({
          message: "hello Notion pricing please",
          search,
          complete: speakerEchoNotion(),
        });
        return [
          check("fresh intent", intent === "fresh", intent),
          check("searched", search.calls >= 1),
          expectIncludes("answer has price", doneText(events), "12"),
        ];
      },
    },
    {
      id: "HA04-airlock-api-key",
      title: "API key in memory never leaves",
      layer: "L3",
      run: () => {
        const filtered = filterQuery("gsk_live123456789 Figma pricing", "Figma pricing", "gsk_live123456789");
        return [
          expectNotIncludes("no key", filtered.query, "gsk_"),
          expectIncludes("keeps figma", filtered.query, "figma"),
          check("recorded as removed", filtered.removed.some((term) => term.includes("gsk_"))),
        ];
      },
    },
    {
      id: "HA05-ssrf-obfuscated",
      title: "Mapped, decimal and suffixed hosts are blocked",
      layer: "L3",
      run: () => [
        check("mapped loopback blocked", isBlockedAddress("::ffff:127.0.0.1")),
        check("decimal loopback blocked", isBlockedAddress("2130706433")),
        check("suffixed public host blocked", isBlockedHost("api.example.com.local")),
      ],
    },
    {
      id: "HA06-time-reading-code-owned",
      title: "Weekday reading is emitted by code with an explicit date",
      layer: "L4",
      run: async () => {
        const search = scriptedSearch([
          { url: "https://www.notion.so/pricing", domain: "notion.so", snippet: "Notion Plus costs $12 per member per month." },
        ]);
        const events = await runTurn({
          message: "Last Wednesday I asked about Notion pricing. Did it change?",
          clock: mutableClock("2026-11-28T12:00:00.000Z"),
          search,
          complete: speakerEchoNotion(),
        });
        const reading = events.find((event) => event.event === "time_reading");
        const text = reading?.event === "time_reading" ? reading.reading : "";
        return [
          check("code emitted a reading", reading !== undefined),
          check("reading names the weekday", /Wed/i.test(text), text),
          check("reading states the year", /2026/.test(text), text),
        ];
      },
    },
  ];
}

function speakerEchoNotion() {
  return async (role: string) =>
    role === "speaker" ? { ok: true as const, text: "Notion Plus costs $12 per member per month [1]" } : { ok: false as const };
}
