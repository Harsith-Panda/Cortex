import { locateEvidence } from "../../src/core/freshness/region";
import { probeClaim } from "../../src/core/freshness/probe";
import { fetchPage } from "../../src/search/fetch";
import { startFixtureServer } from "../fixture-server/server";
import { check, expectEqual } from "../lib/assert";
import type { EvalCase } from "../lib/types";
import { doneText, failingLlm, runTurn, scriptedSearch } from "../lib/turn";

const QUOTE = "The Launch plan costs $19 per month.";
const PAGE = (sentence: string) => `<p>${sentence}</p>`;

/** L5: harness without a model — probes and extractive answers still work. */
export function degradationCases(): EvalCase[] {
  return [
    {
      id: "D01-probe-without-llm",
      title: "Probe confirms unchanged page with zero LLM calls",
      layer: "L5",
      run: async () => {
        const server = await startFixtureServer();
        try {
          server.set("/p", PAGE(QUOTE));
          const url = `${server.url}/p`;
          const first = await fetchPage(url, { allowLoopback: true });
          if (!first.ok) return [check("fetch", false)];
          const located = locateEvidence(first.text, QUOTE);
          let reads = 0;
          const probed = await probeClaim(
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
              readRegion: async () => {
                reads += 1;
                return null;
              },
            },
          );
          return [
            expectEqual("confirmed_live", probed.verdict.verdict, "confirmed_live"),
            expectEqual("no reader", reads, 0),
          ];
        } finally {
          await server.close();
        }
      },
    },
    {
      id: "D02-extractive-answer",
      title: "Fresh turn with failing LLM still returns passage text",
      layer: "L5",
      run: async () => {
        const search = scriptedSearch([
          { url: "https://neon.tech/pricing", domain: "neon.tech", snippet: QUOTE },
        ]);
        const events = await runTurn({
          message: "What does Neon Launch cost?",
          search,
          complete: failingLlm(),
        });
        const text = doneText(events);
        return [
          check("non-empty answer", text.length > 0),
          check("contains 19 or Launch or Neon", /19|launch|neon|passage|source/i.test(text), text.slice(0, 120)),
        ];
      },
    },
    {
      id: "D03-chitchat-without-llm",
      title: "Greeting still completes when LLM is down",
      layer: "L5",
      run: async () => {
        const search = scriptedSearch();
        const events = await runTurn({ message: "hi", search, complete: failingLlm() });
        return [check("done text exists", doneText(events).length > 0 || events.some((event) => event.event === "done"))];
      },
    },
  ];
}
