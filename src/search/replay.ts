import type { FetchDeps } from "./fetch";
import type { SearchClient } from "./tavily";

/** Recorded pages and an empty search. Replay never opens a socket. */
export function replaySearchClient(): SearchClient {
  return {
    async search() {
      return { ok: true, hits: [], cached: true, creditsUsed: 0 };
    },
  };
}

export function replayFetchDeps(pages: Record<string, string>): FetchDeps {
  return {
    lookupHost: async () => ["1.1.1.1"],
    fetchImpl: async (input, init) => {
      const url = new URL(String(input)).href.replace(/\/$/, "");
      const body = pages[url] ?? pages[String(input)];
      const headers = init?.headers as Record<string, string> | undefined;
      if (!body) return new Response("missing", { status: 404, headers: { "content-type": "text/plain" } });
      if (headers?.["if-none-match"] === '"demo"') return new Response(null, { status: 304, headers: { etag: '"demo"' } });
      return new Response(body, { status: 200, headers: { "content-type": "text/html", etag: '"demo"' } });
    },
  };
}
