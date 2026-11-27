export type SearchHit = {
  url: string;
  title: string;
  snippet: string;
  domain: string;
};

/** Affiliate and listicle hosts. Official pages keep their original order ahead of these. */
const DOWNRANKED = [
  "anrdoezrs.net",
  "tkqlhce.com",
  "jdoqocy.com",
  "shareasale.com",
  "clickbank.net",
  "impact.com",
  "skimresources.com",
];

export function rankHits(hits: SearchHit[]): SearchHit[] {
  return hits
    .map((hit, index) => ({ hit, index, down: isDownranked(hit.domain) }))
    .sort((a, b) => Number(a.down) - Number(b.down) || a.index - b.index)
    .map((item) => item.hit);
}

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function isDownranked(domain: string): boolean {
  return DOWNRANKED.some((host) => domain === host || domain.endsWith(`.${host}`));
}
