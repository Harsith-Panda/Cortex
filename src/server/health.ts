import type { DatabaseSync } from "node:sqlite";
import { readUsage, utcDay } from "../llm/usage";
import type { Env } from "./env";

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
    quotas: { tavilyCreditsToday: credits },
    demoTimeZone: env.USER_TIMEZONE,
  };
}

export function providerSummary(env: Env): string {
  const names = Object.entries(healthBody(env).providers)
    .filter(([, present]) => present)
    .map(([name]) => name);
  return names.length > 0 ? names.join(",") : "none";
}
