export type ProviderName = "groq" | "gemini";

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type PriorityName = "speaker" | "router" | "reader" | "background";

export const PRIORITY: Record<PriorityName, number> = {
  speaker: 0,
  router: 1,
  reader: 2,
  background: 3,
};

export type HttpRequest = {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
};

export type HttpResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
  error?: "timeout" | "network" | "no_fixture";
};

export type Transport = (request: HttpRequest) => Promise<HttpResponse>;

export type FailureReason =
  | "rate_limited"
  | "http_error"
  | "timeout"
  | "budget"
  | "breaker_open"
  | "invalid_json"
  | "input_too_large"
  | "no_fixture"
  | "model_not_found"
  | "missing_key";

export type CallFailure = {
  ok: false;
  reason: FailureReason;
  status?: number;
  retryAfterMs?: number;
};

export type CallSuccess = {
  ok: true;
  text: string;
  provider: ProviderName;
  model: string;
  tokensIn: number;
  tokensOut: number;
};
