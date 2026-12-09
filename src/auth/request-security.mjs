// Credential-free #61 request boundary. Call before any cookie-authenticated
// mutation. The configured Studio origin is server-owned, never request-derived.
// OAuth callback GET is a separate state/nonce/PKCE flow, not this guard.
export function allowSessionMutation(request, studioOrigin) {
  try {
    const configured = new URL(studioOrigin);
    if (configured.protocol !== "https:" || configured.origin !== studioOrigin) return false;
    if (new URL(request.url).origin !== configured.origin) return false;
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) return false;
    if (request.headers.get("Origin") !== configured.origin) return false;
    const site = request.headers.get("Sec-Fetch-Site");
    if (site !== null && site !== "same-origin") return false;
    // JSON plus an explicit custom header prevents simple cross-origin form
    // submissions. Do not enable cross-origin credentialed CORS for these APIs.
    const contentType = request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
    return contentType === "application/json" && request.headers.get("X-Liveward-Mutation") === "1";
  } catch {
    return false;
  }
}
