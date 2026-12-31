import { workspaceModeAllowed, workspaceSourceFence } from "./workspace-production-policy.mjs";
// Display-only local quota endpoint. The canonical ledger supplies one
// authoritative, actor-fenced UTC snapshot; this adapter never admits work.
import { digestToken, readSessionCookie } from "./auth/session.mjs";
import { createAccountGenerationDelivery } from "./account-generation-delivery.mjs";
import { DAILY_ATTEMPT_LIMIT } from "./generation.mjs";

const headers = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const reply = (status, body, extra = {}) =>
  Response.json(body, { status, headers: { ...headers, ...extra } });
const observationHeader = "X-Liveward-Quota-Request";
const serverTimeHeader = "X-Liveward-Quota-Server-Time";
const unknown = () => reply(503, { status: "unknown", known: false });
const deny = (status, code) => reply(status, { status: code, known: false });
const refPattern = /^w1_[A-Za-z0-9_-]{43}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CAP_GENERATE = 2,
  CAP_REFINE = 3;
const DAY = 86400000;
const within = (v, cap) => Number.isSafeInteger(v) && v >= 0 && v <= cap;

// Require an exact UTC observation window and all independent limits. No
// clamping, synthetic balance, inherited quota or guessed reset is allowed.
function validateSnapshot(snapshot, ctx, now) {
  const unlimited = snapshot?.personalUnlimited === true;
  if (
    snapshot?.status !== "known" ||
    snapshot.accountId !== ctx.accountId ||
    snapshot.sessionDigest !== ctx.sessionDigest ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    !Number.isSafeInteger(snapshot.observedAtMs) ||
    snapshot.observedAtMs < 0 ||
    snapshot.observedAtMs > now ||
    now - snapshot.observedAtMs > 60000 ||
    Math.floor(snapshot.observedAtMs / DAY) !== Math.floor(now / DAY) ||
    (unlimited
      ? snapshot.generateRemaining !== snapshot.sharedAttemptsRemaining ||
        snapshot.refineRemaining !== snapshot.sharedAttemptsRemaining
      : !within(snapshot.generateRemaining, CAP_GENERATE) ||
        !within(snapshot.refineRemaining, CAP_REFINE)) ||
    !within(snapshot.sharedAttemptsRemaining, DAILY_ATTEMPT_LIMIT) ||
    typeof snapshot.sharedComputeExhausted !== "boolean" ||
    typeof snapshot.inFlight !== "boolean"
  )
    return null;
  const reset = new Date((Math.floor(now / DAY) + 1) * DAY).toISOString();
  if (snapshot.resetAtUtc !== reset) return null;
  return Object.freeze({
    status: "known",
    known: true,
    observedAtMs: snapshot.observedAtMs,
    resetAtUtc: reset,
    generateCap: unlimited ? null : CAP_GENERATE,
    generateRemaining: snapshot.generateRemaining,
    refineCap: unlimited ? null : CAP_REFINE,
    refineRemaining: snapshot.refineRemaining,
    sharedAttemptCap: DAILY_ATTEMPT_LIMIT,
    sharedAttemptsRemaining: snapshot.sharedAttemptsRemaining,
    sharedComputeExhausted: snapshot.sharedComputeExhausted,
    inFlight: snapshot.inFlight,
    guestGenerationEnabled: false,
  });
}

export function createAccountQuotaHttp({
  mode,
  studioOrigin,
  db,
  accountBinding,
  readQuota,
  clock = Date.now,
} = {}) {
  const verifyCurrent = createAccountGenerationDelivery({
    db,
    clock,
    sourceFence: workspaceSourceFence(mode),
  });
  return async function handle(request) {
    if (!workspaceModeAllowed(mode)) return deny(404, "disabled");
    try {
      const url = new URL(request.url),
        origin = new URL(studioOrigin);
      if (url.pathname !== "/api/workspace/quota") return deny(404, "not_found");
      const source = request.headers.get("Origin"),
        site = request.headers.get("Sec-Fetch-Site");
      if (
        origin.protocol !== "https:" ||
        origin.origin !== studioOrigin ||
        url.origin !== studioOrigin ||
        url.search ||
        request.headers.has("Authorization") ||
        (source !== null && source !== studioOrigin) ||
        (site !== null && site !== "same-origin")
      )
        return deny(403, "forbidden");
      if (request.method !== "GET") return deny(405, "method_not_allowed");
      // An optional read correlation identifier is not identity or admission.
      // Only known, request-fresh observations echo it with server UTC.
      const correlation = request.headers.get(observationHeader);
      if (correlation !== null && !uuid.test(correlation)) return deny(400, "invalid_request");
      const requestedAt = clock();
      if (!Number.isSafeInteger(requestedAt) || requestedAt < 0) return unknown();
      const cookie = request.headers.get("Cookie");
      const ref = request.headers.get("X-Liveward-Account-Ref");
      const cookieParts = (cookie ?? "")
        .split(";")
        .map((p) => p.trim())
        .filter((p) => p.split("=", 1)[0].trim() === "__Host-liveward_session");
      const token = cookieParts.length === 1 ? readSessionCookie(cookie) : null;
      if (!token) return deny(401, "sign_in_required");
      if (!refPattern.test(ref ?? "")) return deny(409, "session_changed");
      if (typeof accountBinding?.authorize !== "function" || typeof readQuota !== "function")
        return unknown();
      const binding = await accountBinding.authorize(cookie, ref);
      if (binding?.status === "anonymous") return deny(401, "sign_in_required");
      if (binding?.status === "session_changed") return deny(409, "session_changed");
      if (
        binding?.status !== "authenticated" ||
        binding.accountRef !== ref ||
        !uuid.test(binding.accountId ?? "") ||
        !Number.isFinite(Date.parse(binding.expiresAt)) ||
        Date.parse(binding.expiresAt) <= clock()
      )
        return unknown();
      const sessionDigest = await digestToken(token);
      if (!sessionDigest) return unknown();
      const ctx = Object.freeze({ accountId: binding.accountId, sessionDigest });
      // Canonical projection must atomically recheck this actor in its SQL,
      // never infer identity from the browser ref or return stale counters.
      const snapshot = await readQuota(ctx);
      const checked = await verifyCurrent(ctx);
      if (
        request.headers.get("Cookie") !== cookie ||
        request.headers.get("X-Liveward-Account-Ref") !== ref ||
        request.headers.get(observationHeader) !== correlation ||
        checked === "session_changed"
      )
        return deny(409, "session_changed");
      if (checked !== "authorized") return unknown();
      const serverTime = clock();
      const display = validateSnapshot(snapshot, ctx, serverTime);
      if (!display || serverTime < requestedAt) return unknown();
      if (correlation === null) return reply(200, display);
      // Refuse a pre-request/cached projection rather than stamping it fresh.
      // The production candidate must use the current primary SQL read.
      if (display.observedAtMs < requestedAt) return unknown();
      return reply(200, display, {
        [observationHeader]: correlation,
        [serverTimeHeader]: String(serverTime),
      });
    } catch {
      return unknown();
    }
  };
}
