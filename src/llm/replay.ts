import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ChatMessage, Transport } from "./types";
import { emptyResponse } from "./transport";

const fixtureSchema = z.object({
  key: z.string().min(1),
  status: z.number().int(),
  headers: z.record(z.string(), z.string()).default({}),
  body: z.unknown(),
});

export type ReplayFixture = z.infer<typeof fixtureSchema>;

export function replayKey(input: { model: string; messages: ChatMessage[]; stream?: boolean }): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

export function loadFixtures(dir: string): Map<string, ReplayFixture> {
  const fixtures = new Map<string, ReplayFixture>();
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return fixtures;
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const parsed = fixtureSchema.parse(JSON.parse(readFileSync(path.join(dir, name), "utf8")));
    fixtures.set(parsed.key, parsed);
  }
  return fixtures;
}

/** Serves a recorded response. It never calls the network. */
export function replayTransport(fixtures: Map<string, ReplayFixture>): Transport {
  return (request) => {
    if (request.method !== "POST" || request.body == null) {
      return Promise.resolve(emptyResponse("no_fixture"));
    }
    let payload: { model?: string; messages?: ChatMessage[]; stream?: boolean };
    try {
      payload = JSON.parse(request.body) as typeof payload;
    } catch {
      return Promise.resolve(emptyResponse("no_fixture"));
    }
    const key = replayKey({
      model: payload.model ?? "",
      messages: payload.messages ?? [],
      stream: payload.stream ?? false,
    });
    const fixture = fixtures.get(key);
    if (!fixture) return Promise.resolve(emptyResponse("no_fixture"));
    const body = typeof fixture.body === "string" ? fixture.body : JSON.stringify(fixture.body);
    return Promise.resolve({
      status: fixture.status,
      headers: fixture.headers,
      body,
    });
  };
}
