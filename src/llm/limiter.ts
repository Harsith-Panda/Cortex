import { BREAKER_FALLBACK_MS, GROQ_RPM, GROQ_TPM } from "./budgets";
import { PRIORITY, type PriorityName } from "./types";

export type AcquireResult =
  | { ok: true }
  | { ok: false; reason: "budget" | "breaker_open" | "model_not_found"; retryAfterMs: number };

type Bucket = {
  windowStart: number;
  requests: number;
  tokens: number;
  remainingRequests: number | null;
  remainingTokens: number | null;
  resetMs: number | null;
  openUntil: number;
  missing: boolean;
};

type Job = {
  priority: number;
  run: () => Promise<void>;
};

/**
 * Per-model minute window. A call that does not fit returns immediately.
 * Sleeping for retry-after would blow the latency budget, so the caller falls through.
 */
export class Limiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly lanes = new Map<string, { queue: Job[]; pumping: boolean; running: boolean }>();

  tryAcquire(provider: string, model: string, tokens: number, now: number): AcquireResult {
    const bucket = this.bucket(provider, model);
    if (bucket.missing) return { ok: false, reason: "model_not_found", retryAfterMs: 0 };
    if (now < bucket.openUntil) {
      return { ok: false, reason: "breaker_open", retryAfterMs: bucket.openUntil - now };
    }
    this.roll(bucket, now);
    const requestsLeft = bucket.remainingRequests ?? GROQ_RPM - bucket.requests;
    const tokensLeft = bucket.remainingTokens ?? GROQ_TPM - bucket.tokens;
    if (requestsLeft <= 0 || tokensLeft < tokens) {
      return { ok: false, reason: "budget", retryAfterMs: bucket.resetMs ?? this.untilRoll(bucket, now) };
    }
    bucket.requests += 1;
    bucket.tokens += tokens;
    if (bucket.remainingRequests != null) bucket.remainingRequests -= 1;
    if (bucket.remainingTokens != null) bucket.remainingTokens -= tokens;
    return { ok: true };
  }

  /** 429 and 5xx open the breaker. 404 marks the model missing so we do not call it again. */
  observe(provider: string, model: string, status: number, headers: Record<string, string>, now: number): void {
    const bucket = this.bucket(provider, model);
    const remainingTokens = numberHeader(headers, "x-ratelimit-remaining-tokens");
    const remainingRequests = numberHeader(headers, "x-ratelimit-remaining-requests");
    const reset = durationMs(header(headers, "x-ratelimit-reset-tokens"), now);
    if (remainingTokens != null) bucket.remainingTokens = remainingTokens;
    if (remainingRequests != null) bucket.remainingRequests = remainingRequests;
    if (reset != null) bucket.resetMs = reset;

    if (status === 404) {
      bucket.missing = true;
      return;
    }
    if (status === 429 || status >= 500) {
      const retry = durationMs(header(headers, "retry-after"), now) ?? BREAKER_FALLBACK_MS;
      bucket.openUntil = now + retry;
    }
  }

  /** Same-model calls run one at a time, highest priority first. Different models do not share a lane. */
  exclusive<T>(provider: string, model: string, priority: PriorityName, task: () => Promise<T>): Promise<T> {
    const key = `${provider}:${model}`;
    const lane = this.lanes.get(key) ?? { queue: [], pumping: false, running: false };
    this.lanes.set(key, lane);
    return new Promise<T>((resolve, reject) => {
      lane.queue.push({
        priority: PRIORITY[priority],
        run: () => task().then(resolve, reject),
      });
      this.pump(lane);
    });
  }

  private pump(lane: { queue: Job[]; pumping: boolean; running: boolean }): void {
    if (lane.pumping || lane.running) return;
    lane.pumping = true;
    queueMicrotask(() => {
      lane.pumping = false;
      if (lane.running) return;
      lane.queue.sort((a, b) => a.priority - b.priority);
      const next = lane.queue.shift();
      if (!next) return;
      lane.running = true;
      void next.run().finally(() => {
        lane.running = false;
        this.pump(lane);
      });
    });
  }

  private bucket(provider: string, model: string): Bucket {
    const key = `${provider}:${model}`;
    const existing = this.buckets.get(key);
    if (existing) return existing;
    const created: Bucket = {
      windowStart: 0,
      requests: 0,
      tokens: 0,
      remainingRequests: null,
      remainingTokens: null,
      resetMs: null,
      openUntil: 0,
      missing: false,
    };
    this.buckets.set(key, created);
    return created;
  }

  private roll(bucket: Bucket, now: number): void {
    if (bucket.windowStart === 0) {
      bucket.windowStart = now;
      return;
    }
    if (now - bucket.windowStart < 60_000) return;
    bucket.windowStart = now;
    bucket.requests = 0;
    bucket.tokens = 0;
    bucket.remainingRequests = null;
    bucket.remainingTokens = null;
    bucket.resetMs = null;
  }

  private untilRoll(bucket: Bucket, now: number): number {
    if (bucket.windowStart === 0) return 0;
    return Math.max(0, 60_000 - (now - bucket.windowStart));
  }
}

function header(headers: Record<string, string>, name: string): string | null {
  return headers[name] ?? headers[name.toLowerCase()] ?? null;
}

function numberHeader(headers: Record<string, string>, name: string): number | null {
  const raw = header(headers, name);
  if (raw == null) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/** Groq sends retry-after as seconds, and reset headers as `7s` or `1m30s`. */
export function durationMs(raw: string | null, now: number): number | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed) * 1000;
  const asDate = Date.parse(trimmed);
  if (!Number.isNaN(asDate)) return Math.max(0, asDate - now);
  const match = /^(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(trimmed);
  if (!match || (match[1] == null && match[2] == null)) return null;
  return (Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0)) * 1000;
}
