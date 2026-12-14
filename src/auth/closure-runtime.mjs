// Default-off Worker adapter. No resource creation or activation.
import { createAccountClosureRoute } from "./public-account-closure-route.mjs";
import { createPublicReconfirmationRoute } from "./public-account-reconfirmation-route.mjs";
import { createPublicReconfirmationStore } from "./public-account-reconfirmation.mjs";
import { closePublicAccountResult, dependencyFence } from "./public-account-closure.mjs";
import { closureLifecycleEnabled, createClosureRestoreLedger } from "./closure-restore-ledger.mjs";
import { sourceIdValid } from "./closure-source-identity.mjs";

const paths = new Set([
  "/api/auth/account/closure/status",
  "/api/auth/account/closure/cancel",
  "/api/auth/account/closure/confirm",
  "/api/auth/google/reconfirm/start",
  "/api/auth/google/reconfirm/callback",
]);
export const isClosurePath = (path) => paths.has(path);
const reply = (code, status) =>
  Response.json(
    { status },
    {
      status: code,
      headers: {
        "Cache-Control": "no-store, private",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );

export async function dispatchClosure(request, env, { fetchImpl = fetch, clock = Date.now } = {}) {
  const url = new URL(request.url);
  if (!isClosurePath(url.pathname)) return null;
  if (
    env.GOOGLE_AUTH_MODE !== "public" ||
    env.PUBLIC_GOOGLE_AUTH_ENABLED !== "true" ||
    env.PUBLIC_ACCOUNT_CLOSURE_ENABLED !== "true" ||
    env.PUBLIC_AUTH_CLEANUP_ENABLED !== "true" ||
    env.ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED !== "true"
  )
    return reply(404, "disabled");
  const {
    DB: source,
    CLOSURE_LEDGER: ledger,
    CLOSURE_SOURCE_ID: expectedSourceId,
    GOOGLE_TEST_SUBJECT: protectedSubject,
    STUDIO_ORIGIN: origin,
  } = env;
  try {
    if (
      new URL(origin).protocol !== "https:" ||
      new URL(origin).origin !== origin ||
      url.origin !== origin ||
      request.headers.has("Authorization")
    )
      return reply(403, "denied");
    const cookies = (request.headers.get("Cookie") ?? "")
      .split(";")
      .map((value) => value.trim())
      .filter((value) => value.split("=", 1)[0].trim() === "__Host-liveward_session");
    if (
      cookies.length !== 1 ||
      !/^__Host-liveward_session=[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(cookies[0])
    )
      return reply(403, "denied");
    if (
      !source ||
      !ledger ||
      source === ledger ||
      !sourceIdValid(expectedSourceId) ||
      typeof protectedSubject !== "string" ||
      !protectedSubject ||
      env.PUBLIC_AUTH_ATTEMPT_RETENTION_HOURS !== "24" ||
      env.PUBLIC_AUTH_SESSION_RETENTION_HOURS !== "168"
    )
      return reply(503, "unavailable");
    if (!(await closureLifecycleEnabled(ledger, expectedSourceId)))
      return reply(503, "unavailable");
    const ready = await source
      .prepare(
        `SELECT 1 AS ready FROM deployment_identity
        WHERE singleton=1 AND id=?1 AND restore_ready=1 ${dependencyFence}`,
      )
      .bind(expectedSourceId)
      .first();
    if (ready?.ready !== 1) return reply(503, "unavailable");
    const store = createPublicReconfirmationStore(source);
    if (url.pathname.startsWith("/api/auth/google/reconfirm/")) {
      const result = await createPublicReconfirmationRoute({
        enabled: true,
        origin,
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
        store,
        clock,
        fetchImpl,
      })(request);
      if (url.pathname !== "/api/auth/google/reconfirm/callback" || request.method !== "GET")
        return result;
      // No provider parameters or identity data enter the fixed return location.
      const headers = new Headers(result.headers);
      headers.delete("Content-Type");
      headers.set("Location", "/reconfirm.html#" + (result.status === 200 ? "complete" : "failed"));
      return new Response(null, { status: 303, headers });
    }
    const receiptLedger = createClosureRestoreLedger({ source, ledger, expectedSourceId });
    return createAccountClosureRoute({
      enabled: true,
      approved: true,
      origin,
      store,
      protectedSubject,
      close: (context) => closePublicAccountResult(source, context, receiptLedger),
    })(request);
  } catch {
    return reply(503, "unavailable");
  }
}
