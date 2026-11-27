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
};

/** Booleans only. Key material never leaves the process. */
export function healthBody(env: Env): HealthBody {
  return {
    ok: true,
    mode: env.CORTEX_MODE,
    providers: {
      groq: env.GROQ_API_KEY.length > 0,
      tavily: env.TAVILY_API_KEY.length > 0,
      gemini: env.GEMINI_API_KEY.length > 0,
      exa: env.EXA_API_KEY.length > 0,
    },
  };
}

export function providerSummary(env: Env): string {
  const names = Object.entries(healthBody(env).providers)
    .filter(([, present]) => present)
    .map(([name]) => name);
  return names.length > 0 ? names.join(",") : "none";
}
