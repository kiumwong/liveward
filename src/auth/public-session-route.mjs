// Public-mode session and logout routes. No product entitlements.
import { googleProfile } from "./google-identity.mjs";
const sessionName = "__Host-liveward_session";
const flowName = "__Host-liveward_public_oauth";
const empty = (name) => `${name}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
const caps = () => ({ generate: false, refine: false, manageInvites: false, publish: false });
const status = (value) => ({
  status: value,
  actor: "visitor",
  expiresAt: null,
  capacity: "unknown",
  capabilities: caps(),
});
const reply = (code, body, cookies = []) => {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store, private",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(JSON.stringify(body), { status: code, headers });
};
async function cookieDigest(request, name, digestToken) {
  const values = (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.split("=", 1)[0].trim() === name);
  if (!values.length) return null;
  if (values.length !== 1 || !values[0].startsWith(name + "=")) throw Error("Invalid cookie");
  const digest = await digestToken(values[0].slice(name.length + 1));
  if (!digest) throw Error("Invalid cookie");
  return digest;
}
export function createPublicSessionRoute({
  mode,
  origin,
  db,
  digestToken,
  allowSessionMutation,
  clock = Date.now,
}) {
  return async function handle(request) {
    const url = new URL(request.url);
    const aliases = new Map([
      ["/api/auth/google/public/session", "/api/auth/session"],
      ["/api/auth/google/public/logout", "/api/auth/logout"],
      ["/api/auth/google/public/cancel", "/api/auth/google/cancel"],
    ]);
    const path = aliases.get(url.pathname) ?? url.pathname;
    if (!["/api/auth/session", "/api/auth/logout", "/api/auth/google/cancel"].includes(path))
      return null;
    if (mode !== "public") return reply(404, { error: "not_found" });
    try {
      if (
        new URL(origin).origin !== origin ||
        new URL(origin).protocol !== "https:" ||
        url.origin !== origin ||
        url.search
      )
        return reply(403, { error: "forbidden" });
      if (request.headers.has("Authorization")) return reply(403, { error: "forbidden" });
      if (path === "/api/auth/session") {
        if (request.method !== "GET") return reply(405, { error: "method" });
        const source = request.headers.get("Origin");
        const site = request.headers.get("Sec-Fetch-Site");
        if ((source !== null && source !== origin) || (site !== null && site !== "same-origin"))
          return reply(403, { error: "forbidden" });
        const digest = await cookieDigest(request, sessionName, digestToken);
        if (!digest) return reply(200, status("anonymous"));
        const now = clock();
        if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid clock");
        // Do not use a lookup that swallows database exceptions as anonymous.
        const row = await db
          .prepare(
            `SELECT s.expires_at,p.profile_json FROM public_oauth_session_links l JOIN auth_account_sessions s ON s.digest=l.digest JOIN auth_accounts a ON a.id=s.account_id LEFT JOIN auth_google_profiles p ON p.account_id=a.id WHERE s.digest=?1 AND s.revoked=0 AND a.active=1 AND s.expires_at>?2 AND s.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)`,
          )
          .bind(digest, now)
          .first();
        if (!row) return reply(200, status("anonymous"));
        if (!Number.isSafeInteger(row.expires_at)) throw Error("Invalid expiry");
        const profile = googleProfile(row.profile_json ? JSON.parse(row.profile_json) : {});
        // Return only fields used by the account UI; never send provider IDs or image URLs.
        return reply(200, {
          ...status("authenticated"),
          profile: {
            name: profile.name,
            email: profile.email,
            email_verified: profile.email_verified,
            hd: profile.hd,
            locale: profile.locale,
          },
          actor: "member",
          expiresAt: new Date(row.expires_at).toISOString(),
        });
      }
      if (request.method !== "POST") return reply(405, { error: "method" });
      if (!allowSessionMutation(request, origin)) return reply(403, { error: "forbidden" });
      const browser = await cookieDigest(request, flowName, digestToken);
      const presented = await cookieDigest(request, sessionName, digestToken);
      const logout = path === "/api/auth/logout";
      // Logout may revoke a presented canonical test session, but cannot grant
      // it public authorization. Cancel never revokes an unrelated session.
      const session = logout ? presented : null;
      const result = await db.batch([
        db
          .prepare(
            `UPDATE public_oauth_challenges SET cancelled=1 WHERE cancelled=0 AND (browser_digest=?2 OR browser_digest IN (SELECT f.browser_digest FROM public_oauth_flows f JOIN public_oauth_session_links l ON l.state_digest=f.state_digest WHERE l.digest=?1))`,
          )
          .bind(session, browser),
        db
          .prepare(
            `UPDATE auth_account_sessions SET revoked=1 WHERE digest=?1 OR digest IN (SELECT l.digest FROM public_oauth_session_links l JOIN public_oauth_flows f ON f.state_digest=l.state_digest WHERE f.browser_digest=?2)`,
          )
          .bind(session, browser),
        db
          .prepare(
            `UPDATE public_oauth_flows SET phase=3,verifier='',nonce='' WHERE browser_digest=?2 OR state_digest IN (SELECT state_digest FROM public_oauth_session_links WHERE digest=?1)`,
          )
          .bind(session, browser),
      ]);
      if (
        !Array.isArray(result) ||
        result.length !== 3 ||
        !result.every((entry) => entry?.success === true)
      )
        throw Error("Unknown write outcome");
      return reply(
        200,
        { status: logout ? "signed_out" : "cancelled" },
        logout ? [empty(sessionName), empty(flowName)] : [empty(flowName)],
      );
    } catch {
      return reply(503, status("unavailable"));
    }
  };
}
