// V0.6 #62 public sites Worker (option A in docs/V0.6-hosting.md). Offline
// code only: no Worker, binding, route or deployment exists for it, and each
// needs founder approval.
//
// Trust boundary: this Worker serves hostile customer HTML on its own origin.
// It is bound only to the public projection database (PUBLIC), never to the
// Studio database, AI, assets or secrets. It answers GET/HEAD on
// /<site_id> only, never reads or sets cookies, and every response carries
// the same no-store and isolation headers. This file and everything it
// imports must stay free of write statements (tests/sites-worker.test.mjs).
//
// Capacity: a request counts against the account-wide Workers quota once
// this Worker is invoked, so nothing here protects Studio headroom. That
// needs a control in front of invocation (LW62-CAPACITY-01/02).
import { SITE_CSP } from "./site-csp.mjs";

// The site address (publication.mjs): a DNS-label-safe name.
const SITE = /^(?=.{3,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const PUBLIC_HEADERS = Object.freeze({
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
});

const plain = (body, status, extra = {}) =>
  new Response(body, {
    status,
    headers: {
      ...PUBLIC_HEADERS,
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      ...extra,
    },
  });

// Reads the projection only. `projection.first(sql, params)` returns a row or
// null; a Workers D1 binding is wrapped by d1Reader() below.
export async function servePublic(projection, siteId, csp = SITE_CSP) {
  if (typeof siteId !== "string" || !SITE.test(siteId)) return plain("Not found", 404);
  const row = await projection.first("SELECT state, html FROM public_sites WHERE site_id = ?1", [
    siteId,
  ]);
  if (!row) return plain("Not found", 404);
  if (row.state !== "live" || typeof row.html !== "string") return plain("Gone", 410);
  return new Response(row.html, {
    status: 200,
    headers: {
      ...PUBLIC_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": csp,
    },
  });
}

export const d1Reader = (d1) => ({
  async first(sql, params = []) {
    return (
      (await d1
        .prepare(sql)
        .bind(...params)
        .first()) ?? null
    );
  },
});

export default {
  async fetch(request, env) {
    const method = request.method;
    if (method !== "GET" && method !== "HEAD")
      return plain("Method not allowed", 405, { Allow: "GET, HEAD" });
    const url = new URL(request.url);
    const match = url.pathname.match(/^\/([^/]+)$/);
    if (!match || url.search) return plain("Not found", 404);
    if (!env?.PUBLIC || typeof env.PUBLIC.prepare !== "function") return plain("Unavailable", 503);
    let response;
    try {
      response = await servePublic(d1Reader(env.PUBLIC), match[1]);
    } catch {
      // Never surface storage errors; nothing about the store leaks.
      return plain("Unavailable", 503);
    }
    if (method === "HEAD")
      return new Response(null, { status: response.status, headers: response.headers });
    return response;
  },
};
