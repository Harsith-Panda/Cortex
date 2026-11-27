import type { DatabaseSync } from "node:sqlite";
import { z, type ZodType } from "zod";
import type { Clock } from "../core/time/clock";
import {
  estimateMessages,
  GROQ_TPD,
  MAX_INPUT_TOKENS,
  MAX_OUTPUT_TOKENS,
} from "./budgets";
import { Limiter } from "./limiter";
import type { CallFailure, CallSuccess, ChatMessage, PriorityName, ProviderName, Transport } from "./types";
import { recordUsage, tokensUsed, utcDay } from "./usage";

export type ProviderCall = {
  provider: ProviderName;
  model: string;
  apiKey: string;
  baseUrl: string;
  messages: ChatMessage[];
  maxTokens: number;
  priority: PriorityName;
  reasoningEffort?: "low" | "medium";
  stream?: boolean;
  jsonSchema?: Record<string, unknown>;
  timeoutMs?: number;
  transport: Transport;
  limiter: Limiter;
  clock: Clock;
  db: DatabaseSync;
};

const chatResponse = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable().optional() }).optional(),
        delta: z.object({ content: z.string().nullable().optional() }).optional(),
      }),
    )
    .optional(),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
    })
    .optional(),
});

export async function completeText(call: ProviderCall): Promise<CallSuccess | CallFailure> {
  return call.limiter.exclusive(call.provider, call.model, call.priority, () => postOnce(call));
}

/** One repair retry, then stop. A 429 is never retried on the same model. */
export async function completeJson<T>(
  call: ProviderCall,
  schema: ZodType<T>,
): Promise<(CallSuccess & { value: T }) | CallFailure> {
  return call.limiter.exclusive(call.provider, call.model, call.priority, async () => {
    let messages = call.messages;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await postOnce({ ...call, messages, stream: false });
      if (!result.ok) return result;
      const value = parseJson(result.text, schema);
      if (value.ok) return { ...result, value: value.value };
      if (attempt === 1) return { ok: false, reason: "invalid_json" };
      messages = [
        ...messages,
        { role: "assistant", content: result.text },
        {
          role: "user",
          content: `Validation failed: ${value.error}. Reply with JSON only.`,
        },
      ];
    }
    return { ok: false, reason: "invalid_json" };
  });
}

function outputCap(priority: PriorityName): number {
  if (priority === "speaker") return MAX_OUTPUT_TOKENS.speaker;
  if (priority === "reader") return MAX_OUTPUT_TOKENS.reader;
  return MAX_OUTPUT_TOKENS.router;
}

async function postOnce(call: ProviderCall): Promise<CallSuccess | CallFailure> {
  if (call.apiKey.length === 0) return { ok: false, reason: "missing_key" };
  const inputTokens = estimateMessages(call.messages);
  if (inputTokens > MAX_INPUT_TOKENS) {
    return { ok: false, reason: "input_too_large" };
  }
  const maxTokens = Math.min(call.maxTokens, outputCap(call.priority));
  const needed = inputTokens + maxTokens;
  const now = call.clock.now().getTime();
  const day = utcDay(call.clock.now());
  if (call.provider === "groq" && tokensUsed(call.db, call.provider, call.model, day) + needed > GROQ_TPD) {
    return { ok: false, reason: "budget", retryAfterMs: 0 };
  }

  const acquired = call.limiter.tryAcquire(call.provider, call.model, needed, now);
  if (!acquired.ok) return { ok: false, reason: acquired.reason, retryAfterMs: acquired.retryAfterMs };

  const body: Record<string, unknown> = {
    model: call.model,
    messages: call.messages,
    max_tokens: maxTokens,
    stream: call.stream ?? false,
  };
  if (call.provider === "groq" && call.reasoningEffort) {
    body.reasoning_effort = call.reasoningEffort;
  }
  if (call.jsonSchema) {
    body.response_format = {
      type: "json_schema",
      json_schema: { name: "cortex_output", strict: true, schema: call.jsonSchema },
    };
  }

  const timeoutMs = call.timeoutMs ?? 15_000;
  const signal = AbortSignal.timeout(timeoutMs);
  const response = await call.transport({
    method: "POST",
    url: `${trimSlash(call.baseUrl)}/chat/completions`,
    headers: {
      authorization: `Bearer ${call.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal,
  });

  if (response.error === "timeout") return { ok: false, reason: "timeout" };
  if (response.error === "no_fixture") return { ok: false, reason: "no_fixture" };
  if (response.error === "network") return { ok: false, reason: "http_error", status: 0 };

  call.limiter.observe(call.provider, call.model, response.status, response.headers, call.clock.now().getTime());

  if (response.status === 429) {
    recordUsage(call.db, { provider: call.provider, model: call.model, day, requests: 1, tokensIn: 0, tokensOut: 0 });
    return { ok: false, reason: "rate_limited", status: 429, retryAfterMs: acquiredRetry(response.headers, call.clock.now().getTime()) };
  }
  if (response.status === 404) {
    recordUsage(call.db, { provider: call.provider, model: call.model, day, requests: 1, tokensIn: 0, tokensOut: 0 });
    return { ok: false, reason: "model_not_found", status: 404 };
  }
  if (response.status !== 200) {
    recordUsage(call.db, { provider: call.provider, model: call.model, day, requests: 1, tokensIn: 0, tokensOut: 0 });
    return { ok: false, reason: "http_error", status: response.status };
  }

  const text = call.stream ? parseSse(response.body) : readContent(response.body);
  if (text == null) return { ok: false, reason: "http_error", status: 200 };
  const usage = readUsageCounts(response.body, inputTokens, estimateMessages([{ content: text }]));
  recordUsage(call.db, {
    provider: call.provider,
    model: call.model,
    day,
    requests: 1,
    tokensIn: usage.tokensIn,
    tokensOut: usage.tokensOut,
  });
  return {
    ok: true,
    text,
    provider: call.provider,
    model: call.model,
    tokensIn: usage.tokensIn,
    tokensOut: usage.tokensOut,
  };
}

function parseJson<T>(text: string, schema: ZodType<T>): { ok: true; value: T } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "response was not JSON" };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((issue) => issue.message).join("; ") };
  }
  return { ok: true, value: parsed.data };
}

function readContent(body: string): string | null {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return null;
  }
  const parsed = chatResponse.safeParse(raw);
  if (!parsed.success) return null;
  return parsed.data.choices?.[0]?.message?.content ?? "";
}

function parseSse(body: string): string | null {
  let text = "";
  let sawData = false;
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const data = trimmed.slice(5).trim();
    if (data === "[DONE]") break;
    sawData = true;
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      return null;
    }
    const parsed = chatResponse.safeParse(raw);
    if (!parsed.success) return null;
    text += parsed.data.choices?.[0]?.delta?.content ?? "";
  }
  return sawData ? text : null;
}

function readUsageCounts(body: string, fallbackIn: number, fallbackOut: number): { tokensIn: number; tokensOut: number } {
  try {
    const parsed = chatResponse.safeParse(JSON.parse(body));
    if (!parsed.success) return { tokensIn: fallbackIn, tokensOut: fallbackOut };
    return {
      tokensIn: parsed.data.usage?.prompt_tokens ?? fallbackIn,
      tokensOut: parsed.data.usage?.completion_tokens ?? fallbackOut,
    };
  } catch {
    return { tokensIn: fallbackIn, tokensOut: fallbackOut };
  }
}

function acquiredRetry(headers: Record<string, string>, now: number): number {
  const raw = headers["retry-after"];
  if (raw == null) return 0;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const when = Date.parse(raw);
  if (Number.isNaN(when)) return 0;
  return Math.max(0, when - now);
}

function trimSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

export const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
export const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
