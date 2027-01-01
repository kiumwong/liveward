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

// Inspiration in signed-in Create (#229) has its own switch, default off. The
// same check gates the config answer and the /api/references route, so the page
// can never offer links the server would refuse.
export const STUDIO_INSPIRATION_CONFIG_PATH = "/api/studio/inspiration-config";
export const studioInspirationEnabled = (env) =>
  env?.WORKSPACE_MOUNT_ENABLED === "true" && env?.WORKSPACE_INSPIRATION === "on";

// Photos as inspiration (#176): a second switch on top of the one above, default
// off. It gates the config answer, the photo route and photo records in Create.
export const STUDIO_PHOTO_INSPIRATION_CONFIG_PATH = "/api/studio/photo-inspiration-config";
export const studioPhotoInspirationEnabled = (env) =>
  studioInspirationEnabled(env) && env.WORKSPACE_PHOTO_INSPIRATION === "on";
export const studioPhotoInspirationConfig = (request, options) =>
  flagConfig(request, STUDIO_PHOTO_INSPIRATION_CONFIG_PATH, "photoInspirationEnabled", options);

export const studioLandingConfig = (request, options) =>
  flagConfig(request, STUDIO_LANDING_CONFIG_PATH, "r92LandingEnabled", options);
export const studioInspirationConfig = (request, options) =>
  flagConfig(request, STUDIO_INSPIRATION_CONFIG_PATH, "inspirationEnabled", options);
// Review & publish in Studio (#62). The default Worker always answers false: only
// a router composed with the publishing requests can pass `enabled`.
export const STUDIO_PUBLISHING_CONFIG_PATH = "/api/studio/publishing-config";
export const studioPublishingConfig = (request, options) =>
  flagConfig(request, STUDIO_PUBLISHING_CONFIG_PATH, "publishingEnabled", options);

function flagConfig(request, path, key, { studioOrigin, enabled = false } = {}) {
  const reply = (status, value) => Response.json({ [key]: value }, { status, headers });
  try {
    const url = new URL(request.url);
    if (url.pathname !== path) return null;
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
