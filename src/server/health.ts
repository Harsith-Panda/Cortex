import type { DatabaseSync } from "node:sqlite";
import { GROQ_RPD, GROQ_TPD } from "../llm/budgets";
import { readUsage, utcDay } from "../llm/usage";
import type { Env } from "./env";

export type ModelQuota = {
  model: string;
  requests: number;
  tokensIn: number;
  tokensOut: number;
  rpdLeft: number;
  tpdLeft: number;
};

export type HealthBody = {
  ok: true;
  mode: Env["CORTEX_MODE"];
  providers: {
    groq: boolean;
    tavily: boolean;
    gemini: boolean;
    exa: boolean;
  };
  setup: {
    ready: boolean;
    missing: string[];
  };
  quotas: {
    tavilyCreditsToday: number;
    searchCap: number;
    searchLeft: number;
    rpd: number;
    tpd: number;
    models: ModelQuota[];
  };
  models: {
    router: string;
    reader: string;
    speaker: string;
  };
  demoTimeZone: string;
};

/** Booleans and counts only. Key material never leaves the process. */
export function healthBody(env: Env, db?: DatabaseSync, now = new Date()): HealthBody {
  const missing = [
    env.GROQ_API_KEY.length === 0 ? "GROQ_API_KEY" : "",
    env.TAVILY_API_KEY.length === 0 ? "TAVILY_API_KEY" : "",
  ].filter((key) => key.length > 0);
  const day = utcDay(now);
  const credits = db ? readUsage(db, "tavily", "basic", day).requests : 0;
  const names = [env.CORTEX_MODEL_ROUTER, env.CORTEX_MODEL_READER, env.CORTEX_MODEL_SPEAKER];
  const models = [...new Set(names)].map((model) => {
    const row = db ? readUsage(db, "groq", model, day) : { requests: 0, tokensIn: 0, tokensOut: 0 };
    const tokens = row.tokensIn + row.tokensOut;
    return {
      model,
      requests: row.requests,
      tokensIn: row.tokensIn,
      tokensOut: row.tokensOut,
      rpdLeft: Math.max(0, GROQ_RPD - row.requests),
      tpdLeft: Math.max(0, GROQ_TPD - tokens),
    };
  });
  return {
    ok: true,
    mode: env.CORTEX_MODE,
    providers: {
      groq: env.GROQ_API_KEY.length > 0,
      tavily: env.TAVILY_API_KEY.length > 0,
      gemini: env.GEMINI_API_KEY.length > 0,
      exa: env.EXA_API_KEY.length > 0,
    },
    setup: { ready: missing.length === 0, missing },
    quotas: {
      tavilyCreditsToday: credits,
      searchCap: env.SEARCH_DAILY_CREDITS,
      searchLeft: Math.max(0, env.SEARCH_DAILY_CREDITS - credits),
      rpd: GROQ_RPD,
      tpd: GROQ_TPD,
      models,
    },
    models: {
      router: env.CORTEX_MODEL_ROUTER,
      reader: env.CORTEX_MODEL_READER,
      speaker: env.CORTEX_MODEL_SPEAKER,
    },
    demoTimeZone: env.USER_TIMEZONE,
  };
}

export function providerSummary(env: Env): string {
  const names = Object.entries(healthBody(env).providers)
    .filter(([, present]) => present)
    .map(([name]) => name);
  return names.length > 0 ? names.join(",") : "none";
}
