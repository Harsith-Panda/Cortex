import { z } from "zod";
import type { Transport } from "./types";

const modelList = z.object({
  data: z.array(z.object({ id: z.string() })),
});

/** Non-fatal startup check. A missing id is a warning, not a crash. */
export async function missingModelIds(
  transport: Transport,
  baseUrl: string,
  apiKey: string,
  ids: string[],
): Promise<{ ok: true; missing: string[] } | { ok: false; reason: "http_error" | "invalid_json"; status?: number }> {
  const root = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const response = await transport({
    method: "GET",
    url: `${root}/models`,
    headers: { authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (response.error || response.status !== 200) {
    return { ok: false, reason: "http_error", status: response.status };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(response.body);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  const parsed = modelList.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid_json" };
  const known = new Set(parsed.data.data.map((model) => model.id));
  return { ok: true, missing: ids.filter((id) => id.length > 0 && !known.has(id)) };
}
