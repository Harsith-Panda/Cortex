import { readFileSync } from "node:fs";
import { z } from "zod";

/**
 * Every key the process is allowed to read from the environment.
 * tests/env.test.ts fails if this list and .env.example drift apart.
 */
export const envSchema = z.object({
  GROQ_API_KEY: z.string().default(""),
  TAVILY_API_KEY: z.string().default(""),
  GEMINI_API_KEY: z.string().default(""),
  EXA_API_KEY: z.string().default(""),
  CORTEX_MODEL_ROUTER: z.string().min(1).default("openai/gpt-oss-20b"),
  CORTEX_MODEL_READER: z.string().min(1).default("openai/gpt-oss-20b"),
  CORTEX_MODEL_SPEAKER: z.string().min(1).default("openai/gpt-oss-120b"),
  CORTEX_MODEL_GROQ_SPARE: z.string().min(1).default("qwen/qwen3.8-27b"),
  CORTEX_MODEL_GEMINI_FALLBACK: z.string().default(""),
  CORTEX_MODEL_GEMINI_BULK: z.string().default(""),
  HOST: z
    .enum(["127.0.0.1", "localhost", "0.0.0.0"])
    .default("127.0.0.1")
    .transform((host) => (host === "localhost" ? "127.0.0.1" : host)),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DB_PATH: z.string().min(1).default("./data/cortex.db"),
  /**
   * Soft cap on live SQLite bytes (pages in use, not file size). Oldest non-seeded turns are
   * dropped when exceeded. 0 = off. Default ~350 MB leaves headroom on a 0.5 GB Railway volume.
   */
  DB_MAX_BYTES: z.coerce.number().int().min(0).max(500_000_000).default(350_000_000),
  USER_TIMEZONE: z
    .string()
    .min(1)
    .default("Asia/Kolkata")
    .refine((timeZone) => {
      try {
        Intl.DateTimeFormat("en-US", { timeZone });
        return true;
      } catch {
        return false;
      }
    }, "USER_TIMEZONE must be an IANA time zone"),
  CORTEX_SEED: z.enum(["0", "1"]).default("1"),
  CORTEX_MODE: z.enum(["live", "replay"]).default("live"),
  CORTEX_DEBUG: z.enum(["0", "1"]).default("0"),
  SEARCH_DAILY_CREDITS: z.coerce.number().int().min(1).max(1_000).default(250),
});

export type Env = z.infer<typeof envSchema>;

/** Node runtime knobs. They are not app secrets and stay out of .env.example. */
export const RUNTIME_ENV_ALLOWLIST = ["NODE_ENV"] as const;

export function keysInEnvExample(text: string): string[] {
  const keys: string[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    keys.push(trimmed.slice(0, eq).trim());
  }
  return keys;
}

export function envExampleKeys(path = ".env.example"): string[] {
  return keysInEnvExample(readFileSync(path, "utf8"));
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((issue) => {
      const path = issue.path.join(".");
      return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
    });
    throw new Error(`Invalid environment\n${lines.join("\n")}`);
  }
  return parsed.data;
}
