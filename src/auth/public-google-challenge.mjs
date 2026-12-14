import { verifyTurnstile } from "./turnstile.mjs";
import { allowSessionMutation } from "./request-security.mjs";
const flowCookie = "__Host-liveward_public_oauth";
const accountCookie = "__Host-liveward_session";
const secret = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const dbNow = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
const action = "google_signin";
const time = (v) => Number.isSafeInteger(v) && v >= 0;
const bounded = (v, max) => Number.isSafeInteger(v) && v > 0 && v <= max;
function values(request, name) {
  return (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((v) => v.trim())
    .filter((v) => v.split("=", 1)[0].trim() === name)
    .map((v) => (v.startsWith(name + "=") ? v.slice(name.length + 1) : ""));
}
function randomToken() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
function reply(status, body, cookie) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store, private",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  if (cookie) headers.set("Set-Cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}
// The caller supplies the existing digestToken helper, not a client-supplied digest.
export function createPublicGoogleChallenge({
  mode,
  origin,
  siteKey,
  db,
  policy,
  clock = Date.now,
  digestToken,
}) {
  const validPolicy =
    bounded(policy?.windowMs, 86400000) &&
    policy.windowMs >= 300000 &&
    bounded(policy?.perBrowser, 100) &&
    bounded(policy?.globalStarts, 10000) &&
    policy.perBrowser <= policy.globalStarts;
  const configured =
    typeof siteKey === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(siteKey) && validPolicy;
  async function lookupChallenge({ intent, browserDigest, now }) {
    if (
      mode !== "public" ||
      !configured ||
      !secret.test(intent ?? "") ||
      !secret.test(browserDigest ?? "") ||
      !time(now)
    )
      return null;
    const row = await db
      .prepare(
        `SELECT c.expires_at FROM public_oauth_challenges c WHERE c.intent=?1 AND c.browser_digest=?2 AND c.cancelled=0 AND c.issued_at<=?3 AND c.expires_at>?3 AND c.expires_at>${dbNow} AND NOT EXISTS (SELECT 1 FROM public_oauth_flows f WHERE f.challenge_intent=c.intent OR (f.browser_digest=c.browser_digest AND f.phase IN (0,1,2) AND f.expires_at>${dbNow}))`,
      )
      .bind(intent, browserDigest, now)
      .first();
    return row ? { mode: "public", intent, browserDigest, expiresAt: row.expires_at } : null;
  }
  async function issue(request) {
    if (mode !== "public") return reply(404, { status: "disabled" });
    try {
      const url = new URL(request.url);
      if (
        !allowSessionMutation(request, origin) ||
        request.method !== "POST" ||
        url.pathname !== "/api/auth/google/public/challenge" ||
        url.search ||
        request.headers.has("Authorization")
      )
        return reply(403, { status: "denied" });
      if (!configured) return reply(503, { status: "unavailable" });
      const cookies = values(request, flowCookie);
      if (
        cookies.length > 1 ||
        values(request, accountCookie).length ||
        (cookies.length === 1 && !secret.test(cookies[0]))
      )
        return reply(409, { status: "restart_required" });
      // No body fields are accepted or consumed. All identifiers and bounds are server-owned.
      const token = cookies[0] ?? randomToken();
      const browserDigest = await digestToken(token);
      const intent = randomToken();
      const now = clock();
      const expiresAt = now + 300000;
      if (!secret.test(browserDigest ?? "") || !time(now) || !time(expiresAt))
        return reply(503, { status: "unavailable" });
      const r = await db
        .prepare(
          `INSERT INTO public_oauth_challenges(intent,browser_digest,issued_at,expires_at) SELECT ?1,?2,?3,?4 WHERE ?3<=${dbNow} AND ?4>${dbNow} AND NOT EXISTS (SELECT 1 FROM public_oauth_flows WHERE browser_digest=?2 AND phase IN (0,1,2) AND expires_at>${dbNow}) AND (SELECT COUNT(*) FROM public_oauth_challenges WHERE browser_digest=?2 AND issued_at>${dbNow}-?5)<?6 AND (SELECT COUNT(*) FROM public_oauth_challenges WHERE issued_at>${dbNow}-?5)<?7 RETURNING intent`,
        )
        .bind(
          intent,
          browserDigest,
          now,
          expiresAt,
          policy.windowMs,
          policy.perBrowser,
          policy.globalStarts,
        )
        .all();
      if (r?.success !== true || r.results?.length !== 1 || r.results[0].intent !== intent)
        return reply(503, { status: "unavailable" });
      // Preserve the browser token across retries; never replace an in-flight flow cookie.
      return reply(
        200,
        { status: "challenge", intent, siteKey, action, expiresAt },
        `${flowCookie}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=900`,
      );
    } catch {
      return reply(503, { status: "unavailable" });
    }
  }
  return { issue, lookupChallenge };
}

// Normalize the earlier verifier's hexadecimal SHA-256 digest to the
// canonical base64url digest expected by public OAuth allocation.
export function createGoogleChallengeVerifier({
  mode,
  origin,
  secret: providerSecret,
  clock = Date.now,
  fetchImpl = fetch,
}) {
  return async ({ token, intent }) => {
    if (mode !== "public") return { status: "unavailable" };
    const result = await verifyTurnstile(token, {
      secret: providerSecret,
      studioOrigin: origin,
      action,
      intent,
      now: clock(),
      fetch: fetchImpl,
    });
    if (result.status !== "verified") return result;
    if (!/^[0-9a-f]{64}$/.test(result.digest)) return { status: "unavailable" };
    const bytes = Uint8Array.from(result.digest.match(/../g), (v) => parseInt(v, 16));
    const tokenDigest = btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    if (!secret.test(tokenDigest)) return { status: "unavailable" };
    return { status: "verified", intent: result.intent, tokenDigest, expiresAt: result.expiresAt };
  };
}
