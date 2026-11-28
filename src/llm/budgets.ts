/** Free-tier caps from LIMITS.md. Quotas are per model. */
export const GROQ_RPM = 30;
export const GROQ_TPM = 8_000;
export const GROQ_TPD = 200_000;
/** Requests per model per day. LIMITS.md: 1,000 RPD on the free Groq models. */
export const GROQ_RPD = 1_000;
export const MAX_INPUT_TOKENS = 3_500;
export const MAX_OUTPUT_TOKENS = {
  speaker: 1_000,
  router: 600,
  reader: 600,
} as const;

export const BREAKER_FALLBACK_MS = 30_000;
export const MAX_RESPONSE_BYTES = 1_000_000;

/** chars/3.5. Reasoning tokens are counted later as output, so this is only the prompt. */
export function estimateTokens(text: string): number {
  if (text.length === 0) return 0;
  return Math.ceil(text.length / 3.5);
}

export function estimateMessages(messages: { content: string }[]): number {
  return estimateTokens(messages.map((message) => message.content).join("\n"));
}
