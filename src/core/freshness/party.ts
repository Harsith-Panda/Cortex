const MULTI_PART = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "com.au",
  "net.au",
  "co.in",
  "com.br",
  "co.jp",
  "co.nz",
]);

/** Vendors whose site label is not the product name. The claim stores the boolean this returns. */
const OFFICIAL: Record<string, readonly string[]> = {
  aws: ["aws.amazon.com", "amazon.com"],
  postgres: ["postgresql.org"],
};

export function registrableDomain(hostOrUrl: string): string {
  const hostname = hostnameOf(hostOrUrl);
  const labels = hostname.split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const tail = labels.slice(-2).join(".");
  if (MULTI_PART.has(tail)) return labels.slice(-3).join(".");
  return labels.slice(-2).join(".");
}

export function isFirstParty(entity: string, source: string): boolean {
  const slug = entity.toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (!slug) return false;
  const domain = registrableDomain(source);
  if (!domain) return false;
  if ((OFFICIAL[slug] ?? []).includes(domain)) return true;
  return domain.split(".")[0] === slug;
}

function hostnameOf(hostOrUrl: string): string {
  const raw = hostOrUrl.trim().toLowerCase();
  try {
    const withScheme = raw.includes("://") ? raw : `https://${raw}`;
    return new URL(withScheme).hostname.replace(/\.$/, "").replace(/^www\./, "");
  } catch {
    return raw.replace(/\.$/, "").replace(/^www\./, "");
  }
}
