import type { NextFunction, Request, Response } from "express";

/**
 * Vite's dev client injects a preamble and opens a websocket, so the dev
 * policy allows inline scripts and the loopback websocket. Production files
 * are bundled, so scripts stay same-origin. Inline styles stay allowed because
 * the UI library sets style attributes.
 */
export function contentSecurityPolicy(dev: boolean): string {
  const scriptSrc = dev ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'";
  const connectSrc = dev
    ? "connect-src 'self' ws://127.0.0.1:* ws://localhost:* http://127.0.0.1:* http://localhost:*"
    : "connect-src 'self'";
  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    connectSrc,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join("; ");
}

export function securityHeaders(dev: boolean) {
  return function securityHeadersMiddleware(_req: Request, res: Response, next: NextFunction) {
    res.setHeader("Content-Security-Policy", contentSecurityPolicy(dev));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    next();
  };
}
