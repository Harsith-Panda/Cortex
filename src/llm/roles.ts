import type { DatabaseSync } from "node:sqlite";
import type { ZodType } from "zod";
import type { Clock } from "../core/time/clock";
import type { Env } from "../server/env";
import { MAX_OUTPUT_TOKENS } from "./budgets";
import { completeJson, completeText, GEMINI_BASE_URL, GROQ_BASE_URL, type ProviderCall } from "./client";
import { Limiter } from "./limiter";
import type { CallFailure, CallSuccess, ChatMessage, PriorityName, ProviderName, Transport } from "./types";

export type RoleName = "router" | "reader" | "speaker";

export type RoleSuccess = CallSuccess & { degraded: false; value?: unknown };
export type RoleFallback = {
  ok: true;
  degraded: true;
  text: string;
  reason: CallFailure["reason"];
};
export type RoleStop = { ok: false; reason: "use_heuristics" | "unverifiable" | CallFailure["reason"]; cause: CallFailure["reason"] };

type Step = {
  provider: ProviderName;
  model: string;
  apiKey: string;
  baseUrl: string;
  maxTokens: number;
  reasoningEffort?: "low" | "medium";
};

export async function runRole(args: {
  role: RoleName;
  env: Env;
  allowGemini: boolean;
  messages: ChatMessage[];
  transport: Transport;
  limiter: Limiter;
  clock: Clock;
  db: DatabaseSync;
  fallbackText?: string;
  schema?: ZodType<unknown>;
  jsonSchema?: Record<string, unknown>;
  timeoutMs?: number;
  endpoints?: { groq: string; gemini: string };
}): Promise<RoleSuccess | RoleFallback | RoleStop> {
  const endpoints = args.endpoints ?? { groq: GROQ_BASE_URL, gemini: GEMINI_BASE_URL };
  const steps = stepsFor(args.role, args.env, args.allowGemini, endpoints);
  let last: CallFailure = { ok: false, reason: "http_error", status: 0 };

  for (const step of steps) {
    const call: ProviderCall = {
      ...step,
      messages: args.messages,
      priority: args.role,
      stream: false,
      jsonSchema: args.jsonSchema,
      timeoutMs: args.timeoutMs,
      transport: args.transport,
      limiter: args.limiter,
      clock: args.clock,
      db: args.db,
    };
    const result = args.schema ? await completeJson(call, args.schema) : await completeText(call);
    if (result.ok) return { ...result, degraded: false };
    last = result;
    if (result.reason === "invalid_json" || result.reason === "input_too_large") break;
  }

  if (args.role === "speaker") {
    return { ok: true, degraded: true, text: args.fallbackText ?? "", reason: last.reason };
  }
  if (args.role === "reader") return { ok: false, reason: "unverifiable", cause: last.reason };
  return { ok: false, reason: "use_heuristics", cause: last.reason };
}

function stepsFor(
  role: RoleName,
  env: Env,
  allowGemini: boolean,
  endpoints: { groq: string; gemini: string },
): Step[] {
  const groqKey = env.GROQ_API_KEY;
  const effort = role === "speaker" ? "medium" : "low";
  const maxTokens = MAX_OUTPUT_TOKENS[role];
  const groqModels =
    role === "speaker"
      ? [env.CORTEX_MODEL_SPEAKER, env.CORTEX_MODEL_GROQ_SPARE]
      : [role === "router" ? env.CORTEX_MODEL_ROUTER : env.CORTEX_MODEL_READER, env.CORTEX_MODEL_GROQ_SPARE];
  const steps: Step[] = unique(groqModels).map((model) => ({
    provider: "groq",
    model,
    apiKey: groqKey,
    baseUrl: endpoints.groq,
    maxTokens,
    reasoningEffort: effort as "low" | "medium",
  }));

  if (allowGemini && env.GEMINI_API_KEY.length > 0) {
    const geminiModel = role === "speaker" ? env.CORTEX_MODEL_GEMINI_FALLBACK : geminiReaderModel(env);
    if (geminiModel.length > 0) {
      steps.push({
        provider: "gemini",
        model: geminiModel,
        apiKey: env.GEMINI_API_KEY,
        baseUrl: endpoints.gemini,
        maxTokens,
      });
    }
  }
  return steps;
}

function geminiReaderModel(env: Env): string {
  return env.CORTEX_MODEL_GEMINI_BULK || env.CORTEX_MODEL_GEMINI_FALLBACK;
}

function unique(ids: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export type { PriorityName };
