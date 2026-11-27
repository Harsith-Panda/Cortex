import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

type Page = {
  body: string;
  etag: string;
  lastModified: string;
};

/** Local pages a test can edit between turns. ETag changes when the body changes. */
export type FixtureServer = {
  url: string;
  set(pathname: string, html: string): void;
  close(): Promise<void>;
};

export function startFixtureServer(): Promise<FixtureServer> {
  const pages = new Map<string, Page>();
  const server = createServer((request, response) => handle(pages, request, response));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Fixture server did not bind"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        set(pathname, html) {
          const path = pathname.startsWith("/") ? pathname : `/${pathname}`;
          const etag = `"${createHash("sha256").update(html).digest("hex")}"`;
          pages.set(path, { body: html, etag, lastModified: new Date().toUTCString() });
        },
        close: () => new Promise((done, fail) => {
          server.close((error) => (error ? fail(error) : done()));
        }),
      });
    });
  });
}

function handle(pages: Map<string, Page>, request: IncomingMessage, response: ServerResponse): void {
  const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  const page = pages.get(path);
  if (!page) {
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("missing");
    return;
  }
  const validators = request.headers["if-none-match"];
  const matches = typeof validators === "string" && validators.split(",").some((part) => part.trim() === page.etag);
  if (matches) {
    response.writeHead(304, { etag: page.etag, "last-modified": page.lastModified, "cache-control": "no-cache" });
    response.end();
    return;
  }
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    etag: page.etag,
    "last-modified": page.lastModified,
    "cache-control": "no-cache",
  });
  response.end(page.body);
}
