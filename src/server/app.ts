import path from "node:path";
import express, { type Express } from "express";
import { createServer as createViteServer } from "vite";
import type { Env } from "./env";
import { healthBody } from "./health";
import { securityHeaders } from "./security";

export type ClientMode = "vite" | "static" | "none";

export async function createApp(env: Env, client: ClientMode): Promise<Express> {
  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders(client === "vite"));
  app.use(express.json({ limit: "64kb" }));

  app.get("/api/health", (_req, res) => {
    res.json(healthBody(env));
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
