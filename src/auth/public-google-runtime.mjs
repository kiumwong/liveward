import {
  createPublicGoogleChallenge,
  createGoogleChallengeVerifier,
} from "./public-google-challenge.mjs";
import { createPublicGoogleStartIntegration } from "./public-google-start-integration.mjs";
import { createPublicOAuthCallbackStore } from "./public-oauth-callback-store.mjs";
import { createPublicGoogleCallbackRoute } from "./public-google-callback-route.mjs";
import { createPublicSessionRoute } from "./public-session-route.mjs";
import { allowSessionMutation } from "./request-security.mjs";

const challengePath = "/api/auth/google/public/challenge";
const startPath = "/api/auth/google/public/start";
const callbackPath = "/api/auth/google/callback";
const sessionPaths = new Set(["/api/auth/session", "/api/auth/logout", "/api/auth/google/cancel"]);
const controlledPaths = new Set([
  "/auth/test",
  "/api/auth/google/start",
  callbackPath,
  ...sessionPaths,
]);
const statusPath = "/api/auth/google/public/status";
const publicSessionPaths = new Set([
  "/api/auth/google/public/session",
  "/api/auth/google/public/logout",
  "/api/auth/google/public/cancel",
]);
export const isPublicGoogleAuthPath = (path) =>
  path === challengePath ||
  path === startPath ||
  path === statusPath ||
  publicSessionPaths.has(path);
const flowCookie = "__Host-liveward_public_oauth";
const accountCookie = "__Host-liveward_session";
const tokenPattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const clientPattern = /^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/;
const values = (req, name) =>
  (req.headers.get("Cookie") ?? "")
    .split(";")
    .map((p) => p.trim())
    .filter((p) => p.split("=", 1)[0].trim() === name)
    .map((p) => (p.startsWith(name + "=") ? p.slice(name.length + 1) : ""));
const reply = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, private",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
const integer = (value, min, max) => {
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) throw Error("Missing policy");
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw Error("Invalid policy");
  return n;
};
function policies(env) {
  const windowMs = integer(env.PUBLIC_OAUTH_WINDOW_MS, 600000, 86400000);
  const perBrowser = integer(env.PUBLIC_OAUTH_PER_BROWSER, 1, 100);
  const globalStarts = integer(env.PUBLIC_OAUTH_GLOBAL_STARTS, 1, 10000);
  const activeGlobal = integer(env.PUBLIC_OAUTH_ACTIVE_GLOBAL, 1, 1000);
  const challengePerBrowser = integer(env.PUBLIC_OAUTH_CHALLENGE_PER_BROWSER, 1, 100);
  const challengeGlobal = integer(env.PUBLIC_OAUTH_CHALLENGE_GLOBAL, 1, 10000);
  if (
    perBrowser > globalStarts ||
    activeGlobal > globalStarts ||
    challengePerBrowser > challengeGlobal
  )
    throw Error("Invalid policy bounds");
  return {
    flow: { windowMs, perBrowser, globalStarts, activeGlobal },
    challenge: { windowMs, perBrowser: challengePerBrowser, globalStarts: challengeGlobal },
  };
}

// Worker integration boundary. The existing verifier and session issuer are
// injected by the server, never by clients. No product capabilities granted.
// Test mode is exclusive and the public flag is an additional kill switch.
export function createAuthDispatcher(
  env,
  {
    createGoogleRuntime,
    createGoogleCallback,
    createGoogleIntent,
    digestToken,
    issueSession,
    fetchImpl = fetch,
    clock = Date.now,
  },
) {
  return async (request) => {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!controlledPaths.has(path) && !isPublicGoogleAuthPath(path)) return null;
    if (env.GOOGLE_AUTH_MODE === "test") {
      return isPublicGoogleAuthPath(path)
        ? reply(404, { error: "not_found" })
        : createGoogleRuntime(env, { fetchImpl, clock })(request);
    }
    if (
      env.GOOGLE_AUTH_MODE !== "public" ||
      env.PUBLIC_GOOGLE_AUTH_ENABLED !== "true" ||
      path === "/auth/test" ||
      path === "/api/auth/google/start"
    )
      return reply(404, { error: "not_found" });
    try {
      const origin = env.STUDIO_ORIGIN;
      if (
        new URL(origin).protocol !== "https:" ||
        new URL(origin).origin !== origin ||
        url.origin !== origin ||
        !env.DB
      )
        return reply(503, { status: "unavailable" });
      if (sessionPaths.has(path) || publicSessionPaths.has(path))
        return createPublicSessionRoute({
          mode: "public",
          origin,
          db: env.DB,
          digestToken,
          allowSessionMutation,
          clock,
        })(request);
      // Keep logout usable if provider config or admission policy is missing.
      if (
        !clientPattern.test(env.GOOGLE_CLIENT_ID ?? "") ||
        typeof env.GOOGLE_CLIENT_SECRET !== "string" ||
        !env.GOOGLE_CLIENT_SECRET
      )
        return reply(503, { status: "unavailable" });
      if (path === callbackPath) {
        return createPublicGoogleCallbackRoute({
          mode: "public",
          origin,
          clientId: env.GOOGLE_CLIENT_ID,
          clientSecret: env.GOOGLE_CLIENT_SECRET,
          store: createPublicOAuthCallbackStore(env.DB),
          createGoogleCallback,
          digestToken,
          issueSession,
          fetchImpl,
          clock,
        })(request);
      }
      if (
        typeof env.TURNSTILE_SECRET_KEY !== "string" ||
        !env.TURNSTILE_SECRET_KEY ||
        typeof env.TURNSTILE_SITE_KEY !== "string" ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(env.TURNSTILE_SITE_KEY)
      )
        return reply(503, { status: "unavailable" });
      const policy = policies(env);
      if (path === statusPath) {
        if (request.method !== "GET") return reply(405, { error: "method" });
        const source = request.headers.get("Origin");
        const site = request.headers.get("Sec-Fetch-Site");
        if (
          url.search ||
          request.headers.has("Authorization") ||
          (source !== null && source !== origin) ||
          (site !== null && site !== "same-origin")
        )
          return reply(403, { error: "forbidden" });
        return reply(200, { status: "available" });
      }
      const challenge = createPublicGoogleChallenge({
        mode: "public",
        origin,
        siteKey: env.TURNSTILE_SITE_KEY,
        db: env.DB,
        policy: policy.challenge,
        clock,
        digestToken,
      });
      if (path === challengePath) return challenge.issue(request);
      if (
        !allowSessionMutation(request, origin) ||
        request.method !== "POST" ||
        url.search ||
        request.headers.has("Authorization")
      )
        return reply(403, { status: "denied" });
      const browser = values(request, flowCookie);
      if (
        browser.length !== 1 ||
        !tokenPattern.test(browser[0]) ||
        values(request, accountCookie).length !== 0
      )
        return reply(409, { status: "restart_required" });
      const browserDigest = await digestToken(browser[0]);
      if (!tokenPattern.test(browserDigest ?? "")) return reply(403, { status: "denied" });
      const start = createPublicGoogleStartIntegration({
        enabled: true,
        origin,
        clientId: env.GOOGLE_CLIENT_ID,
        clock,
        db: env.DB,
        policy: policy.flow,
        lookupChallenge: challenge.lookupChallenge,
        verifyChallenge: createGoogleChallengeVerifier({
          mode: "public",
          origin,
          secret: env.TURNSTILE_SECRET_KEY,
          clock,
          fetchImpl,
        }),
        createIntent: createGoogleIntent,
        digestState: digestToken,
      });
      const result = await start(request, { browserDigest, hasAccountCookie: false });
      return reply(
        result.status === "allocated" ? 200 : result.status === "denied" ? 403 : 503,
        result,
      );
    } catch {
      return reply(503, { status: "unavailable" });
    }
  };
}
