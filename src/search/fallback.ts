import type { SearchClient, SearchQuery, SearchResult } from "./tavily";

/** Try the primary provider. On credits, HTTP failure, or a missing key, try the second. */
export function withFallback(primary: SearchClient, secondary: SearchClient | null): SearchClient {
  return {
    async search(query: SearchQuery): Promise<SearchResult> {
      const first = await primary.search(query);
      if (first.ok || !secondary) return first;
      if (first.reason !== "credits" && first.reason !== "http" && first.reason !== "missing_key") return first;
      const second = await secondary.search(query);
      if (!second.ok) return first;
      return second;
    },
  };
}
