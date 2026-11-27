import { MAX_RESPONSE_BYTES } from "./budgets";
import type { HttpResponse, Transport } from "./types";

export function fetchTransport(fetchImpl: typeof fetch = fetch): Transport {
  return async (request) => {
    try {
      const response = await fetchImpl(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        signal: request.signal,
      });
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      const length = Number(headers["content-length"] ?? 0);
      if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) {
        return { status: response.status, headers, body: "", error: "network" };
      }
      const body = await readCapped(response, request.signal);
      return { status: response.status, headers, body };
    } catch (error) {
      if (isAbort(error)) return { status: 0, headers: {}, body: "", error: "timeout" };
      return { status: 0, headers: {}, body: "", error: "network" };
    }
  };
}

async function readCapped(response: Response, signal: AbortSignal): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    if (signal.aborted) {
      await reader.cancel();
      throw new DOMException("aborted", "AbortError");
    }
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      return "";
    }
    chunks.push(value);
  }
  const buffer = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(buffer);
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

export function emptyResponse(error: HttpResponse["error"]): HttpResponse {
  return { status: 0, headers: {}, body: "", error };
}
