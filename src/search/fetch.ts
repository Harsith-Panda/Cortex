import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isBlockedAddress, isBlockedHost } from "./ssrf";

const MAX_BYTES = Math.floor(1.5 * 1024 * 1024);
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 5_000;
const USER_AGENT = "Cortex/0.1 (local research fetch; no JS)";

const ALLOWED_TYPES = new Set([
  "text/html",
  "text/plain",
  "text/xml",
  "application/json",
  "application/xml",
  "application/xhtml+xml",
]);

export type FetchOk = {
  ok: true;
  url: string;
  status: number;
  contentType: string;
  text: string;
};

export type FetchFailure = {
  ok: false;
  url: string;
  reason: "ssrf" | "dns" | "timeout" | "too_large" | "bad_type" | "http" | "redirects";
};

export type FetchResult = FetchOk | FetchFailure;

export type FetchDeps = {
  lookupHost?: (hostname: string) => Promise<string[]>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

/** Fetches a search result URL. Redirects are checked again. JS is never run. */
export async function fetchPage(rawUrl: string, deps: FetchDeps = {}): Promise<FetchResult> {
  const lookupHost = deps.lookupHost ?? defaultLookup;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;
  let current = rawUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const guard = await guardUrl(current, lookupHost);
    if (!guard.ok) return { ok: false, url: current, reason: guard.reason };
    let response: Response;
    try {
      response = await fetchImpl(guard.url, {
        method: "GET",
        redirect: "manual",
        headers: { accept: "text/html,application/json,text/plain,application/xml", "user-agent": USER_AGENT },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const reason = isAbort(error) ? "timeout" : "http";
      return { ok: false, url: guard.url, reason };
    }
    if (isRedirect(response.status)) {
      if (hop === MAX_REDIRECTS) return { ok: false, url: guard.url, reason: "redirects" };
      const location = response.headers.get("location");
      if (!location) return { ok: false, url: guard.url, reason: "redirects" };
      try {
        current = new URL(location, guard.url).toString();
      } catch {
        return { ok: false, url: guard.url, reason: "ssrf" };
      }
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      return { ok: false, url: guard.url, reason: "http" };
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!typeAllowed(contentType)) return { ok: false, url: guard.url, reason: "bad_type" };
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > MAX_BYTES) {
      return { ok: false, url: guard.url, reason: "too_large" };
    }
    const body = await readCapped(response);
    if (!body.ok) return { ok: false, url: guard.url, reason: "too_large" };
    return { ok: true, url: guard.url, status: response.status, contentType, text: body.text };
  }
  return { ok: false, url: current, reason: "redirects" };
}

async function guardUrl(rawUrl: string, lookupHost: (hostname: string) => Promise<string[]>): Promise<
  { ok: true; url: string } | { ok: false; reason: "ssrf" | "dns" }
> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "ssrf" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "ssrf" };
  if (url.username || url.password) return { ok: false, reason: "ssrf" };
  if (isBlockedHost(url.hostname)) return { ok: false, reason: "ssrf" };
  let addresses: string[];
  try {
    addresses = isIP(url.hostname) !== 0 ? [url.hostname] : await lookupHost(url.hostname);
  } catch {
    return { ok: false, reason: "dns" };
  }
  if (addresses.length === 0 || addresses.some((address) => isBlockedAddress(address))) {
    return { ok: false, reason: "ssrf" };
  }
  return { ok: true, url: url.toString() };
}

async function defaultLookup(hostname: string): Promise<string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

async function readCapped(response: Response): Promise<{ ok: true; text: string } | { ok: false }> {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    return text.length > MAX_BYTES ? { ok: false } : { ok: true, text };
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return { ok: false };
    }
    chunks.push(value);
  }
  const buffer = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(buffer) };
}

function typeAllowed(header: string): boolean {
  const media = header.split(";")[0]?.trim().toLowerCase() ?? "";
  return ALLOWED_TYPES.has(media) || media.endsWith("+xml") || media.endsWith("+json");
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}
