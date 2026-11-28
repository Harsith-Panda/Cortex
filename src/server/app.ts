import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import express, { type Express } from "express";
import { z } from "zod";
import { createServer as createViteServer } from "vite";
import { deleteThread } from "../core/ledger/delete";
import { listThreadTurns, listThreads, latestClaims } from "../core/ledger/list";
import { pruneLedgerIfNeeded } from "../core/ledger/prune";
import { publicRow, toRow } from "../core/orchestrator/rows";
import type { Clock } from "../core/time/clock";
import type { TurnInput } from "../core/orchestrator/turn";
import { encodeEvent, type CortexEvent } from "../shared/events";
import type { Env } from "./env";
import { healthBody } from "./health";
import { securityHeaders } from "./security";
import { DEMO_THREAD } from "./demo";

export type ClientMode = "vite" | "static" | "none";

export type AppContext = {
  db: DatabaseSync;
  clock: Clock;
  handle: (input: TurnInput) => AsyncGenerator<CortexEvent>;
};

const chatBody = z.object({
  message: z.string().trim().min(1).max(4_000),
  threadId: z.string().trim().min(1).max(80).optional(),
  timeZone: z.string().trim().min(1).max(80).optional(),
  /** Edit: rewind the thread from this user turn, drop later memory, then answer the new message. */
  replaceTurnId: z.number().int().positive().optional(),
});

export async function createApp(env: Env, client: ClientMode, ctx?: AppContext): Promise<Express> {
  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders(client === "vite"));
  app.use(express.json({ limit: "64kb" }));

  app.get("/api/health", (_req, res) => {
    res.json(healthBody(env, ctx?.db, ctx?.clock.now()));
  });

  /** Ledger thread index (facts live here). The UI thread *list* is browser-local; this is for demo import / recovery. */
  app.get("/api/threads", (_req, res) => {
    res.json({ threads: ctx ? listThreads(ctx.db) : [] });
  });

  app.get("/api/threads/:id", (req, res) => {
    if (!ctx) {
      res.json({ turns: [] });
      return;
    }
    res.json({ turns: listThreadTurns(ctx.db, String(req.params.id)) });
  });

  app.delete("/api/threads/:id", (req, res) => {
    if (!ctx) {
      res.status(503).json({ ok: false, message: "Ledger is not ready." });
      return;
    }
    const threadId = String(req.params.id).trim();
    if (!threadId || threadId.length > 80) {
      res.status(400).json({ ok: false, message: "Thread id is invalid." });
      return;
    }
    const result = deleteThread(ctx.db, threadId);
    res.json({ ok: true, ...result });
  });

  app.get("/api/ledger", (req, res) => {
    const thread = typeof req.query.thread === "string" ? req.query.thread : "*";
    if (!ctx) {
      res.json({ claims: [] });
      return;
    }
    const now = ctx.clock.now();
    const claims = latestClaims(ctx.db, thread, 50)
      .map((claim) => {
        const row = publicRow(toRow(claim, "", now, env.USER_TIMEZONE));
        const attention = (row.age ?? 0) >= 1 || row.zone === "red" || row.verdict === "unverifiable" || row.verdict === "gone";
        return { ...row, attention };
      })
      .sort((a, b) => (b.age ?? 0) - (a.age ?? 0) || a.entity.localeCompare(b.entity));
    res.json({ claims });
  });

  app.post("/api/chat", async (req, res) => {
    const parsed = chatBody.safeParse(req.body);
    if (!parsed.success || !ctx) {
      res.status(parsed.success ? 503 : 400).json({ ok: false, message: parsed.success ? "Chat is not ready." : "Message is invalid." });
      return;
    }
    const timeZone = validZone(parsed.data.timeZone) ? parsed.data.timeZone! : env.USER_TIMEZONE;
    res.setHeader("content-type", "text/event-stream; charset=utf-8");
    res.setHeader("cache-control", "no-cache");
    res.setHeader("connection", "keep-alive");
    res.flushHeaders();
    const input: TurnInput = {
      message: parsed.data.message,
      threadId: parsed.data.threadId ?? DEMO_THREAD,
      timeZone,
      replaceTurnId: parsed.data.replaceTurnId,
    };
    try {
      for await (const event of ctx.handle(input)) {
        res.write(encodeEvent(event));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Turn failed.";
      res.write(encodeEvent({ event: "error", message }));
    }
    res.end();
    const db = ctx.db;
    setImmediate(() => {
      try {
        pruneLedgerIfNeeded(db, env.DB_PATH, env.DB_MAX_BYTES);
      } catch (error) {
        console.error("Ledger prune failed", error);
      }
    });
  });

  if (client === "vite") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else if (client === "static") {
    const dist = path.resolve("dist");
    app.use(express.static(dist, { index: false }));
    app.use((req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        next();
        return;
      }
      if (req.path.startsWith("/api/")) {
        next();
        return;
      }
      res.sendFile(path.join(dist, "index.html"), (err) => {
        if (err) next();
      });
    });
  }

  return app;
}

function validZone(timeZone: string | undefined): boolean {
  if (!timeZone) return false;
  try {
    Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}
