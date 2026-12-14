// Draft HTTP adapter only. Not mounted by the worker; never closes accounts.
import { allowSessionMutation } from "./request-security.mjs";
import { createGoogleIntent } from "./google-identity.mjs";
import { createGoogleCallback } from "./google-callback.mjs";
import { digestToken } from "./session.mjs";

const startPath = "/api/auth/google/reconfirm/start";
const callbackPath = "/api/auth/google/reconfirm/callback";
const cookie = "__Host-liveward_session";
const valid = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value);

function reply(code, body) {
  return new Response(JSON.stringify(body), {
    status: code,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, private",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
const denied = () => reply(403, { status: "denied" });

export function createPublicReconfirmationRoute({
  enabled = false,
  origin,
  clientId,
  clientSecret,
  store,
  clock = Date.now,
  fetchImpl = fetch,
  callbackFactory = createGoogleCallback,
}) {
  return async function handle(request) {
    try {
      const url = new URL(request.url);
      if (url.pathname !== startPath && url.pathname !== callbackPath) return null;
      if (enabled !== true) return reply(404, { status: "disabled" });
      if (
        new URL(origin).protocol !== "https:" ||
        new URL(origin).origin !== origin ||
        url.origin !== origin ||
        request.headers.has("Authorization") ||
        !/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId ?? "") ||
        typeof clientSecret !== "string" ||
        !clientSecret
      )
        return denied();
      const values = (request.headers.get("Cookie") ?? "")
        .split(";")
        .map((part) => part.trim())
        .filter((part) => part.split("=", 1)[0].trim() === cookie);
      if (values.length !== 1 || !values[0].startsWith(cookie + "=")) return denied();
      const sessionDigest = await digestToken(values[0].slice(cookie.length + 1));
      if (!sessionDigest) return denied();
      if (url.pathname === startPath) {
        if (!allowSessionMutation(request, origin) || request.method !== "POST" || url.search)
          return denied();
        const intent = await createGoogleIntent(Math.floor(clock() / 1000));
        const stateDigest = await digestToken(intent.state);
        const issued = await store.issue({
          sessionDigest,
          stateDigest,
          verifier: intent.verifier,
          nonce: intent.nonce,
        });
        if (!issued) return reply(409, { status: "restart_required" });
        const target = new URL("https://accounts.google.com/o/oauth2/v2/auth");
        target.search = new URLSearchParams({
          client_id: clientId,
          redirect_uri: origin + callbackPath,
          response_type: "code",
          scope: "openid",
          state: intent.state,
          nonce: intent.nonce,
          code_challenge: intent.challenge,
          code_challenge_method: "S256",
          prompt: "select_account",
          claims: JSON.stringify({ id_token: { auth_time: { essential: true } } }),
        }).toString();
        return reply(200, { status: "allocated", authorizationUrl: target.href });
      }
      if (
        request.method !== "GET" ||
        url.searchParams.has("error") ||
        url.searchParams.getAll("state").length !== 1 ||
        url.searchParams.getAll("code").length !== 1
      )
        return denied();
      const state = url.searchParams.get("state");
      if (!valid(state)) return denied();
      const stateDigest = await digestToken(state);
      let consumed = null;
      const verify = callbackFactory({
        clientId,
        clientSecret,
        studioOrigin: origin,
        fetchImpl,
        clock: () => Math.floor(clock() / 1000),
        requireReconfirmation: true,
        consumeIntent: async (context) => {
          if (
            context.sessionDigest !== sessionDigest ||
            context.handoffId !== stateDigest ||
            (await digestToken(context.state)) !== stateDigest
          )
            return null;
          consumed = await store.consume({ sessionDigest, stateDigest });
          return consumed;
        },
      });
      const result = await verify({
        state,
        code: url.searchParams.get("code"),
        sessionDigest,
        handoffId: stateDigest,
      });
      if (
        !consumed ||
        result?.status !== "identity_verified" ||
        result.sessionDigest !== sessionDigest ||
        result.handoffId !== stateDigest ||
        result.identity?.issuer !== "https://accounts.google.com" ||
        result.identity?.subject !== consumed.reconfirmation.subject ||
        consumed.expiresAt <= Math.floor(clock() / 1000) ||
        !(await store.markVerified({
          sessionDigest,
          stateDigest,
          subject: result.identity.subject,
        }))
      )
        return denied();
      // The proof stays server-side and is bound to this session and expiry.
      // No cookie, token, identity or destructive operation is returned.
      return reply(200, { status: "identity_verified" });
    } catch {
      return reply(503, { status: "unavailable" });
    }
  };
}
