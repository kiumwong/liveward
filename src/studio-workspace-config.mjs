// Presentation flag only. Never grants authorization or activates a route.
// The default Worker always supplies false; only an explicit local candidate
// may read the server's exact "true" value. No client input controls it.
export const STUDIO_CONFIG_PATH = "/api/studio/config";
const headers = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export function studioWorkspaceConfig(request, { studioOrigin, enabled = false } = {}) {
  const reply = (status, value) =>
    Response.json({ workspaceMountEnabled: value }, { status, headers });
  try {
    const url = new URL(request.url);
    if (url.pathname !== STUDIO_CONFIG_PATH) return null;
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
