// Presentation capability only: the bound section API still owns authorization.
// Never turns on from a client value, or when the workspace proof is absent.
export const STUDIO_SECTION_CONFIG_PATH = "/api/studio/section-config";
const headers = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export function studioSectionConfig(request, { studioOrigin, workspaceReady = false, env } = {}) {
  const reply = (status, enabled) =>
    Response.json({ sectionEditingEnabled: enabled }, { status, headers });
  try {
    const url = new URL(request.url);
    if (url.pathname !== STUDIO_SECTION_CONFIG_PATH) return null;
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
    return reply(200, workspaceReady === true && env?.WORKSPACE_SECTION_EDITING === "on");
  } catch {
    return reply(503, false);
  }
}
