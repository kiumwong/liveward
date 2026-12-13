import { createGoogleCallback } from "./google-callback.mjs";
import { createGoogleIntent } from "./google-identity.mjs";
import { createD1GoogleAccountStore } from "./google-account-store.mjs";
import { allowSessionMutation } from "./request-security.mjs";
import { clearSessionCookie, digestToken, getSession, issueSession } from "./session.mjs";
import { authTestPage } from "./google-test-page.mjs";

const flowName = "__Host-liveward_oauth";
const sessionName = "__Host-liveward_session";
const routes = new Set([
  "/auth/test",
  "/api/auth/google/start",
  "/api/auth/google/callback",
  "/api/auth/google/cancel",
  "/api/auth/session",
  "/api/auth/logout",
]);
export const isGoogleAuthPath = (path) => routes.has(path);
const cookie = (name, value, age) =>
  name + "=" + value + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" + age;
const clearFlow = () => cookie(flowName, "", 0);
const headers = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
function reply(status, payload, cookies = []) {
  const h = new Headers({ ...headers, "Content-Type": "application/json; charset=utf-8" });
  for (const value of cookies) h.append("Set-Cookie", value);
  return new Response(JSON.stringify(payload), { status, headers: h });
}
function redirect(cookies = [], failed = false) {
  const location = failed ? "/auth/test#signin-failed" : "/auth/test";
  const h = new Headers({ ...headers, Location: location });
  for (const value of cookies) h.append("Set-Cookie", value);
  return new Response(null, { status: 303, headers: h });
}
function random() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
async function cookieDigest(request, name) {
  const matches = (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(name + "="));
  if (matches.length === 0) return null;
  if (matches.length !== 1) throw Error("Invalid cookie");
  const digest = await digestToken(matches[0].slice(name.length + 1));
  if (!digest) throw Error("Invalid cookie");
  return digest;
}
function previousToken(request) {
  const item = (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(sessionName + "="));
  return item ? item.slice(sessionName.length + 1) : null;
}

// This is an explicitly gated test surface. No customer route or AI capability
// becomes available from a test session. No new secret is provisioned here.
export function createGoogleRuntime(env, { fetchImpl = fetch, clock = Date.now } = {}) {
  return async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!isGoogleAuthPath(path)) return null;
    if (env.GOOGLE_AUTH_MODE !== "test") return reply(404, { error: "not_found" });
    const origin = env.STUDIO_ORIGIN;
    try {
      const configured = new URL(origin);
      if (
        configured.protocol !== "https:" ||
        configured.origin !== origin ||
        url.origin !== origin ||
        !env.DB ||
        typeof env.GOOGLE_CLIENT_ID !== "string" ||
        !env.GOOGLE_CLIENT_ID ||
        typeof env.GOOGLE_CLIENT_SECRET !== "string" ||
        !env.GOOGLE_CLIENT_SECRET ||
        typeof env.GOOGLE_TEST_SUBJECT !== "string" ||
        !env.GOOGLE_TEST_SUBJECT ||
        typeof env.PILOT_TOKEN !== "string" ||
        env.PILOT_TOKEN.length < 32
      )
        return reply(503, { error: "unavailable" });
    } catch {
      return reply(503, { error: "unavailable" });
    }
    // A tracking query on the tester page is discarded with the fixed
    // redirect: never echoed, no cookie, no D1 (LW61-PATCH-29).
    if (path === "/auth/test" && request.method === "GET" && url.search) return redirect();
    if (path !== "/api/auth/google/callback" && url.search)
      return reply(400, { error: "invalid_request" });
    const db = env.DB;
    const account = createD1GoogleAccountStore(db);
    const seconds = () => Math.floor(clock() / 1000);
    // Last callback stage reached, for controlled-mode diagnostics.
    let stage = "callback";
    // Controlled-mode diagnostics (LW61-ACCEPTANCE-31): one fixed stage word
    // per failed callback, nothing else.
    const diagnose = (word) => {
      if (env.GOOGLE_AUTH_MODE === "test") console.warn("Liveward auth callback", word);
    };
    try {
      if (path === "/auth/test") {
        if (request.method !== "GET") return reply(405, { error: "method" });
        const nonce = random();
        return new Response(authTestPage(nonce), {
          headers: {
            ...headers,
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy":
              "default-src 'none'; script-src 'nonce-" +
              nonce +
              "'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          },
        });
      }
      if (path === "/api/auth/session") {
        if (request.method !== "GET") return reply(405, { error: "method" });
        const source = request.headers.get("Origin");
        const site = request.headers.get("Sec-Fetch-Site");
        if ((source && source !== origin) || (site && site !== "same-origin"))
          return reply(403, { error: "forbidden" });
        const value = await getSession({
          store: account,
          cookieHeader: request.headers.get("Cookie"),
          now: clock(),
          capacity: "unknown",
        });
        return reply(value.status === "unavailable" ? 503 : 200, {
          ...value,
          capabilities: { generate: false, refine: false, manageInvites: false, publish: false },
        });
      }
      if (path === "/api/auth/google/cancel") {
        if (!allowSessionMutation(request, origin)) return reply(403, { error: "forbidden" });
        const browser = await cookieDigest(request, flowName);
        const result = await db.batch([
          db
            .prepare(
              "UPDATE auth_account_sessions SET revoked=1 WHERE digest IN (SELECT next_digest FROM auth_google_flows WHERE browser_digest=?)",
            )
            .bind(browser),
          db.prepare("DELETE FROM auth_google_flows WHERE browser_digest=?").bind(browser),
        ]);
        if (
          !Array.isArray(result) ||
          result.length !== 2 ||
          !result.every((x) => x.success === true)
        )
          return reply(503, { error: "cancel_unconfirmed" });
        return reply(200, { status: "cancelled" }, [clearFlow()]);
      }
      if (path === "/api/auth/logout") {
        if (!allowSessionMutation(request, origin)) return reply(403, { error: "forbidden" });
        const browser = await cookieDigest(request, flowName);
        const previous = await cookieDigest(request, sessionName);
        // One transaction: revoke the presented session and any session
        // committed by an in-flight callback, then remove that callback's fence.
        // The prior session alone is sufficient during the retained flow window.
        const result = await db.batch([
          db
            .prepare(
              "UPDATE auth_account_sessions SET revoked=1 WHERE digest=?1 OR digest IN (SELECT next_digest FROM auth_google_flows WHERE browser_digest=?2 OR previous_digest=?1)",
            )
            .bind(previous, browser),
          db
            .prepare("DELETE FROM auth_google_flows WHERE browser_digest=?2 OR previous_digest=?1")
            .bind(previous, browser),
        ]);
        if (
          !Array.isArray(result) ||
          result.length !== 2 ||
          !result.every((x) => x.success === true)
        )
          return reply(503, { error: "logout_unconfirmed" });
        return reply(200, { status: "signed_out" }, [clearSessionCookie(), clearFlow()]);
      }
      if (path === "/api/auth/google/start") {
        if (!allowSessionMutation(request, origin)) return reply(403, { error: "forbidden" });
        if (request.headers.get("Authorization") !== "Bearer " + env.PILOT_TOKEN)
          return reply(403, { error: "forbidden" });
        // A malformed Web client ID (e.g. pasted with whitespace) fails here,
        // before any D1 intent or provider redirect. Session and logout stay
        // usable (LW61-PATCH-29).
        if (!/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(env.GOOGLE_CLIENT_ID))
          return reply(503, { error: "unavailable" });
        if (await cookieDigest(request, flowName))
          return reply(409, { error: "cancel_previous_attempt" });
        const previous = await cookieDigest(request, sessionName);
        if (previous) {
          const existing = await account.lookupActive(previous);
          if (!existing || existing.expiresAt <= clock())
            return reply(409, { error: "sign_out_first" });
        }
        const browserToken = random();
        const browser = await digestToken(browserToken);
        const intent = await createGoogleIntent(seconds());
        const state = await digestToken(intent.state);
        // Bound the entire outstanding intent store, not just one browser.
        // The existing pilot credential gates every write before D1 access.
        const batch = await db.batch([
          db.prepare("DELETE FROM auth_google_flows WHERE expires_at<=?").bind(clock() - 300000),
          db
            .prepare(
              "INSERT INTO auth_google_flows SELECT ?1,?2,?3,?4,?5,?6,0,NULL WHERE (SELECT COUNT(*) FROM auth_google_flows)<16 RETURNING state_digest",
            )
            .bind(state, browser, previous, intent.verifier, intent.nonce, intent.expiresAt * 1000),
        ]);
        if (
          !batch.every((x) => x.success === true) ||
          batch[1].results?.length !== 1 ||
          batch[1].results[0].state_digest !== state
        )
          return reply(503, { error: "start_unavailable" });
        const target = new URL("https://accounts.google.com/o/oauth2/v2/auth");
        target.search = new URLSearchParams({
          client_id: env.GOOGLE_CLIENT_ID,
          redirect_uri: origin + "/api/auth/google/callback",
          response_type: "code",
          scope: "openid",
          state: intent.state,
          nonce: intent.nonce,
          code_challenge: intent.challenge,
          code_challenge_method: "S256",
        }).toString();
        return reply(200, { authorizationUrl: target.href }, [cookie(flowName, browserToken, 900)]);
      }
      if (request.method !== "GET") return reply(405, { error: "method" });
      if (
        url.searchParams.has("error") ||
        url.searchParams.getAll("code").length !== 1 ||
        url.searchParams.getAll("state").length !== 1
      )
        return redirect([], true);
      const browser = await cookieDigest(request, flowName);
      const previous = await cookieDigest(request, sessionName);
      const rawState = url.searchParams.get("state");
      const state = await digestToken(rawState);
      if (!browser || !state) return redirect([], true);
      const callback = createGoogleCallback({
        report: (s) => {
          stage = s;
          diagnose(s);
        },
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
        studioOrigin: origin,
        fetchImpl,
        clock: seconds,
        consumeIntent: async ({ state: presented, sessionDigest, handoffId, now }) => {
          if (
            (await digestToken(presented)) !== state ||
            sessionDigest !== browser ||
            handoffId !== state
          )
            return null;
          const result = await db
            .prepare(
              "UPDATE auth_google_flows SET phase=1 WHERE state_digest=?1 AND browser_digest=?2 AND previous_digest IS ?3 AND phase=0 AND expires_at>?4 RETURNING verifier,nonce,expires_at",
            )
            .bind(state, browser, previous, now * 1000)
            .all();
          if (result.success !== true || result.results?.length !== 1) return null;
          const row = result.results[0];
          return { verifier: row.verifier, nonce: row.nonce, expiresAt: row.expires_at / 1000 };
        },
      });
      const verified = await callback({
        state: rawState,
        code: url.searchParams.get("code"),
        sessionDigest: browser,
        handoffId: state,
      });
      if (verified.status !== "identity_verified") return redirect([], true);
      if (verified.identity.subject !== env.GOOGLE_TEST_SUBJECT) {
        diagnose("allowlist");
        return redirect([], true);
      }
      stage = "commit";
      const now = clock();
      const signedIn = await issueSession({
        store: {
          rotate: (value) =>
            account.commitLogin({ ...value, identity: verified.identity, flowDigest: state }),
        },
        principal: { kind: "account", id: verified.identity.subject },
        previousToken: previousToken(request),
        now,
        expiresAt: now + 3600000,
      });
      return redirect([signedIn, clearFlow()]);
    } catch {
      // Never echo callback parameters, provider payloads, or SQL errors.
      if (path === "/api/auth/google/callback") {
        if (stage === "commit") diagnose("commit");
        return redirect([], true);
      }
      return reply(503, { error: "unavailable" });
    }
  };
}
