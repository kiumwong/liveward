// Slice R prototype (local only, Dec 24): independently gated R9.2
// landing presentation flag. Deliberately separate from
// workspaceMountEnabled — enabling workspace must never activate the
// landing, and vice versa (ChatGPT activation gate). Presentation
// only: never grants authorization, quota, or a route. Default off;
// only the server's exact env value "true" enables it, and setting
// that value is the separate activation decision (Claude owns the
// gate; ChatGPT approval + founder GO required before any setting).
// No client input (query, storage, header, global) controls it.
export const STUDIO_LANDING_CONFIG_PATH = "/api/studio/landing-config";
const headers = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export function studioLandingConfig(request, { studioOrigin, enabled = false } = {}) {
  const reply = (status, value) => Response.json({ r92LandingEnabled: value }, { status, headers });
  try {
    const url = new URL(request.url);
    if (url.pathname !== STUDIO_LANDING_CONFIG_PATH) return null;
    const source = request.headers.get("Origin");
    const site = request.headers.get("Sec-Fetch-Site");
    const expected = studioOrigin ?? url.origin;
    if (
      url.protocol !== "https:" ||
      url.origin !== expected ||
      url.search ||
      request.headers.has("Authorization") ||
      (source !== null && source !== expected) ||
      (site !== null && site !== "same-origin")
    )
      return reply(403, false);
    if (request.method !== "GET") return reply(405, false);
    return reply(200, enabled === true);
  } catch {
    return reply(503, false);
  }
}
