import { z } from "zod";
import { domainOf, rankHits } from "./rank";
import type { SearchClient, SearchQuery, SearchResult } from "./tavily";

const EXA_URL = "https://api.exa.ai/search";

const hitSchema = z.object({
  url: z.string().url(),
  title: z.string().optional().default(""),
  text: z.string().optional().default(""),
});

const responseSchema = z.object({
  results: z.array(z.unknown()).optional().default([]),
});

/** Optional second search provider. Same interface as Tavily, used when Tavily cannot answer. */
export function createExaClient(options: {
  apiKey: string;
  fetchImpl?: typeof fetch;
  endpoint?: string;
}): SearchClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = options.endpoint ?? EXA_URL;
  return {
    async search(query: SearchQuery): Promise<SearchResult> {
      if (options.apiKey.length === 0) return { ok: false, reason: "missing_key", creditsUsed: 0 };
      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "x-api-key": options.apiKey, "content-type": "application/json" },
          body: JSON.stringify({
            query: query.query,
            numResults: 5,
            contents: { text: { maxCharacters: 800 } },
          }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        return { ok: false, reason: "http", creditsUsed: 0 };
      }
      if (!response.ok) return { ok: false, reason: "http", creditsUsed: 0 };
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        return { ok: false, reason: "invalid", creditsUsed: 0 };
      }
      const parsed = responseSchema.safeParse(payload);
      if (!parsed.success) return { ok: false, reason: "invalid", creditsUsed: 0 };
      const hits = rankHits(
        parsed.data.results.flatMap((item) => {
          const hit = hitSchema.safeParse(item);
          if (!hit.success) return [];
          return [{ url: hit.data.url, title: hit.data.title, snippet: hit.data.text, domain: domainOf(hit.data.url) }];
        }),
      );
      return { ok: true, hits, cached: false, creditsUsed: 0 };
    },
  };
}
